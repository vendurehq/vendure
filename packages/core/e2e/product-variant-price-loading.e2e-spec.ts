/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, SortOrder } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    mergeConfig,
    PriceListEntry,
    PriceResolver,
    ProductPriceApplicator,
    ProductVariant,
    ProductVariantService,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { reindexDocument } from './graphql/admin-definitions';
import { graphql as graphqlAdmin, ResultOf } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import {
    createProductDocument,
    createProductVariantsDocument,
    getProductWithVariantsDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { currencyMarketCode } from './utils/currency-market';
import { listProductsInStores } from './utils/store-catalog-listing';

const getVariantPricesShopDocument = graphqlShop(`
    query GetVariantPricesShop($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                sku
                price
                priceWithTax
                currencyCode
            }
        }
    }
`);

const getPageVariantPricesShopDocument = graphqlShop(`
    query GetPageVariantPricesShop($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
                variants {
                    id
                    sku
                    price
                    priceWithTax
                    currencyCode
                }
            }
        }
    }
`);

const getVariantListPricesShopDocument = graphqlShop(`
    query GetVariantListPricesShop($id: ID!) {
        product(id: $id) {
            variantList(options: { sort: { id: ASC } }) {
                items {
                    id
                    sku
                    price
                    priceWithTax
                    currencyCode
                }
            }
        }
    }
`);

const getVariantPricesSortedDocument = graphqlAdmin(`
    query GetVariantPricesSorted($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                price
                prices {
                    currencyCode
                    price
                }
            }
        }
    }
`);

const getVariantsSortedByPriceDocument = graphqlAdmin(`
    query GetVariantsSortedByPrice($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                id
                sku
                price
            }
        }
    }
`);

/**
 * OSS-1009: a ProductVariant's prices are not loaded with it. The prices of the active Store are
 * resolved from its PriceLists when a variant is priced. Every path that prices a variant must still show
 * each Channel its own price.
 *
 * Based on the tests of vendurehq/vendure#5492 by Andreas Bresch.
 */
describe('ProductVariant price loading', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ indexStockStatus: false }), DefaultJobQueuePlugin],
        }),
    );

    const SECOND_CHANNEL_TOKEN = 'second_channel_token';
    const PRICE_FACTOR = 2;
    let product: NonNullable<ResultOf<typeof getProductWithVariantsDocument>['product']>;

    const productGuard: ErrorResultGuard<{ id: string }> = createErrorResultGuard(input => !!input.id);
    const orderGuard: ErrorResultGuard<{ lines: unknown[] }> = createErrorResultGuard(input => !!input.lines);

    function expectedSecondChannelPrice(price: number | null) {
        return Math.round((price ?? 0) * PRICE_FACTOR);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await awaitRunningJobs(adminClient, 10_000, 1000);

        const secondStore = await createStore(adminClient, {
            code: 'second-channel',
            token: SECOND_CHANNEL_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });

        const { product: defaultChannelProduct } = await adminClient.query(getProductWithVariantsDocument, {
            id: 'T_1',
        });
        productGuard.assertSuccess(defaultChannelProduct);
        product = defaultChannelProduct;

        await listProductsInStores(adminClient, [product.id], [secondStore.storeId]);
        // The second Store sells the Product at its own prices
        adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        await adminClient.query(updateProductVariantsDocument, {
            input: product.variants.map(v => ({ id: v.id, price: expectedSecondChannelPrice(v.price) })),
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await awaitRunningJobs(adminClient, 10_000, 1000);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    // The base prices of a variant: the entry of the global default list and of the Store's base list
    async function basePriceLists(variantId: string) {
        const entries = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(PriceListEntry)
            .find({ where: { productVariantId: variantId, minQuantity: 1 }, relations: { priceList: true } });
        return entries
            .map(e => (e.priceList.isBase ? `base:${String(e.priceList.ownerStoreId)}` : e.priceList.code))
            .sort();
    }

    // A plain query does not load the variant's prices
    it('a plain repository query does not load the prices', async () => {
        const id = product.variants[0].id.replace('T_', '');
        const plain = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(ProductVariant)
            .findOne({ where: { id } });
        expect(plain?.listPrice).toBeUndefined();
        expect(await basePriceLists(id)).toEqual(['base:2', 'default-usd']);
    });

    // Saving a priced variant must not change the prices of its other Stores
    it("saving a priced variant keeps the other Stores' prices", async () => {
        const connection = server.app.get(TransactionalConnection);
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        const id = product.variants[0].id.replace('T_', '');
        const variant = await connection.getRepository(ctx, ProductVariant).findOneOrFail({
            where: { id },
            relations: { taxCategory: true },
        });
        await server.app.get(ProductPriceApplicator).applyStorePriceAndTax(variant, ctx);
        expect(variant.listPrice).toBe(product.variants[0].price);

        await connection.getRepository(ctx, ProductVariant).save(variant);

        expect(await basePriceLists(id)).toEqual(['base:2', 'default-usd']);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads the variants of a page of Products with one price query', async () => {
        // The reference values come from `variantList`, which is not batched
        const single = new Map<string, unknown>();
        for (const id of ['T_1', 'T_2', 'T_3']) {
            const result = await shopClient.query(getVariantListPricesShopDocument, { id });
            single.set(id, result.product?.variantList.items);
        }
        const resolvePrices = vi.spyOn(server.app.get(PriceResolver), 'resolveCatalogOffers');
        const listVariants = vi.spyOn(server.app.get(ProductVariantService), 'getVariantsByProductId');

        const { products } = await shopClient.query(getPageVariantPricesShopDocument, {
            options: { take: 3, sort: { id: SortOrder.ASC } },
        });

        expect(resolvePrices).toHaveBeenCalledTimes(1);
        expect(listVariants).not.toHaveBeenCalled();
        expect(products.items.map(p => p.id)).toEqual(['T_1', 'T_2', 'T_3']);
        // Each Product has the variants and prices which it has on its own
        for (const item of products.items) {
            expect(item.variants).toEqual(single.get(item.id));
        }
    });

    it('applies the list limit to the variants of each Product of a page', async () => {
        const options = { options: { take: 2, sort: { id: SortOrder.ASC } } };
        const unlimited = await shopClient.query(getPageVariantPricesShopDocument, options);
        const { apiOptions } = server.app.get(ConfigService);
        const { shopListQueryLimit } = apiOptions;
        let limited: typeof unlimited;
        try {
            Object.assign(apiOptions, { shopListQueryLimit: 2 });
            limited = await shopClient.query(getPageVariantPricesShopDocument, options);
        } finally {
            Object.assign(apiOptions, { shopListQueryLimit });
        }

        expect(unlimited.products.items[0].variants.length).toBeGreaterThan(2);
        expect(limited.products.items.map(p => p.variants)).toEqual(
            unlimited.products.items.map(p => p.variants.slice(0, 2)),
        );
    });

    // Two SalesChannels of one Store are set up by hand, on one context
    it('does not batch together two SalesChannels which share a Store', async () => {
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'shop',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        const variantService = server.app.get(ProductVariantService);
        const batch = vi.spyOn(variantService as any, 'getVariantsByProductIds');

        const first = variantService.loadVariantsByProductId(ctx, 1);
        const otherSalesChannel = Object.assign(
            Object.create(Object.getPrototypeOf(ctx.salesChannel)),
            ctx.salesChannel,
            { id: 999 },
        );
        Object.assign(ctx, { _salesChannel: otherSalesChannel });
        const second = variantService.loadVariantsByProductId(ctx, 1);
        await Promise.all([first, second]);

        expect(batch).toHaveBeenCalledTimes(2);
    });

    it('applies the Admin list limit to the variants of a Product', async () => {
        const { apiOptions } = server.app.get(ConfigService);
        const { adminListQueryLimit } = apiOptions;
        try {
            Object.assign(apiOptions, { adminListQueryLimit: 2 });
            const { product: limited } = await adminClient.query(getProductWithVariantsDocument, {
                id: 'T_1',
            });
            expect(limited?.variants.map(v => v.id)).toEqual(['T_1', 'T_2']);
        } finally {
            Object.assign(apiOptions, { adminListQueryLimit });
        }
    });

    it('Admin API shows each Store its own prices, with one price row per Store', async () => {
        adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        const { product: secondChannelProduct } = await adminClient.query(getProductWithVariantsDocument, {
            id: product.id,
        });
        productGuard.assertSuccess(secondChannelProduct);

        expect(secondChannelProduct.variants.map(v => v.price)).toEqual(
            product.variants.map(v => expectedSecondChannelPrice(v.price)),
        );
        expect(secondChannelProduct.variants.map(v => v.prices.length)).toEqual(
            product.variants.map(() => 1),
        );
        expect(secondChannelProduct.variants.map(v => v.prices[0].price)).toEqual(
            product.variants.map(v => expectedSecondChannelPrice(v.price)),
        );

        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { product: defaultChannelProduct } = await adminClient.query(getProductWithVariantsDocument, {
            id: product.id,
        });
        productGuard.assertSuccess(defaultChannelProduct);
        expect(defaultChannelProduct.variants.map(v => v.price)).toEqual(product.variants.map(v => v.price));
        // The default Store sells the global Product at the global default prices, and has no rows of its own
        expect(defaultChannelProduct.variants.map(v => v.prices.length)).toEqual(
            product.variants.map(() => 0),
        );
    });

    it('Shop API shows each Store its own prices on the product', async () => {
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { product: defaultChannelProduct } = await shopClient.query(getVariantPricesShopDocument, {
            id: product.id,
        });
        expect(defaultChannelProduct?.variants.map(v => v.price)).toEqual(product.variants.map(v => v.price));
        expect(defaultChannelProduct?.variants.map(v => v.priceWithTax)).toEqual(
            product.variants.map(v => v.priceWithTax),
        );

        shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        const { product: secondChannelProduct } = await shopClient.query(getVariantPricesShopDocument, {
            id: product.id,
        });
        expect(secondChannelProduct?.variants.map(v => v.price)).toEqual(
            product.variants.map(v => expectedSecondChannelPrice(v.price)),
        );
        expect(secondChannelProduct?.variants.map(v => v.priceWithTax)).toEqual(
            product.variants.map(v => expectedSecondChannelPrice(v.priceWithTax)),
        );
    });

    it('addItemToOrder resolves each catalog price once, with no other price query', async () => {
        const [variant, other] = product.variants;
        const resolver = server.app.get(PriceResolver);
        const resolveCatalog = vi.spyOn(resolver, 'resolveCatalogOffers');
        const resolveBuyer = vi.spyOn(resolver, 'resolveBuyerPrices');
        const logQuery = vi.spyOn(server.app.get(TransactionalConnection).rawConnection.logger, 'logQuery');
        const priceQueries = () =>
            logQuery.mock.calls.filter(([query]) => String(query).includes('price_list_entry')).length;
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();

        // A new line in a new Order: only the added variant is priced
        const first = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variant.id,
            quantity: 1,
        });
        orderGuard.assertSuccess(first.addItemToOrder);
        expect(resolveCatalog).toHaveBeenCalledTimes(1);
        expect(resolveCatalog.mock.calls[0][1]).toHaveLength(1);
        expect(resolveBuyer).not.toHaveBeenCalled();
        expect(priceQueries()).toBe(1);

        // A second line: the Order's lines in one query, then the added variant
        resolveCatalog.mockClear();
        logQuery.mockClear();
        const second = await shopClient.query(addItemToOrderDocument, {
            productVariantId: other.id,
            quantity: 1,
        });
        orderGuard.assertSuccess(second.addItemToOrder);
        expect(resolveCatalog).toHaveBeenCalledTimes(2);
        expect(resolveBuyer).not.toHaveBeenCalled();
        expect(priceQueries()).toBe(2);

        // More of a line in the Order: its variant carries its price, and the new quantity needs a
        // buyer price
        resolveCatalog.mockClear();
        logQuery.mockClear();
        const third = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variant.id,
            quantity: 1,
        });
        orderGuard.assertSuccess(third.addItemToOrder);
        expect(resolveCatalog).toHaveBeenCalledTimes(1);
        expect(resolveBuyer).toHaveBeenCalledTimes(1);
        expect(priceQueries()).toBe(2);
    });

    it('an order line is priced in the Channel of its order', async () => {
        const variant = product.variants[0];

        shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();
        const { addItemToOrder: secondChannelOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variant.id,
            quantity: 1,
        });
        orderGuard.assertSuccess(secondChannelOrder);
        expect(secondChannelOrder.lines[0].unitPrice).toBe(expectedSecondChannelPrice(variant.price));
        expect(secondChannelOrder.lines[0].unitPriceWithTax).toBe(
            expectedSecondChannelPrice(variant.priceWithTax),
        );

        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();
        const { addItemToOrder: defaultChannelOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: variant.id,
            quantity: 1,
        });
        orderGuard.assertSuccess(defaultChannelOrder);
        expect(defaultChannelOrder.lines[0].unitPrice).toBe(variant.price);
        expect(defaultChannelOrder.lines[0].unitPriceWithTax).toBe(variant.priceWithTax);
    });

    // OSS-1009 — sorting by price uses the prices of the active Channel only: the cheapest variant
    // of the default Channel is made the most expensive in the second Channel
    it('a variant list sorted by price is sorted by the prices of the active channel', async () => {
        const cheapest = [...product.variants].sort((a, b) => a.price! - b.price!)[0];
        adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        try {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: cheapest.id, price: 999_999 }],
            });
            const { productVariants } = await adminClient.query(getVariantsSortedByPriceDocument, {
                options: { sort: { price: SortOrder.ASC }, take: 10 },
            });
            expect(productVariants.totalItems).toBe(product.variants.length);
            const prices = productVariants.items.map(item => item.price);
            expect(prices).toEqual([...prices].sort((a, b) => a! - b!));
            expect(productVariants.items[productVariants.items.length - 1].id).toBe(cheapest.id);
        } finally {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: cheapest.id, price: expectedSecondChannelPrice(cheapest.price) }],
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    });

    it('the search index holds each Channel its own price', async () => {
        for (const token of [E2E_DEFAULT_SALES_CHANNEL_TOKEN, SECOND_CHANNEL_TOKEN]) {
            adminClient.setSalesChannelToken(token);
            await adminClient.query(reindexDocument, {});
            await awaitRunningJobs(adminClient, 10_000, 1000);
        }
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        const indexedPricesBySku = async (token: string) => {
            shopClient.setSalesChannelToken(token);
            const { search } = await shopClient.query(searchProductsShopDocument, {
                input: { groupByProduct: false, take: 100 },
            });
            return new Map(
                search.items
                    .filter(item => item.productId === product.id)
                    .map(item => [item.sku, 'value' in item.price! ? item.price.value : undefined]),
            );
        };

        const defaultChannelPrices = await indexedPricesBySku(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const secondChannelPrices = await indexedPricesBySku(SECOND_CHANNEL_TOKEN);
        for (const variant of product.variants) {
            expect(defaultChannelPrices.get(variant.sku)).toBe(variant.price);
            expect(secondChannelPrices.get(variant.sku)).toBe(expectedSecondChannelPrice(variant.price));
        }
    });

    // OSS-1009 — the join which sorts by price holds one price per variant, in the active currency,
    // but each variant still returns every price of the active Channel
    it('returns every currency of the Store when the list is sorted and paginated by price', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await createMarket(adminClient, {
            storeId: 'T_1',
            code: currencyMarketCode(CurrencyCode.EUR),
            currencyCode: CurrencyCode.EUR,
            defaultTaxZoneId: 'T_1',
            defaultShippingZoneId: 'T_1',
        });
        await adminClient.query(updateProductVariantsDocument, {
            input: product.variants.map((variant, i) => ({
                id: variant.id,
                prices: [
                    { currencyCode: CurrencyCode.USD, price: variant.price! },
                    { currencyCode: CurrencyCode.EUR, price: 100 + i },
                ],
            })),
        });
        const byUsdPriceDesc = [...product.variants].sort((a, b) => b.price! - a.price!);

        const { productVariants } = await adminClient.query(getVariantPricesSortedDocument, {
            options: {
                filter: { productId: { eq: product.id } },
                sort: { price: SortOrder.DESC },
                take: 2,
                skip: 1,
            },
        });

        expect(productVariants.items.map(item => item.id)).toEqual(byUsdPriceDesc.slice(1, 3).map(v => v.id));
        for (const item of productVariants.items) {
            expect(item.prices.map(p => p.currencyCode).sort()).toEqual([CurrencyCode.EUR, CurrencyCode.USD]);
        }
    });

    // A Store's Product is sorted by its owner's base prices, also in a global context
    it("sorts a Store's Product by the base prices of its owner, in the Store and in a global context", async () => {
        adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Store lamp',
                        slug: 'store-lamp',
                        description: '',
                    },
                ],
            },
        });
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'STORE-LAMP-S',
                    price: 300,
                    translations: [{ languageCode: LanguageCode.en, name: 'Small' }],
                },
                {
                    productId: createProduct.id,
                    sku: 'STORE-LAMP-L',
                    price: 500,
                    translations: [{ languageCode: LanguageCode.en, name: 'Large' }],
                },
            ],
        });
        const sortedByPrice = async (token: string | null) => {
            adminClient.setSalesChannelToken(token);
            const { productVariants } = await adminClient.query(getVariantsSortedByPriceDocument, {
                options: { filter: { productId: { eq: createProduct.id } }, sort: { price: SortOrder.DESC } },
            });
            return productVariants.items.map(item => item.sku);
        };
        try {
            expect(await sortedByPrice(SECOND_CHANNEL_TOKEN)).toEqual(['STORE-LAMP-L', 'STORE-LAMP-S']);
            // A global context, because the default Store does not list the second Store's Product
            expect(await sortedByPrice(null)).toEqual(['STORE-LAMP-L', 'STORE-LAMP-S']);
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    });
});
