/* eslint-disable no-console */
/**
 * Times the price-list resolver on a 24-variant page, on the datasets of the price-list spike:
 *
 * - `simple`: 1 Store and Market, 5,000 Store variants, a base list with some tiers, a sale which
 *   has not started.
 * - `dach`: 1 Store, Markets DE and AT in EUR and CH in CHF, 20,000 Store variants, an AT-only list
 *   at priority 1, a CHF base list and a CH-only 5% list. Pages are read in AT.
 * - `b2b`: 50,000 Store variants, tiered base entries, 20 customer-group lists, one with 20% off,
 *   and a customer list at priority 10. Also times buyer prices: groups 1 and 3 and customer 7, at
 *   quantity 10, during the promotion.
 * - `shared`: 20 Stores sharing global variants (`BENCH_SHARED_VARIANTS`, default 50,000; the spike
 *   used 250,000), a global base and a global sale at priority 10, 2% Store base overrides, two
 *   Stores with a 5% list, one with a priority-5 list and one with percentage entries. Pages are
 *   read in Store 5.
 *
 * Each page is one `resolveCatalogPrices()` (or `resolveBuyerPrices()`) call, timed around the
 * service call, which is the query plus building it and mapping its rows. Each catalog page is
 * timed again as one `resolveCatalogOffers()` call (the `offers` rows), which also finds the
 * Sellers' Listings of the page. Run with:
 *
 *   DB=postgres bun run bench -- e2e/price-list-resolution.bench.ts
 *
 * `BENCH_DATASETS` picks datasets (default all four), `BENCH_PAGES` the page count (default 200),
 * `BENCH_OUT` writes the results as JSON, and `BENCH_GATE=1` fails the run if a dataset misses the
 * gate: p50 within 1.5x and p95 within 2x of the spike's resolver on Postgres and SQLite, and p95
 * under 10 ms on MySQL and MariaDB.
 */
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    ID,
    PriceList,
    PriceListResolver,
    PriceListTarget,
    Product,
    ProductVariant,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'fs';
import gql from 'graphql-tag';
import path from 'path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    addPriceTestMarket,
    createPriceTestChannel,
    findBaseList,
    insertPriceListEntries,
    savePriceList,
} from './utils/price-list-test-data';

type Dataset = 'simple' | 'dach' | 'b2b' | 'shared';

/** Any request: it reopens the client's keep-alive socket after a long timing loop. */
const WAKE_UP = gql`
    query BenchWakeUp {
        __typename
    }
`;

const DATASETS = (process.env.BENCH_DATASETS ?? 'simple,dach,b2b,shared').split(',') as Dataset[];
const PAGES = Number(process.env.BENCH_PAGES ?? 200);
const SHARED_VARIANTS = Number(process.env.BENCH_SHARED_VARIANTS ?? 50_000);
const T0 = new Date('2027-01-01T00:00:00.000Z');
const SALE_FROM = new Date('2027-01-02T00:00:00.000Z');
const SALE_TO = new Date('2027-03-01T00:00:00.000Z');
const T_SALE = new Date('2027-01-03T00:00:00.000Z');

/** The spike's resolver A, 24-variant page, p50/p95 ms. */
const SPIKE: Record<string, { postgres: [number, number]; sqlite: [number, number] }> = {
    simple: { postgres: [1.43, 1.78], sqlite: [1.34, 1.95] },
    dach: { postgres: [1.55, 2.21], sqlite: [1.44, 2.03] },
    b2b: { postgres: [1.42, 1.85], sqlite: [1.33, 1.85] },
    'b2b buyer': { postgres: [1.68, 2.41], sqlite: [1.51, 2.24] },
    shared: { postgres: [1.51, 2.02], sqlite: [1.33, 1.66] },
};

interface PageSet {
    storeId: ID;
    marketId: ID;
    currencyCode: CurrencyCode;
    pages: ID[][];
}

interface Result {
    dataset: string;
    p50: number;
    p95: number;
    spike?: [number, number];
    gate: string;
    pass: boolean;
}

/** Deterministic, so that every engine reads the same pages. */
function rng(seed: number) {
    let s = seed;
    return () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return s / 2147483648;
    };
}

function percentile(values: number[], p: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.round((p / 100) * (sorted.length - 1)))];
}

describe('Price-list resolution bench', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const dbType = process.env.DB ?? 'sqljs';
    const engine =
        dbType === 'postgres' ? 'postgres' : dbType === 'mysql' || dbType === 'mariadb' ? 'mysql' : 'sqlite';
    let dataSource: DataSource;
    let resolver: PriceListResolver;
    let ctx: RequestContext;
    const results: Result[] = [];

    async function createBenchStore(code: string, currencies?: CurrencyCode[]): Promise<string> {
        // A long timing loop leaves the client's keep-alive socket closed by the server.
        await adminClient.query(WAKE_UP).catch(() => undefined);
        return createPriceTestChannel(adminClient, code, currencies);
    }

    const addMarket = (storeId: string, code: string, currencyCode: CurrencyCode) =>
        addPriceTestMarket(adminClient, dataSource, storeId, code, currencyCode);

    async function insertChunks(entity: typeof Product | typeof ProductVariant, rows: object[]) {
        for (let i = 0; i < rows.length; i += 1000) {
            await dataSource
                .createQueryBuilder()
                .insert()
                .into(entity)
                .values(rows.slice(i, i + 1000))
                .updateEntity(false)
                .execute();
        }
    }

    /** Inserts `count` variants of the owner, 10 per product, and returns their ids in order. */
    async function insertVariants(
        prefix: string,
        count: number,
        ownerStoreId: string | null,
    ): Promise<string[]> {
        const productCount = Math.ceil(count / 10);
        await insertChunks(
            Product,
            Array.from({ length: productCount }, () => ({
                ownerStoreId,
                ownerSellerId: null,
                enabled: true,
            })),
        );
        const products = await dataSource
            .getRepository(Product)
            .createQueryBuilder('p')
            .select('p.id', 'id')
            .orderBy('p.id', 'DESC')
            .limit(productCount)
            .getRawMany<{ id: ID }>();
        const productIds = products.map(p => p.id).reverse();
        await insertChunks(
            ProductVariant,
            Array.from({ length: count }, (_, i) => ({
                sku: `${prefix}-${i}`,
                productId: productIds[Math.floor(i / 10)],
                enabled: true,
            })),
        );
        const variants = await dataSource
            .getRepository(ProductVariant)
            .createQueryBuilder('v')
            .select('v.id', 'id')
            .where('v.sku LIKE :prefix', { prefix: `${prefix}-%` })
            .orderBy('v.id', 'ASC')
            .getRawMany<{ id: ID }>();
        return variants.map(v => String(v.id));
    }

    const saveList = (fields: Parameters<typeof savePriceList>[1] & { target?: [string, string] }) => {
        const { target, ...rest } = fields;
        return savePriceList(dataSource, {
            ...rest,
            ...(target ? { targets: [new PriceListTarget({ type: target[0], targetId: target[1] })] } : {}),
        });
    };
    const baseList = (storeId: string, currencyCode?: CurrencyCode) =>
        findBaseList(dataSource, storeId, currencyCode);

    type Entry = [ID, string, 'F' | 'P', number, number];
    const insertEntries = (entries: Entry[]) =>
        insertPriceListEntries(
            dataSource,
            entries.map(([priceListId, variantId, kind, amount, minQuantity]) =>
                kind === 'F'
                    ? { priceListId, variantId, price: amount, minQuantity }
                    : { priceListId, variantId, percentage: amount, minQuantity },
            ),
        );

    function pagesOf(assortment: string[], random: () => number): string[][] {
        return Array.from({ length: PAGES }, () => {
            const i = Math.floor(random() * Math.max(1, assortment.length - 24));
            return assortment.slice(i, i + 24);
        });
    }

    async function simple(): Promise<PageSet> {
        const r = rng(1);
        const price = () => 500 + Math.floor(r() * 49_500);
        const store = await createBenchStore('bench-simple');
        const variants = await insertVariants('simple', 5000, store);
        const base = await baseList(store);
        const sale = await saveList({
            code: 'sale',
            ownerStoreId: store,
            currencyCode: CurrencyCode.EUR,
            validFrom: SALE_FROM,
            validUntil: SALE_TO,
        });
        const entries: Entry[] = [];
        for (const v of variants) {
            if (r() < 0.99) {
                const p = price();
                entries.push([base.id, v, 'F', p, 1]);
                if (r() < 0.05) entries.push([base.id, v, 'F', Math.floor((p * 9) / 10), 5]);
                const x = r();
                if (x < 0.1)
                    entries.push([sale.id, v, 'F', Math.floor((p * (70 + Math.floor(r() * 26))) / 100), 1]);
                else if (x < 0.12) entries.push([sale.id, v, 'P', 15, 1]);
            }
        }
        await insertEntries(entries);
        return {
            storeId: store,
            marketId: store,
            currencyCode: CurrencyCode.EUR,
            pages: pagesOf(variants, rng(42)),
        };
    }

    async function dach(): Promise<PageSet> {
        const r = rng(2);
        const price = () => 500 + Math.floor(r() * 49_500);
        const store = await createBenchStore('bench-dach', [CurrencyCode.EUR, CurrencyCode.CHF]);
        const at = await addMarket(store, 'bench-dach-at', CurrencyCode.EUR);
        const ch = await addMarket(store, 'bench-dach-ch', CurrencyCode.CHF);
        const variants = await insertVariants('dach', 20_000, store);
        const beur = await baseList(store);
        const bchf = await baseList(store, CurrencyCode.CHF);
        const atList = await saveList({
            code: 'at',
            ownerStoreId: store,
            currencyCode: CurrencyCode.EUR,
            priority: 1,
            marketIds: [at],
        });
        const sale = await saveList({
            code: 'sale',
            ownerStoreId: store,
            currencyCode: CurrencyCode.EUR,
            validFrom: SALE_FROM,
            validUntil: SALE_TO,
        });
        await saveList({
            code: 'ch5',
            ownerStoreId: store,
            currencyCode: CurrencyCode.CHF,
            percentageAdjustment: 5,
            marketIds: [ch],
        });
        const entries: Entry[] = [];
        for (const v of variants) {
            const p = price();
            entries.push([beur.id, v, 'F', p, 1]);
            if (r() < 0.95) entries.push([bchf.id, v, 'F', Math.floor((p * 105) / 100), 1]);
            if (r() < 0.3) entries.push([atList.id, v, 'F', Math.floor((p * 105) / 100), 1]);
            if (r() < 0.1) entries.push([sale.id, v, 'P', 20, 1]);
        }
        await insertEntries(entries);
        return {
            storeId: store,
            marketId: at,
            currencyCode: CurrencyCode.EUR,
            pages: pagesOf(variants, rng(42)),
        };
    }

    async function b2b(): Promise<PageSet & { buyerPages: ID[][] }> {
        const r = rng(5);
        const price = () => 500 + Math.floor(r() * 49_500);
        const store = await createBenchStore('bench-b2b');
        const variants = await insertVariants('b2b', 50_000, store);
        const base = await baseList(store);
        const promo = await saveList({
            code: 'promo',
            ownerStoreId: store,
            currencyCode: CurrencyCode.EUR,
            validFrom: SALE_FROM,
            validUntil: SALE_TO,
        });
        const groups: Record<number, PriceList> = {
            1: await saveList({
                code: 'g1',
                ownerStoreId: store,
                currencyCode: CurrencyCode.EUR,
                percentageAdjustment: 20,
                target: ['customerGroup', '1'],
            }),
        };
        for (let g = 2; g <= 20; g++) {
            groups[g] = await saveList({
                code: `g${g}`,
                ownerStoreId: store,
                currencyCode: CurrencyCode.EUR,
                priority: Math.floor(r() * 6),
                target: ['customerGroup', String(g)],
            });
        }
        const customer = await saveList({
            code: 'c7',
            ownerStoreId: store,
            currencyCode: CurrencyCode.EUR,
            priority: 10,
            target: ['customer', '7'],
        });
        const entries: Entry[] = [];
        variants.forEach((v, i) => {
            const p = price();
            entries.push([base.id, v, 'F', p, 1]);
            if (r() < 0.2) {
                entries.push([base.id, v, 'F', Math.floor((p * 95) / 100), 10]);
                entries.push([base.id, v, 'F', Math.floor((p * 90) / 100), 100]);
            }
            if (r() < 0.05) entries.push([promo.id, v, 'F', Math.floor((p * 95) / 100), 1]);
            if (r() < 0.02) entries.push([groups[1].id, v, 'F', Math.floor((p * 85) / 100), 1]);
            for (let g = 2; g <= 20; g++) {
                if (r() < 0.05) {
                    entries.push([groups[g].id, v, 'F', Math.floor((p * 88) / 100), 1]);
                    if (r() < 0.5) entries.push([groups[g].id, v, 'F', Math.floor((p * 80) / 100), 10]);
                }
            }
            if ((i + 1) % 500 === 0) entries.push([customer.id, v, 'F', Math.floor((p * 70) / 100), 1]);
        });
        await insertEntries(entries);
        const pages = pagesOf(variants, rng(42));
        return { storeId: store, marketId: store, currencyCode: CurrencyCode.EUR, pages, buyerPages: pages };
    }

    async function shared(): Promise<PageSet> {
        const r = rng(3);
        const price = () => 500 + Math.floor(r() * 49_500);
        const stores: string[] = [];
        for (let s = 1; s <= 20; s++) {
            stores.push(await createBenchStore(`bench-shared-${s}`));
        }
        const variants = await insertVariants('shared', SHARED_VARIANTS, null);
        const gbase = await saveList({ code: 'g-base', ownerStoreId: null, currencyCode: CurrencyCode.EUR });
        const gsale = await saveList({
            code: 'g-sale',
            ownerStoreId: null,
            currencyCode: CurrencyCode.EUR,
            priority: 10,
            validFrom: SALE_FROM,
            validUntil: SALE_TO,
        });
        const bases = await Promise.all(stores.map(s => baseList(s)));
        for (const s of [stores[0], stores[1]]) {
            await saveList({
                code: 'pct',
                ownerStoreId: s,
                currencyCode: CurrencyCode.EUR,
                percentageAdjustment: 5,
            });
        }
        const hi3 = await saveList({
            code: 'hi',
            ownerStoreId: stores[2],
            currencyCode: CurrencyCode.EUR,
            priority: 5,
        });
        const pd4 = await saveList({ code: 'pd', ownerStoreId: stores[3], currencyCode: CurrencyCode.EUR });
        const entries: Entry[] = [];
        for (const v of variants) {
            const p = price();
            entries.push([gbase.id, v, 'F', p, 1]);
            if (r() < 0.1) entries.push([gsale.id, v, 'F', Math.floor((p * 80) / 100), 1]);
            for (const base of bases) {
                if (r() < 0.02)
                    entries.push([base.id, v, 'F', Math.floor((p * (90 + Math.floor(r() * 31))) / 100), 1]);
            }
            if (r() < 0.01) entries.push([hi3.id, v, 'F', Math.floor((p * 110) / 100), 1]);
            if (r() < 0.01) entries.push([pd4.id, v, 'P', 10, 1]);
        }
        await insertEntries(entries);
        return {
            storeId: stores[4],
            marketId: stores[4],
            currencyCode: CurrencyCode.EUR,
            pages: pagesOf(variants, rng(42)),
        };
    }

    async function time(fn: (page: ID[]) => Promise<unknown>, pages: ID[][]): Promise<[number, number]> {
        for (const page of pages.slice(0, 20)) {
            await fn(page);
        }
        const times: number[] = [];
        for (const page of pages) {
            const start = process.hrtime.bigint();
            await fn(page);
            times.push(Number(process.hrtime.bigint() - start) / 1e6);
        }
        return [percentile(times, 50), percentile(times, 95)];
    }

    function record(dataset: string, [p50, p95]: [number, number]) {
        const spike = engine === 'mysql' ? undefined : SPIKE[dataset]?.[engine];
        const pass = spike ? p50 <= spike[0] * 1.5 && p95 <= spike[1] * 2 : p95 < 10;
        const gate = spike
            ? `p50 <= ${(spike[0] * 1.5).toFixed(2)}, p95 <= ${(spike[1] * 2).toFixed(2)}`
            : 'p95 < 10';
        results.push({ dataset, p50, p95, spike, gate, pass });
        console.log(
            `${dbType} ${dataset}: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms (${gate}) ${pass ? 'PASS' : 'FAIL'}`,
        );
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        dataSource = server.app.get(TransactionalConnection).rawConnection;
        resolver = server.app.get(PriceListResolver);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        if (process.env.BENCH_OUT) {
            fs.writeFileSync(
                process.env.BENCH_OUT,
                JSON.stringify(
                    { db: dbType, sharedVariants: SHARED_VARIANTS, pages: PAGES, results },
                    null,
                    2,
                ),
            );
        }
        await server.destroy();
    });

    const generators = { simple, dach, b2b, shared };
    for (const dataset of DATASETS) {
        it(
            dataset,
            async () => {
                const set = await generators[dataset]();
                const scope = {
                    storeId: set.storeId,
                    marketId: set.marketId,
                    currencyCode: set.currencyCode,
                    now: T0,
                };
                record(
                    dataset,
                    await time(page => resolver.resolveCatalogPrices(ctx, page, scope), set.pages),
                );
                // The catalog read of the ProductPriceApplicator, which also finds the Sellers'
                // Listings in the same query: with no Seller Listings it should match the line above
                record(
                    `${dataset} offers`,
                    await time(page => resolver.resolveCatalogOffers(ctx, page, scope), set.pages),
                );
                if ('buyerPages' in set) {
                    const targetKeys = [
                        { type: 'customerGroup', targetId: '1' },
                        { type: 'customerGroup', targetId: '3' },
                        { type: 'customer', targetId: '7' },
                    ];
                    record(
                        `${dataset} buyer`,
                        await time(
                            page =>
                                resolver.resolveBuyerPrices(
                                    ctx,
                                    page.map(id => ({ productVariantId: id, quantity: 10 })),
                                    { ...scope, now: T_SALE, targetKeys },
                                ),
                            (set as { buyerPages: ID[][] }).buyerPages,
                        ),
                    );
                }
                if (process.env.BENCH_GATE === '1') {
                    expect(results.filter(r => !r.pass)).toEqual([]);
                }
            },
            30 * 60 * 1000,
        );
    }
});
