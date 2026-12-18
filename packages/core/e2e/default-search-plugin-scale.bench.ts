import { initialData } from '@tools/e2e/e2e-initial-data';
import { testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    mergeConfig,
    TransactionalConnection,
} from '@vendure/core';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reindexDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { inCurrencyMarket } from './utils/currency-market';

/**
 * Search at catalogue scale: a shared catalogue of 2,000 global variants which 5 Stores sell, a
 * Store which sells a tenth of it, and one Store with 3 Markets. Each product has 12 facets: `kind`, `range` and ten of 4 values each, for
 * the facet counts case. It logs the median time of a Shop search in each case, to compare the
 * search index layouts of two branches. It asserts no timing.
 */
const PRODUCTS = 400;
const VARIANTS_PER_PRODUCT = 5;
const STORES = 5;
const MARKET_CURRENCIES = [CurrencyCode.EUR, CurrencyCode.USD, CurrencyCode.GBP];
const JOBS_TIMEOUT_MS = 20 * 60_000;
const ITERATIONS = Number(process.env.SEARCH_BENCH_ITERATIONS ?? 200);
const COUNTED_FACETS = 10;
const COUNTED_FACET_VALUES = 4;

const listProductsDocument = graphql(`
    mutation ScaleBenchListProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const productIdsDocument = graphql(`
    query ScaleBenchProductIds($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
            }
        }
    }
`);

const searchFacetCountsDocument = graphql(`
    query ScaleBenchSearchFacetCounts($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productId
                sku
            }
            facetValues {
                count
                facetValue {
                    id
                }
            }
        }
    }
`);

function facetsOf(noun: string, p: number): string {
    const counted = Array.from(
        { length: COUNTED_FACETS },
        (_, f) => `facet ${f}:value ${f}-${(p + f) % COUNTED_FACET_VALUES}`,
    );
    return [`kind:${noun}`, `range:range ${p % 10}`, ...counted].join('|');
}

function writeCatalogueCsv(): string {
    const nouns = ['kettle', 'toaster', 'lamp', 'chair', 'table', 'mug', 'shelf', 'clock', 'rug', 'vase'];
    const sizes = ['xs', 's', 'm', 'l', 'xl'].slice(0, VARIANTS_PER_PRODUCT);
    const lines = [
        'name,slug,description,assets,facets,optionGroups,optionValues,sku,price,taxCategory,stockOnHand,trackInventory,variantAssets,variantFacets',
    ];
    for (let p = 0; p < PRODUCTS; p++) {
        const noun = nouns[p % nouns.length];
        const name = `Scale ${noun} ${p}`;
        sizes.forEach((size, v) => {
            const first = v === 0;
            lines.push(
                [
                    first ? name : '',
                    first ? `scale-${noun}-${p}` : '',
                    first ? `A ${noun} for the search bench` : '',
                    '',
                    first ? facetsOf(noun, p) : '',
                    first ? 'size' : '',
                    size,
                    `SC-${p}-${size}`,
                    (10 + ((p * 7 + v * 3) % 90)).toFixed(2),
                    'standard',
                    '100',
                    'false',
                    '',
                    '',
                ].join(','),
            );
        });
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-scale-bench-'));
    const file = path.join(dir, 'catalogue.csv');
    fs.writeFileSync(file, lines.join('\n'));
    return file;
}

async function createBenchStore(client: SimpleGraphQLClient, code: string, currencies: CurrencyCode[]) {
    client.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    const { storeId } = await createStore(client, {
        code,
        token: code,
        defaultLanguageCode: LanguageCode.en,
        currencyCode: currencies[0],
        availableCurrencyCodes: currencies,
        pricesIncludeTax: true,
        defaultShippingZoneId: 'T_1',
        defaultTaxZoneId: 'T_1',
    });
    return storeId;
}

/** Lists a batch of the shared Products in the Store, with their variants. */
async function listProducts(storeId: string, productIds: string[]) {
    for (let i = 0; i < productIds.length; i += 100) {
        await adminClient.query(listProductsDocument, {
            input: {
                storeIds: [storeId],
                productIds: productIds.slice(i, i + 100),
                status: StoreListingStatus.LISTED,
            },
        });
    }
}

async function median(run: () => Promise<unknown>): Promise<number> {
    for (let i = 0; i < 10; i++) {
        await run();
    }
    const samples: number[] = [];
    for (let i = 0; i < ITERATIONS; i++) {
        const start = performance.now();
        await run();
        samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length / 2)];
}

/**
 * Deletes the pending index jobs of the setup, one per Product and Store, which take longer to run
 * on sqljs than one reindex.
 */
async function dropIndexJobs() {
    const connection = server.app.get(TransactionalConnection).rawConnection;
    const e = (name: string) => connection.driver.escape(name);
    await connection.query(
        `DELETE FROM ${e(connection.getMetadata('JobRecord').tableName)} WHERE ${e('queueName')} = 'update-search-index' AND ${e('state')} = 'PENDING'`,
    );
    await awaitRunningJobs(adminClient, JOBS_TIMEOUT_MS);
}

const { server, adminClient, shopClient } = createTestEnvironment(
    mergeConfig(testConfig(), {
        plugins: [DefaultSearchPlugin, DefaultJobQueuePlugin],
    }),
);

const QUERIES = {
    'term, grouped': { term: 'kettle', groupByProduct: true, take: 20 },
    'browse by price': { groupByProduct: false, take: 20, sort: { price: 'ASC' as const } },
    'facet filter, grouped': {
        groupByProduct: true,
        take: 20,
        facetValueFilters: [{ or: ['T_1', 'T_2', 'T_3'] }],
    },
};

// The facet counts: 10 kinds, 10 ranges and 40 counted values, of every product in the Store
const FACET_COUNT_QUERIES = {
    'facet counts, grouped': { groupByProduct: true, take: 20 },
    'facet counts, price range': { groupByProduct: true, take: 20, priceRange: { min: 2000, max: 6000 } },
};

const results: Array<{ case: string; query: string; p50: string }> = [];

beforeAll(async () => {
    await server.init({
        initialData,
        productsCsvPath: writeCatalogueCsv(),
        customerCount: 1,
    });
    await adminClient.asSuperAdmin();
    await dropIndexJobs();

    const { products } = await adminClient.query(productIdsDocument, { options: { take: PRODUCTS } });
    const productIds = products.items.map(p => p.id);
    for (let s = 0; s < STORES; s++) {
        const storeId = await createBenchStore(adminClient, `scale-store-${s}`, [CurrencyCode.EUR]);
        await listProducts(storeId, productIds);
    }
    // A Store which sells a tenth of the shared catalogue
    const partStoreId = await createBenchStore(adminClient, 'scale-part', [CurrencyCode.EUR]);
    await listProducts(partStoreId, productIds.slice(0, PRODUCTS / 10));
    const marketsStoreId = await createBenchStore(adminClient, 'scale-markets', MARKET_CURRENCIES);
    await listProducts(marketsStoreId, productIds);
    adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    await dropIndexJobs();
    await adminClient.query(reindexDocument);
    await awaitRunningJobs(adminClient, JOBS_TIMEOUT_MS);
}, 3 * JOBS_TIMEOUT_MS);

afterAll(async () => {
    const out = process.env.SEARCH_BENCH_OUT ?? path.join(os.tmpdir(), 'search-scale-bench.json');
    fs.writeFileSync(out, JSON.stringify(results, null, 2));
    await server.destroy();
});

describe.skipIf(process.env.NODE_ENV === 'development')('Default search plugin at scale', () => {
    for (const [name, input] of Object.entries(QUERIES)) {
        it(`shared catalogue, ${STORES} Stores: ${name}`, async () => {
            let s = 0;
            const p50 = await median(async () => {
                shopClient.setSalesChannelToken(`scale-store-${s++ % STORES}`);
                const { search } = await shopClient.query(searchProductsShopDocument, { input });
                expect(search.totalItems).toBeGreaterThan(0);
            });
            results.push({ case: `${STORES} Stores x 2,000 variants`, query: name, p50: p50.toFixed(2) });
        }, 120_000);

        it(`1 Store with a tenth of the catalogue: ${name}`, async () => {
            shopClient.setSalesChannelToken('scale-part');
            const p50 = await median(async () => {
                const { search } = await shopClient.query(searchProductsShopDocument, { input });
                expect(search.totalItems).toBeGreaterThan(0);
            });
            results.push({ case: '1 Store x 200 of 2,000 variants', query: name, p50: p50.toFixed(2) });
        }, 120_000);

        it(`1 Store, ${MARKET_CURRENCIES.length} Markets: ${name}`, async () => {
            shopClient.setSalesChannelToken('scale-markets');
            let m = 0;
            const p50 = await median(async () => {
                const currency = MARKET_CURRENCIES[m++ % MARKET_CURRENCIES.length];
                const { search } = await shopClient.query(
                    searchProductsShopDocument,
                    { input },
                    currency === CurrencyCode.EUR ? {} : inCurrencyMarket(currency, 'scale-markets'),
                );
                expect(search.totalItems).toBeGreaterThan(0);
            });
            results.push({
                case: `1 Store x ${MARKET_CURRENCIES.length} Markets`,
                query: name,
                p50: p50.toFixed(2),
            });
        }, 120_000);
    }

    for (const [name, input] of Object.entries(FACET_COUNT_QUERIES)) {
        it(`shared catalogue, ${STORES} Stores: ${name}`, async () => {
            let s = 0;
            const p50 = await median(async () => {
                shopClient.setSalesChannelToken(`scale-store-${s++ % STORES}`);
                const { search } = await shopClient.query(searchFacetCountsDocument, { input });
                expect(search.facetValues.length).toBeGreaterThanOrEqual(
                    COUNTED_FACETS * COUNTED_FACET_VALUES,
                );
            });
            results.push({ case: `${STORES} Stores x 2,000 variants`, query: name, p50: p50.toFixed(2) });
        }, 120_000);
    }
});
