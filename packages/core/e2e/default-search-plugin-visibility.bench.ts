import { ModuleRef } from '@nestjs/core';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { testConfig } from '@tools/e2e/test-config';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    Injector,
    mergeConfig,
    PostgresSearchStrategy,
    RequestContext,
    RequestContextService,
    SearchItem,
    SearchItemFacet,
    SearchPrice,
    SearchStrategyOptions,
    SearchVisibility,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    TestSearchVisibilityMember,
    TestSearchVisibilityPlugin,
} from './fixtures/test-plugins/search-visibility-test-plugin';
import { awaitRunningJobs } from './utils/await-running-jobs';

/**
 * Buyer visibility in the search, on Postgres. It fills the index with a synthetic shared catalogue
 * (250,000 variants, 5 per product, 3 facet values per product out of 300) and a membership table of
 * 10 to 5,000 visibility sets of 4,000 variants each, and times grouped, faceted searches with
 * the page, the total, the facet counts and the price range, for a buyer with 2 keys against no
 * restriction. It also times buyers with 1,000 and 5,000 keys. It calls the search strategy
 * directly, so the times are the statement's, without the GraphQL layer.
 *
 * Not run in CI. Run it with:
 * DB=postgres VENDURE_BENCH_PG=1 bunx vitest --config ../../tools/e2e/vitest.config.bench.mts --run default-search-plugin-visibility
 *
 * It writes the p50 and p95 in ms to SEARCH_BENCH_OUT (default: a file in the temp directory).
 */
const VARIANTS = Number(process.env.SEARCH_BENCH_VARIANTS ?? 250_000);
const VARIANTS_PER_PRODUCT = 5;
const SET_SIZE = 4_000;
const SET_COUNTS = [10, 100, 1_000, 5_000];
const ITERATIONS = Number(process.env.SEARCH_BENCH_ITERATIONS ?? 100);
/** Ids far above those of the seeded catalogue */
const ID_BASE = 1_000_000;
const STRATEGY_CODE = 'test-search-visibility';

const run = process.env.VENDURE_BENCH_PG === '1' && process.env.DB === 'postgres';

const { server, adminClient } = createTestEnvironment(
    mergeConfig(testConfig(), {
        plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin, TestSearchVisibilityPlugin],
    }),
);

const results: Array<{ sets: number; buyer: string; query: string; p50: string; p95: string }> = [];

async function time(search: () => Promise<unknown>): Promise<{ p50: number; p95: number }> {
    for (let i = 0; i < 10; i++) {
        await search();
    }
    const samples: number[] = [];
    for (let i = 0; i < ITERATIONS; i++) {
        const start = performance.now();
        await search();
        samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return {
        p50: samples[Math.floor(samples.length * 0.5)],
        p95: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))],
    };
}

function keys(count: number): SearchVisibility {
    return {
        unrestricted: false,
        sets: [{ strategyCode: STRATEGY_CODE, keys: Array.from({ length: count }, (_, k) => `set-${k}`) }],
    };
}

describe.skipIf(!run)('Default search plugin: buyer visibility on Postgres', () => {
    let ctx: RequestContext;
    let strategy: PostgresSearchStrategy;
    let query: (sql: string) => Promise<unknown>;
    let table: (entity: new () => any) => string;
    let e: (name: string) => string;
    let loadedSets = 0;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        await awaitRunningJobs(adminClient);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'shop' });
        if (!ctx.market || !ctx.store) {
            throw new Error('The default Store has no Market');
        }
        const connection = server.app.get(TransactionalConnection).rawConnection;
        e = name => connection.driver.escape(name);
        table = entity => e(connection.getMetadata(entity).tableName);
        query = sql => connection.query(sql);
        strategy = new PostgresSearchStrategy();
        await strategy.init(new Injector(server.app.get(ModuleRef)));

        const v = 'v';
        const p = `(${v} / ${VARIANTS_PER_PRODUCT})`;
        const columns = (names: string[]) => names.map(e).join(', ');
        await query(
            `INSERT INTO ${table(SearchItem)} (${columns([
                'productId',
                'productVariantId',
                'languageCode',
                'enabled',
                'productName',
                'productVariantName',
                'description',
                'slug',
                'sku',
                'productPreview',
                'productVariantPreview',
                'indexedAt',
            ])}) SELECT ${ID_BASE} + ${p}, ${ID_BASE} + ${v}, 'en', true, ` +
                `'Bench w' || (${p} % 200) || ' x' || (${p} % 3000), 'Bench variant ' || ${v}, ` +
                `'A bench product', 'bench-' || ${p}, 'B-' || ${v}, '', '', now() ` +
                `FROM generate_series(0, ${VARIANTS - 1}) AS ${v}`,
        );
        await query(
            `UPDATE ${table(SearchItem)} SET ${e('tsv')} = setweight(to_tsvector(${e('sku')}), 'A') || ` +
                `setweight(to_tsvector(${e('productName')}), 'B') || setweight(to_tsvector(${e('productVariantName')}), 'C') || ` +
                `setweight(to_tsvector(${e('description')}), 'D') WHERE ${e('productVariantId')} >= ${ID_BASE}`,
        );
        await query(
            `INSERT INTO ${table(SearchPrice)} (${columns([
                'marketId',
                'productId',
                'productVariantId',
                'storeId',
                'enabled',
                'currencyCode',
                'price',
                'priceWithTax',
                'minPrice',
                'maxPrice',
                'minPriceWithTax',
                'maxPriceWithTax',
                'inStock',
                'indexedAt',
            ])}) SELECT ${String(ctx.market.id)}, ${ID_BASE} + ${p}, ${ID_BASE} + ${v}, ${String(ctx.store.id)}, true, ` +
                `'${ctx.market.currencyCode}', pr, pr * 1.2, pr, pr, pr * 1.2, pr * 1.2, true, now() ` +
                `FROM (SELECT ${v}, 1000 + (${v} * 37) % 9000 AS pr FROM generate_series(0, ${VARIANTS - 1}) AS ${v}) x`,
        );
        await query(
            `INSERT INTO ${table(SearchItemFacet)} (${columns([
                'productId',
                'productVariantId',
                'facetValueId',
                'facetId',
            ])}) SELECT ${ID_BASE} + ${p}, ${ID_BASE} + ${v}, ${ID_BASE} + fv, ${ID_BASE} + fv % 30 ` +
                `FROM generate_series(0, ${VARIANTS - 1}) AS ${v}, ` +
                `LATERAL (SELECT DISTINCT (${p} * 7 + j * 101) % 300 AS fv FROM generate_series(0, 2) AS j) f`,
        );
        // Sets the visibility map too, so index-only scans don't read the freshly loaded heap
        await query(`VACUUM (ANALYZE, PARALLEL 0)`);
    }, 60 * 60_000);

    afterAll(async () => {
        const out = process.env.SEARCH_BENCH_OUT ?? path.join(os.tmpdir(), 'search-visibility-bench.json');
        fs.writeFileSync(out, JSON.stringify(results, null, 2));
        // eslint-disable-next-line no-console
        console.table(results);
        await server.destroy();
    });

    /** Adds sets up to the count: set k holds 4,000 variants spread over the catalogue */
    async function loadSets(count: number) {
        await query(
            `INSERT INTO ${table(TestSearchVisibilityMember)} (${e('key')}, ${e('variantId')}) ` +
                `SELECT 'set-' || k, ${ID_BASE} + (k * 7919 + i * 104729) % ${VARIANTS} ` +
                `FROM generate_series(${loadedSets}, ${count - 1}) AS k, generate_series(0, ${SET_SIZE - 1}) AS i`,
        );
        await query(`VACUUM (ANALYZE, PARALLEL 0) ${table(TestSearchVisibilityMember)}`);
        loadedSets = count;
    }

    const queries: Record<string, Parameters<PostgresSearchStrategy['search']>[1]> = {
        // Each matches about 0.5% to 1% of the products, as in the spike
        'term and price range, grouped': {
            term: 'w42',
            priceRange: { min: 2000, max: 8000 },
            groupByProduct: true,
            take: 24,
            sort: { price: 'ASC' as any },
        },
        'facet filter, grouped': {
            facetValueFilters: [{ and: String(ID_BASE + 42) }],
            groupByProduct: true,
            take: 24,
        },
    };
    const include: SearchStrategyOptions['include'] = {
        items: true,
        totalItems: true,
        facetValues: true,
        collections: true,
        prices: true,
    };

    for (const sets of SET_COUNTS) {
        it(
            `${sets} sets of ${SET_SIZE} variants`,
            async () => {
                await loadSets(sets);
                const buyers: Array<[string, SearchVisibility]> = [
                    ['unrestricted', { unrestricted: true }],
                    ['2 keys', keys(2)],
                    ...(sets >= 1_000 ? [['1,000 keys', keys(1_000)] as [string, SearchVisibility]] : []),
                    ...(sets >= 5_000 ? [['5,000 keys', keys(5_000)] as [string, SearchVisibility]] : []),
                ];
                for (const [name, input] of Object.entries(queries)) {
                    for (const [buyer, visibility] of buyers) {
                        const search = () =>
                            strategy.search(ctx, input, { enabledOnly: true, include, visibility });
                        expect((await search()).totalItems).toBeGreaterThan(0);
                        const { p50, p95 } = await time(search);
                        results.push({ sets, buyer, query: name, p50: p50.toFixed(2), p95: p95.toFixed(2) });
                    }
                }
            },
            60 * 60_000,
        );
    }
});
