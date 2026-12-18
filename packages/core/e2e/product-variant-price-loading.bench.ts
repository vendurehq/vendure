/* eslint-disable no-console */
/**
 * OSS-1009: measures what a request reads, and how fast it is, as the number of Stores a
 * ProductVariant is listed in grows. Before v4.0 a variant's prices were an eager relation, so
 * every variant arrived with one price row per Channel.
 *
 * Postgres only, because the rows read come from `pg_stat_statements`. Start Postgres with
 * `-c shared_preload_libraries=pg_stat_statements`, then:
 *
 *   DB=postgres bun run bench -- e2e/product-variant-price-loading.bench.ts
 *
 * To compare two builds, run it once per build of `packages/core/dist`. `BENCH_OUT` writes the
 * results as JSON, `BENCH_STORES` sets the Store counts (default `2,50,200`),
 * `BENCH_LANGUAGES=<1-4>` adds translations in that many languages (default 1), and
 * `BENCH_DUMP=<file>` appends the three queries which read the most rows for each scenario.
 *
 * Latencies vary a lot between runs on a busy machine. The queries and rows read do not.
 */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { mergeConfig, TransactionalConnection } from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import fs from 'fs';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';

const STORE_COUNTS = (process.env.BENCH_STORES ?? '2,50,200').split(',').map(Number);
const ROW_SAMPLES = 10;
const LATENCY_SAMPLES = 50;
const THROUGHPUT_CLIENTS = 20;
const THROUGHPUT_MS = 5000;

const PRODUCT_DETAIL = gql`
    query BenchProductDetail {
        product(id: "T_1") {
            id
            variants {
                id
                price
                priceWithTax
                currencyCode
            }
        }
    }
`;
const PRODUCT_LIST = gql`
    query BenchProductList {
        products(options: { take: 10 }) {
            items {
                id
                variants {
                    id
                    price
                    priceWithTax
                }
            }
        }
    }
`;
const ACTIVE_ORDER = gql`
    query BenchActiveOrder {
        activeOrder {
            id
            lines {
                unitPriceWithTax
                productVariant {
                    id
                    price
                }
            }
            totalWithTax
        }
    }
`;
const ADD_ITEM = gql`
    mutation BenchAddItem($id: ID!) {
        addItemToOrder(productVariantId: $id, quantity: 1) {
            ... on Order {
                id
            }
        }
    }
`;
const ADMIN_VARIANTS = gql`
    query BenchAdminVariants {
        productVariants(options: { take: 100 }) {
            items {
                id
                price
                priceWithTax
                prices {
                    price
                    currencyCode
                }
            }
        }
    }
`;
const LIST_PRODUCTS = gql`
    mutation BenchListProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`;
const PRODUCT_DETAIL_FACETS = gql`
    query BenchProductDetailFacets {
        product(id: "T_1") {
            id
            variants {
                id
                facetValues {
                    code
                }
            }
        }
    }
`;
const ELIGIBLE_SHIPPING = gql`
    query BenchEligibleShipping {
        eligibleShippingMethods {
            id
            price
        }
    }
`;
const ELIGIBLE_PAYMENT = gql`
    query BenchEligiblePayment {
        eligiblePaymentMethods {
            id
            isEligible
        }
    }
`;
const SET_ADDRESS = gql`
    mutation BenchSetAddress($input: CreateAddressInput!) {
        setOrderShippingAddress(input: $input) {
            ... on Order {
                id
            }
        }
    }
`;
const CREATE_SHIPPING_METHOD = gql`
    mutation BenchCreateShippingMethod($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
        }
    }
`;
const CREATE_PAYMENT_METHOD = gql`
    mutation BenchCreatePaymentMethod($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
        }
    }
`;
const SETUP_IDS = gql`
    query BenchSetupIds {
        facets(options: { take: 100 }) {
            items {
                id
                values {
                    id
                }
            }
        }
        product(id: "T_1") {
            variants {
                id
            }
        }
    }
`;
const SET_VARIANT_FACET_VALUES = gql`
    mutation BenchSetVariantFacetValues($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`;
const UPDATE_GLOBAL_SETTINGS = gql`
    mutation BenchUpdateGlobalSettings($input: UpdateGlobalSettingsInput!) {
        updateGlobalSettings(input: $input) {
            ... on GlobalSettings {
                id
            }
        }
    }
`;
const UPDATE_FACET = gql`
    mutation BenchUpdateFacet($input: UpdateFacetInput!) {
        updateFacet(input: $input) {
            id
        }
    }
`;
const UPDATE_FACET_VALUES = gql`
    mutation BenchUpdateFacetValues($input: [UpdateFacetValueInput!]!) {
        updateFacetValues(input: $input) {
            id
        }
    }
`;
const PRODUCT_IDS = gql`
    query BenchProductIds {
        products(options: { take: 100 }) {
            items {
                id
            }
        }
    }
`;

interface ScenarioResult {
    stores: number;
    scenario: string;
    queries: number;
    rows: number;
    /** The queries which read prices from the price lists. */
    priceQueries: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    requestsPerSecond?: number;
}

describe.skipIf(process.env.DB !== 'postgres')('ProductVariant price loading benchmark', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
        }),
    );
    const results: ScenarioResult[] = [];
    let storeCount = 1;
    let productIds: string[] = [];
    /** The token of the first Store created, which the method scenarios run in. */
    let ownStoreToken: string | undefined;

    const query = (sql: string) => server.app.get(TransactionalConnection).rawConnection.query(sql);

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        await query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
        const { products } = await adminClient.query(PRODUCT_IDS);
        productIds = products.items.map((p: { id: string }) => p.id);
        const ids = await adminClient.query(SETUP_IDS);
        // The fixture's variants have no facet values of their own.
        const facetValueIds = ids.facets.items
            .flatMap((facet: { values: Array<{ id: string }> }) => facet.values.map(value => value.id))
            .slice(0, 3);
        await adminClient.query(SET_VARIANT_FACET_VALUES, {
            input: ids.product.variants.map((variant: { id: string }) => ({ id: variant.id, facetValueIds })),
        });

        // Every language multiplies the eager translations which a query joins in one result set.
        const extraLanguages = [LanguageCode.de, LanguageCode.fr, LanguageCode.es].slice(
            0,
            Number(process.env.BENCH_LANGUAGES ?? 1) - 1,
        );
        if (extraLanguages.length) {
            const translations = (name: string) =>
                extraLanguages.map(languageCode => ({ languageCode, name: `${name} ${languageCode}` }));
            await adminClient.query(UPDATE_GLOBAL_SETTINGS, {
                input: { availableLanguages: [LanguageCode.en, ...extraLanguages] },
            });
            for (const facet of ids.facets.items) {
                await adminClient.query(UPDATE_FACET, {
                    input: { id: facet.id, translations: translations('facet') },
                });
                await adminClient.query(UPDATE_FACET_VALUES, {
                    input: facet.values.map((value: { id: string }) => ({
                        id: value.id,
                        translations: translations('value'),
                    })),
                });
            }
            await adminClient.query(SET_VARIANT_FACET_VALUES, {
                input: ids.product.variants.map((variant: { id: string }) => ({
                    id: variant.id,
                    translations: translations('variant'),
                })),
            });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        console.table(results);
        if (process.env.BENCH_OUT) {
            fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2));
        }
        await server.destroy();
    });

    async function growToStores(target: number) {
        while (storeCount < target) {
            const code = `bench-${storeCount}`;
            ownStoreToken ??= code;
            const { storeId } = await createStore(adminClient, {
                code,
                token: code,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await adminClient.query(LIST_PRODUCTS, {
                input: { storeIds: [storeId], productIds, status: StoreListingStatus.LISTED },
            });
            // The facets of the fixture are global, so every Store reads them. Each Store has a
            // shipping and a payment method of its own, as each tenant or seller would. They are
            // created in the Store, which owns them.
            adminClient.setSalesChannelToken(code);
            await adminClient.query(CREATE_SHIPPING_METHOD, {
                input: {
                    code: `${code}-shipping`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: {
                        code: 'default-shipping-eligibility-checker',
                        arguments: [{ name: 'orderMinimum', value: '0' }],
                    },
                    calculator: {
                        code: 'default-shipping-calculator',
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'taxRate', value: '0' },
                            { name: 'includesTax', value: 'auto' },
                        ],
                    },
                    translations: [
                        { languageCode: LanguageCode.en, name: `${code} shipping`, description: '' },
                    ],
                },
            });
            await adminClient.query(CREATE_PAYMENT_METHOD, {
                input: {
                    code: `${code}-payment`,
                    enabled: true,
                    handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    translations: [{ languageCode: LanguageCode.en, name: `${code} payment` }],
                },
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            storeCount++;
        }
    }

    /** Queries and rows read by the database for one call, averaged over several. */
    async function measureRows(run: () => Promise<unknown>) {
        await run();
        await query('SELECT pg_stat_statements_reset()');
        for (let i = 0; i < ROW_SAMPLES; i++) {
            await run();
        }
        const [stats] = await query(
            `SELECT COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(rows), 0) AS rows
             FROM pg_stat_statements
             WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND query NOT ILIKE '%pg_stat_statements%'`,
        );
        const [priceStats] = await query(
            `SELECT COALESCE(SUM(calls), 0) AS calls
             FROM pg_stat_statements
             WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
               AND query NOT ILIKE '%pg_stat_statements%'
               AND query ILIKE '%price_list_entry%'`,
        );
        if (process.env.BENCH_DUMP) {
            // The queries which read the most rows, to see where they come from.
            const top = await query(
                `SELECT rows / calls AS rows_per_call, LEFT(REGEXP_REPLACE(query, '\\s+', ' ', 'g'), 400) AS query
                 FROM pg_stat_statements
                 WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
                   AND query NOT ILIKE '%pg_stat_statements%'
                 ORDER BY rows DESC LIMIT 3`,
            );
            fs.appendFileSync(process.env.BENCH_DUMP, JSON.stringify(top) + '\n');
        }
        return {
            queries: Math.round(Number(stats.calls) / ROW_SAMPLES),
            rows: Math.round(Number(stats.rows) / ROW_SAMPLES),
            priceQueries: Math.round(Number(priceStats.calls) / ROW_SAMPLES),
        };
    }

    async function measureLatency(run: () => Promise<unknown>) {
        const times: number[] = [];
        for (let i = 0; i < LATENCY_SAMPLES; i++) {
            const start = performance.now();
            await run();
            times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        const round = (n: number) => Math.round(n * 10) / 10;
        return {
            meanMs: round(times.reduce((a, b) => a + b, 0) / times.length),
            p50Ms: round(times[Math.floor(times.length / 2)]),
            p95Ms: round(times[Math.floor(times.length * 0.95)]),
        };
    }

    /** Requests per second with several clients sending the same anonymous Shop query. */
    async function measureThroughput(document: typeof PRODUCT_DETAIL) {
        const end = Date.now() + THROUGHPUT_MS;
        let count = 0;
        await Promise.all(
            Array.from({ length: THROUGHPUT_CLIENTS }, async () => {
                while (Date.now() < end) {
                    await shopClient.query(document);
                    count++;
                }
            }),
        );
        return Math.round(count / (THROUGHPUT_MS / 1000));
    }

    async function record(scenario: string, run: () => Promise<unknown>, throughput?: typeof PRODUCT_DETAIL) {
        const rows = await measureRows(run);
        const latency = await measureLatency(run);
        const requestsPerSecond = throughput ? await measureThroughput(throughput) : undefined;
        results.push({ stores: storeCount, scenario, ...rows, ...latency, requestsPerSecond });
    }

    for (const target of STORE_COUNTS) {
        it(
            `measures with ${target} Stores`,
            async () => {
                await growToStores(target);
                shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await shopClient.asAnonymousUser();

                const detail = await shopClient.query(PRODUCT_DETAIL);
                expect(detail.product.variants.length).toBeGreaterThan(0);
                await record('Shop: product detail', () => shopClient.query(PRODUCT_DETAIL), PRODUCT_DETAIL);
                await record('Shop: product list (10)', () => shopClient.query(PRODUCT_LIST));
                await record('Shop: product detail, facet values', () =>
                    shopClient.query(PRODUCT_DETAIL_FACETS),
                );

                await shopClient.query(ADD_ITEM, { id: 'T_1' });
                await shopClient.query(ADD_ITEM, { id: 'T_2' });
                await record('Shop: activeOrder (2 lines)', () => shopClient.query(ACTIVE_ORDER));
                await record('Shop: addItemToOrder', () => shopClient.query(ADD_ITEM, { id: 'T_3' }));
                // The methods are checked out in a Store of its own, which owns them.
                if (!ownStoreToken) {
                    throw new Error('The method scenarios need at least 2 Stores (BENCH_STORES)');
                }
                shopClient.setSalesChannelToken(ownStoreToken);
                await shopClient.asAnonymousUser();
                await shopClient.query(ADD_ITEM, { id: 'T_1' });
                await shopClient.query(SET_ADDRESS, {
                    input: { streetLine1: '1 Bench St', countryCode: 'GB' },
                });
                await record('Shop (own Store): eligibleShippingMethods', () =>
                    shopClient.query(ELIGIBLE_SHIPPING),
                );
                await record('Shop (own Store): eligiblePaymentMethods', () =>
                    shopClient.query(ELIGIBLE_PAYMENT),
                );
                shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                await record('Admin: productVariants (100)', () => adminClient.query(ADMIN_VARIANTS));
            },
            30 * 60 * 1000,
        );
    }
});
