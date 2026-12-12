import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DefaultJobQueuePlugin, DefaultSearchPlugin, mergeConfig } from '@vendure/core';
import { createMarket, createTestEnvironment } from '@vendure/testing';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reindexDocument } from '../graphql/admin-definitions';
import { graphql } from '../graphql/graphql-shop';
import { getProductVariantListDocument, updateProductVariantsDocument } from '../graphql/shared-definitions';
import { awaitRunningJobs } from '../utils/await-running-jobs';
import { currencyMarketCode, inCurrencyMarket } from '../utils/currency-market';

const searchProductsByCurrencyDocument = graphql(`
    query SearchProductsByCurrency($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productVariantId
                currencyCode
                priceWithTax {
                    ... on SinglePrice {
                        value
                    }
                    ... on PriceRange {
                        min
                        max
                    }
                }
            }
        }
    }
`);

// Each Market of a Store has its own price rows, in the Market's currency
describe('Default search plugin currency indexing', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({}), DefaultJobQueuePlugin],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures', 'default-search-plugin-sort-by.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        // A Market has one currency, so the second currency is a second Market of the default Store
        await createMarket(adminClient, {
            storeId: 'T_1',
            code: currencyMarketCode(CurrencyCode.EUR),
            currencyCode: CurrencyCode.EUR,
            defaultTaxZoneId: 'T_2',
            defaultShippingZoneId: 'T_2',
        });
        const { productVariants } = await adminClient.query(getProductVariantListDocument, {
            options: { filter: { sku: { eq: 'BA40' } } },
        });
        await adminClient.query(updateProductVariantsDocument, {
            input: [
                {
                    id: productVariants.items[0].id,
                    prices: [
                        { currencyCode: CurrencyCode.USD, price: 10_000 },
                        { currencyCode: CurrencyCode.EUR, price: 9_300 },
                    ],
                },
            ],
        });
        await awaitRunningJobs(adminClient);
        await adminClient.query(reindexDocument);
        await awaitRunningJobs(adminClient);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    async function search(currencyCode: CurrencyCode, groupByProduct: boolean) {
        return shopClient.query(
            searchProductsByCurrencyDocument,
            // The SKU: "a" is a stopword in Postgres, so "Boot A" would find every boot
            { input: { term: 'BA40', groupByProduct } },
            // USD is the currency of the default Market
            currencyCode === CurrencyCode.USD ? undefined : inCurrencyMarket(currencyCode),
        );
    }

    it.each([
        [CurrencyCode.USD, 12_000],
        [CurrencyCode.EUR, 11_160],
    ])('returns only the %s indexed row for an ungrouped search', async (currencyCode, value) => {
        const { search: result } = await search(currencyCode, false);

        expect(result.totalItems).toBe(1);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({
            currencyCode,
            priceWithTax: { value },
        });
    });

    it.each([
        [CurrencyCode.USD, 12_000],
        [CurrencyCode.EUR, 11_160],
    ])('does not combine currencies in a grouped %s search', async (currencyCode, value) => {
        const { search: result } = await search(currencyCode, true);

        expect(result.totalItems).toBe(1);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({
            currencyCode,
            priceWithTax: { min: value, max: value },
        });
    });
});
