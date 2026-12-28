/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { Query, Resolver } from '@nestjs/graphql';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    LanguageCode,
    ListingStatus,
    Permission,
} from '@vendure/common/lib/generated-types';
import {
    Ctx,
    EventBus,
    Market,
    MarketEvent,
    mergeConfig,
    Order,
    PaymentMethod,
    PluginCommonModule,
    PriceListEntry,
    RequestContext,
    SalesChannel,
    StockLocation,
    Session,
    StoreService,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import { writeBaseLists } from '@vendure/core/dist/service/helpers/price-list/base-price-lists';
import {
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createCountryDocument, getTaxCategoryListDocument } from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createCollectionDocument,
    createTaxRateDocument,
    getCountryListDocument,
    getZonesDocument,
    updateProductVariantsDocument,
    getStoreDocument,
    deleteStoreResultMessageDocument,
    deleteMarketDocument,
    deleteZoneDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, removeAllLinesDocument } from './graphql/shop-definitions';
import { createAdminWithRole } from './utils/admin-with-role';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { expectRejects } from './utils/expect-rejects';
import {
    createListingDocument,
    createSellerDocument,
    setListingStatusDocument,
} from './utils/marketplace-fixture';
import { findBaseList, insertPriceListEntries } from './utils/price-list-test-data';
import { sellerScope, storeScope } from './utils/role-scope';
import { updateStoreDocument } from './utils/store-catalog-listing';
/** Reports the Market and currency of the request's context. */
@Resolver()
class ActiveMarketResolver {
    @Query()
    activeMarketProbe(@Ctx() ctx: RequestContext) {
        return { id: ctx.market?.id, code: ctx.market?.code, currencyCode: ctx.currencyCode };
    }
}

const probeSchema = gql`
    type ActiveMarketProbe {
        id: ID
        code: String
        currencyCode: String
    }
    extend type Query {
        activeMarketProbe: ActiveMarketProbe!
    }
`;

@VendurePlugin({
    imports: [PluginCommonModule],
    shopApiExtensions: { schema: probeSchema, resolvers: [ActiveMarketResolver] },
    adminApiExtensions: { schema: probeSchema, resolvers: [ActiveMarketResolver] },
})
class ActiveMarketProbePlugin {}

function createMarketTestEnvironment() {
    return createTestEnvironment(mergeConfig(testConfig(), { plugins: [ActiveMarketProbePlugin] }));
}

const marketTestData = {
    initialData,
    productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
    customerCount: 1,
};

const activeMarketDocument = gql`
    query ActiveMarketProbe {
        activeMarketProbe {
            id
            code
            currencyCode
        }
    }
`;

const marketFragment = graphql(`
    fragment MarketFields on Market {
        id
        storeId
        code
        isDefault
        currencyCode
        defaultLanguageCode
        availableLanguageCodes
        pricesIncludeTax
        taxCountryCode
        defaultTaxZone {
            id
        }
        defaultShippingZone {
            id
        }
        countries {
            id
            code
        }
        stockLocations {
            id
            name
        }
    }
`);

const marketsDocument = graphql(
    `
        query Markets($storeId: ID, $sellerId: ID, $allStores: Boolean, $options: MarketListOptions) {
            markets(storeId: $storeId, sellerId: $sellerId, allStores: $allStores, options: $options) {
                items {
                    ...MarketFields
                }
                totalItems
            }
        }
    `,
    [marketFragment],
);

const marketCurrencyCodesDocument = graphql(`
    query MarketCurrencyCodes {
        marketCurrencyCodes
    }
`);

async function marketCurrencyCodes(client: SimpleGraphQLClient) {
    return (await client.query(marketCurrencyCodesDocument)).marketCurrencyCodes;
}

// The fields of a Market which a Seller context reads, as the Dashboard's price list page does
const sellerMarketsDocument = graphql(`
    query SellerMarkets($storeId: ID, $sellerId: ID, $allStores: Boolean) {
        markets(storeId: $storeId, sellerId: $sellerId, allStores: $allStores) {
            items {
                id
                storeId
                code
                currencyCode
            }
            totalItems
        }
    }
`);

const marketDocument = graphql(
    `
        query Market($id: ID!) {
            market(id: $id) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const createMarketDocument = graphql(
    `
        mutation CreateMarket($input: CreateMarketInput!) {
            createMarket(input: $input) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const updateMarketDocument = graphql(
    `
        mutation UpdateMarket($input: UpdateMarketInput!) {
            updateMarket(input: $input) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const storesDocument = graphql(`
    query MarketStores {
        stores {
            items {
                id
                code
                defaultMarket {
                    id
                }
                defaultSalesChannel {
                    id
                }
            }
        }
    }
`);

async function getInitialStore(client: SimpleGraphQLClient) {
    const { stores } = await client.query(storesDocument);
    expect(stores.items).toHaveLength(1);
    return stores.items[0];
}

const createZoneDocument = graphql(`
    mutation CreateZoneForMarket($input: CreateZoneInput!) {
        createZone(input: $input) {
            id
        }
    }
`);

const shopProductsDocument = gql`
    query MarketProducts {
        products(options: { take: 1 }) {
            items {
                id
                variants {
                    currencyCode
                }
            }
        }
    }
`;

const variantPriceDocument = gql`
    query MarketVariantPrice {
        product(id: "T_1") {
            variants {
                id
                price
                priceWithTax
                currencyCode
            }
        }
    }
`;

const addItemDocument = shopGraphql(`
    mutation MarketAddItem {
        addItemToOrder(productVariantId: "T_1", quantity: 1) {
            ... on Order {
                id
                currencyCode
                lines {
                    unitPrice
                    unitPriceWithTax
                }
            }
        }
    }
`);

const orderScopeDocument = gql`
    query MarketOrderScope($id: ID!) {
        order(id: $id) {
            currencyCode
            storeId
            salesChannelId
            market {
                id
                code
            }
            lines {
                quantity
                unitPrice
            }
        }
    }
`;

const activeOrderIdDocument = shopGraphql(`
    query MarketActiveOrderId {
        activeOrder {
            id
        }
    }
`);

const setShippingCountryDocument = shopGraphql(`
    mutation MarketShippingCountry($countryCode: String!) {
        setOrderShippingAddress(input: { streetLine1: "1 Main Street", countryCode: $countryCode }) {
            ... on Order {
                shippingAddress {
                    countryCode
                }
            }
        }
    }
`);

const setOrderMarketDocument = shopGraphql(`
    mutation MarketSetOrderMarket($marketCode: String!) {
        setOrderMarket(marketCode: $marketCode) {
            ... on Order {
                currencyCode
            }
            ... on ShippingCountryNotInMarketError {
                errorCode
                countryCode
                marketCode
            }
        }
    }
`);

const setDraftOrderMarketDocument = graphql(`
    mutation MarketSetDraftOrderMarket($orderId: ID!, $marketId: ID!) {
        setDraftOrderMarket(orderId: $orderId, marketId: $marketId) {
            ... on Order {
                currencyCode
                lines {
                    unitPrice
                }
            }
        }
    }
`);

const createDraftOrderDocument = graphql(`
    mutation MarketCreateDraftOrder {
        createDraftOrder {
            id
            currencyCode
        }
    }
`);

const addItemToDraftOrderDocument = graphql(`
    mutation MarketAddItemToDraftOrder($orderId: ID!) {
        addItemToDraftOrder(orderId: $orderId, input: { productVariantId: "T_1", quantity: 1 }) {
            ... on Order {
                currencyCode
                lines {
                    unitPrice
                }
            }
        }
    }
`);

const addVariantToDraftOrderDocument = graphql(`
    mutation MarketAddVariantToDraftOrder($orderId: ID!, $productVariantId: ID!) {
        addItemToDraftOrder(orderId: $orderId, input: { productVariantId: $productVariantId, quantity: 1 }) {
            ... on Order {
                lines {
                    productVariant {
                        id
                    }
                }
            }
            ... on VariantNotPurchasableError {
                errorCode
                reason
            }
        }
    }
`);

const deleteDraftOrderDocument = graphql(`
    mutation MarketDeleteDraftOrder($orderId: ID!) {
        deleteDraftOrder(orderId: $orderId) {
            result
        }
    }
`);

/**
 * A Store sells into Markets: regions with one currency each. Each Store has a default Market,
 * and further Markets are created with the Market API. Each Market has its own currency and tax
 * settings. The Admin API client is in a global context, which names its Store in the inputs that
 * need one, unless a test names a Store with a SalesChannel token.
 */
describe('Markets', () => {
    const { server, adminClient, shopClient } = createMarketTestEnvironment();
    const storeAdmin = { emailAddress: 'market-admin@test.com', password: 'test-password' };

    let countryIds: Record<string, string>;
    let defaultStoreId: string;
    let defaultMarketId: string;
    let defaultSalesChannelId: string;
    let euStore: { storeId: string; token: string; defaultMarketId: string };
    let atMarketId: string;

    beforeAll(async () => {
        await server.init(marketTestData);
        await adminClient.asSuperAdmin();
        // With several Stores, a Shop API request names its SalesChannel: the default one, unless a
        // test names another. The Admin API requests stay in a global context.
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { countries } = await adminClient.query(getCountryListDocument, {});
        countryIds = Object.fromEntries(countries.items.map(c => [c.code, c.id]));
        const defaultStore = await getInitialStore(adminClient);
        defaultStoreId = defaultStore.id;
        defaultMarketId = defaultStore.defaultMarket.id;
        defaultSalesChannelId = defaultStore.defaultSalesChannel.id;
        euStore = await createStore(adminClient, {
            code: 'eu-store',
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // A failed test must not leave its Market header to the next one
    afterEach(() => {
        shopClient.setMarketCode(null);
        adminClient.setMarketCode(null);
    });

    it('limits global currency codes to the Stores still covered by the administrator', async () => {
        const coverage = vi.spyOn(server.app.get(StoreService), 'getCoveredStoreIds');
        try {
            coverage.mockResolvedValueOnce([euStore.storeId.replace(/^T_/, '')]);
            expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.EUR]);
            coverage.mockResolvedValueOnce([]);
            expect(await marketCurrencyCodes(adminClient)).toEqual([]);
        } finally {
            coverage.mockRestore();
        }
    });

    describe("a Store's default Market", () => {
        it('is the only Market of the default Store, with the code of the Store and its settings', async () => {
            const { markets } = await adminClient.query(marketsDocument, { storeId: defaultStoreId });
            expect(markets.totalItems).toBe(1);
            const [market] = markets.items;
            expect(market.id).toBe(defaultMarketId);
            expect(market.storeId).toBe(defaultStoreId);
            expect(market.isDefault).toBe(true);
            expect(market.code).toBe('default-store');
            expect(market.currencyCode).toBe(CurrencyCode.USD);
        });

        it('is the default Market of a Store which createStore() made', async () => {
            const { markets } = await adminClient.query(marketsDocument, { storeId: euStore.storeId });
            expect(markets.items.map(m => [m.id, m.isDefault, m.currencyCode])).toEqual([
                [euStore.defaultMarketId, true, CurrencyCode.EUR],
            ]);
        });

        it('keeps the settings which updateMarket writes to it', async () => {
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: { id: euStore.defaultMarketId, pricesIncludeTax: false, taxCountryCode: 'GB' },
            });
            expect(updateMarket.pricesIncludeTax).toBe(false);
            expect(updateMarket.taxCountryCode).toBe('GB');
            const { market } = await adminClient.query(marketDocument, { id: euStore.defaultMarketId });
            expect(market).toMatchObject({ pricesIncludeTax: false, taxCountryCode: 'GB' });
        });

        it("can't be deleted", async () => {
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, {
                id: euStore.defaultMarketId,
            });
            expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteMarket.message).toContain('is the default Market of its Store');
        });
    });

    describe('CRUD in a global context', () => {
        it('creates a Market in the given Store', async () => {
            const { createMarket: market } = await adminClient.query(createMarketDocument, {
                input: {
                    storeId: euStore.storeId,
                    code: 'at',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    taxCountryCode: 'AT',
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                    countryIds: [countryIds.AT],
                },
            });
            atMarketId = market.id;
            expect(market).toEqual(
                expect.objectContaining({
                    storeId: euStore.storeId,
                    code: 'at',
                    isDefault: false,
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    availableLanguageCodes: [LanguageCode.en],
                    taxCountryCode: 'AT',
                    defaultTaxZone: { id: 'T_1' },
                    countries: [{ id: countryIds.AT, code: 'AT' }],
                }),
            );
        });

        it('lists the Markets of the Store', async () => {
            const { markets } = await adminClient.query(marketsDocument, {
                storeId: euStore.storeId,
                options: { sort: { code: 'ASC' } },
            });
            expect(markets.items.map(m => m.code)).toEqual(['at', 'eu-store']);
        });

        it('filters the Markets on their assortment mode, which is always ALL_EXCEPT', async () => {
            const { markets: allExcept } = await adminClient.query(marketsDocument, {
                storeId: euStore.storeId,
                options: { filter: { assortment: { eq: 'ALL_EXCEPT' } } },
            });
            expect(allExcept.totalItems).toBe(2);

            const { markets: only } = await adminClient.query(marketsDocument, {
                storeId: euStore.storeId,
                options: { filter: { assortment: { eq: 'ONLY' } } },
            });
            expect(only.totalItems).toBe(0);
        });

        it('rejects a code which the Store already has', async () => {
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: euStore.storeId,
                            code: 'at',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                        },
                    }),
                'The Store already has a Market with the code "at"',
            );
        });

        it('allows the same code in another Store', async () => {
            const market = await createMarket(adminClient, {
                storeId: defaultStoreId,
                code: 'at',
                currencyCode: CurrencyCode.EUR,
            });
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: market.id });
            expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        });

        it('rejects an unknown tax country and a language which is not available', async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: atMarketId, taxCountryCode: 'XX' },
                    }),
                'The taxCountryCode "XX" is not the code of a country',
            );
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: atMarketId, availableLanguageCodes: [LanguageCode.ja] },
                    }),
                'The language "ja" is not one of the available languages',
            );
        });

        it('updates a Market which is not the default', async () => {
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: {
                    id: atMarketId,
                    code: 'austria',
                    countryIds: [countryIds.AT, countryIds.GB],
                    pricesIncludeTax: false,
                },
            });
            expect(updateMarket.code).toBe('austria');
            expect(updateMarket.pricesIncludeTax).toBe(false);
            expect(updateMarket.countries.map(c => c.code).sort()).toEqual(['AT', 'GB']);
            // The Store keeps its own code
            const { store } = await adminClient.query(getStoreDocument, { id: euStore.storeId });
            expect(store?.code).toBe('eu-store');
            await adminClient.query(updateMarketDocument, { input: { id: atMarketId, code: 'at' } });
        });

        it("lists the context's Store without a storeId in a Store context", async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            try {
                const { markets } = await adminClient.query(marketsDocument, {});
                expect(markets.items.map(m => m.id)).toEqual([defaultMarketId]);
            } finally {
                adminClient.setSalesChannelToken(null);
            }
        });
    });

    describe('with allStores', () => {
        it('lists the Markets of every Store in a global context', async () => {
            const { markets } = await adminClient.query(marketsDocument, {
                allStores: true,
                options: { sort: { code: 'ASC' } },
            });
            expect(markets.items.map(m => [m.code, m.storeId, m.isDefault])).toEqual([
                ['at', euStore.storeId, false],
                ['default-store', defaultStoreId, true],
                ['eu-store', euStore.storeId, true],
            ]);
            expect(markets.totalItems).toBe(3);
        });

        it('filters, sorts and pages them as one list', async () => {
            const { markets: page } = await adminClient.query(marketsDocument, {
                allStores: true,
                options: { sort: { code: 'DESC' }, skip: 1, take: 1 },
            });
            expect(page.items.map(m => m.code)).toEqual(['default-store']);
            expect(page.totalItems).toBe(3);

            const { markets: inEuro } = await adminClient.query(marketsDocument, {
                allStores: true,
                options: { filter: { currencyCode: { eq: CurrencyCode.EUR } }, take: 1 },
            });
            expect(inEuro.items).toHaveLength(1);
            expect(inEuro.totalItems).toBe(2);
        });

        it('still needs a storeId in a global context without it, or when it is false', async () => {
            for (const allStores of [undefined, null, false]) {
                await expectRejects(
                    () => adminClient.query(marketsDocument, { allStores }),
                    'A Market belongs to a Store: pass a storeId in a global context',
                );
            }
        });

        it('lists only the Stores which the administrator covers', async () => {
            const coverage = vi.spyOn(server.app.get(StoreService), 'getCoveredStoreIds');
            try {
                coverage.mockResolvedValueOnce([euStore.storeId.replace(/^T_/, '')]);
                const { markets } = await adminClient.query(marketsDocument, { allStores: true });
                expect(markets.items.map(m => m.id).sort()).toEqual(
                    [atMarketId, euStore.defaultMarketId].sort(),
                );
                expect(markets.totalItems).toBe(2);
                coverage.mockResolvedValueOnce([]);
                const { markets: none } = await adminClient.query(marketsDocument, { allStores: true });
                expect(none).toEqual({ items: [], totalItems: 0 });
            } finally {
                coverage.mockRestore();
            }
        });

        it('lists only the Store of a Store context', async () => {
            adminClient.setStoreHeader(euStore.storeId);
            try {
                const { markets } = await adminClient.query(marketsDocument, { allStores: true });
                expect(markets.items.map(m => m.id).sort()).toEqual(
                    [atMarketId, euStore.defaultMarketId].sort(),
                );
                expect(markets.totalItems).toBe(2);
            } finally {
                adminClient.setStoreHeader(undefined);
            }
        });

        it('rejects a storeId, which contradicts it', async () => {
            await expectRejects(
                () => adminClient.query(marketsDocument, { allStores: true, storeId: euStore.storeId }),
                'The arguments allStores and storeId contradict each other',
            );
            const { markets } = await adminClient.query(marketsDocument, {
                allStores: false,
                storeId: euStore.storeId,
            });
            expect(markets.totalItems).toBe(2);
        });
    });

    describe('Market resolution', () => {
        it("uses the Store's default Market without a Market header", async () => {
            shopClient.setSalesChannelToken(euStore.token);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(euStore.defaultMarketId);
        });

        it('uses the Market which the header names', async () => {
            shopClient.setSalesChannelToken(euStore.token);
            shopClient.setMarketCode('at');
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe).toEqual({ id: atMarketId, code: 'at', currencyCode: CurrencyCode.EUR });
            // Catalog queries work in the second Market (the new Store lists no products yet)
            const { products } = await shopClient.query(shopProductsDocument);
            expect(products.items).toEqual([]);
            shopClient.setMarketCode(null);
        });

        it('rejects a code which names no Market of the Store', async () => {
            shopClient.setSalesChannelToken(euStore.token);
            shopClient.setMarketCode('ch');
            await expectRejects(
                () => shopClient.query(activeMarketDocument),
                'The Store "eu-store" has no Market with the code "ch"',
            );
            shopClient.setMarketCode(null);
        });

        it("rejects the code of another Store's Market", async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            shopClient.setMarketCode('at');
            await expectRejects(
                () => shopClient.query(activeMarketDocument),
                'has no Market with the code "at"',
            );
            shopClient.setMarketCode(null);
        });

        it('uses the only Market of a Store without a header', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(defaultMarketId);
        });

        it('resolves the Market of Admin API requests too', async () => {
            adminClient.setSalesChannelToken(euStore.token);
            adminClient.setMarketCode('at');
            const { activeMarketProbe } = await adminClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(atMarketId);
            adminClient.setMarketCode(null);
            adminClient.setSalesChannelToken(null);
        });
    });

    describe('in a Store context', () => {
        beforeAll(async () => {
            await createAdminWithRole(
                adminClient,
                storeAdmin,
                [
                    Permission.ReadMarket,
                    Permission.CreateMarket,
                    Permission.UpdateMarket,
                    Permission.DeleteMarket,
                ],
                [storeScope(euStore.storeId)],
            );
            await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
            adminClient.setSalesChannelToken(euStore.token);
        });

        afterAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it("lists the Markets of the context's Store", async () => {
            const { markets } = await adminClient.query(marketsDocument, {});
            expect(markets.items.map(m => m.id).sort()).toEqual([atMarketId, euStore.defaultMarketId].sort());
        });

        it('lists only them with allStores', async () => {
            const { markets } = await adminClient.query(marketsDocument, { allStores: true });
            expect(markets.items.map(m => m.id).sort()).toEqual([atMarketId, euStore.defaultMarketId].sort());
            expect(markets.totalItems).toBe(2);
        });

        it("can't read a Market of another Store", async () => {
            const { market } = await adminClient.query(marketDocument, { id: defaultMarketId });
            expect(market).toBeNull();
            await expectRejects(
                () => adminClient.query(marketsDocument, { storeId: defaultStoreId }),
                'You are not currently authorized to perform this action',
            );
        });

        it("creates, updates and deletes a Market in the context's Store", async () => {
            const { createMarket: de } = await adminClient.query(createMarketDocument, {
                input: {
                    code: 'de',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    countryIds: [countryIds.GB],
                },
            });
            expect(de.storeId).toBe(euStore.storeId);
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: { id: de.id, taxCountryCode: 'GB' },
            });
            expect(updateMarket.taxCountryCode).toBe('GB');
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: de.id });
            expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        });

        it("can't create a Market in another Store", async () => {
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: defaultStoreId,
                            code: 'other',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                        },
                    }),
                'You are not currently authorized to perform this action',
            );
        });

        it("can't update or delete a Market of another Store", async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: defaultMarketId, pricesIncludeTax: true },
                    }),
                'No Market with the id',
            );
            await expectRejects(
                () => adminClient.query(deleteMarketDocument, { id: defaultMarketId }),
                'No Market with the id',
            );
        });

        it("allows UpdateMarket to change the Store's default Market without granting UpdateStore", async () => {
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: { id: euStore.defaultMarketId, pricesIncludeTax: true },
            });
            expect(updateMarket.pricesIncludeTax).toBe(true);
            // Restore original value
            const { updateMarket: restored } = await adminClient.query(updateMarketDocument, {
                input: { id: euStore.defaultMarketId, pricesIncludeTax: false },
            });
            expect(restored.pricesIncludeTax).toBe(false);

            // Still cannot call updateStore directly with only UpdateMarket
            await expectRejects(
                () =>
                    adminClient.query(updateStoreDocument, {
                        input: { id: euStore.storeId, trackInventory: false },
                    }),
                'You are not currently authorized to perform this action',
            );
        });
    });

    describe('permissions', () => {
        beforeAll(async () => {
            const admin = { emailAddress: 'no-markets@test.com', password: 'test-password' };
            await createAdminWithRole(
                adminClient,
                admin,
                [Permission.ReadOrder],
                [storeScope(euStore.storeId), storeScope(defaultStoreId)],
            );
            await adminClient.asUserWithCredentials(admin.emailAddress, admin.password);
        });

        afterAll(async () => {
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it('needs a Market or Settings permission', async () => {
            adminClient.setSalesChannelToken(euStore.token);
            await expectRejects(
                () => adminClient.query(marketsDocument, {}),
                'You are not currently authorized to perform this action',
            );
        });

        it('reads currency codes for the selected Store without combining Store assignments', async () => {
            adminClient.setSalesChannelToken(euStore.token);
            expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.EUR]);
            adminClient.setSalesChannelToken(null);
            await expectRejects(
                () => marketCurrencyCodes(adminClient),
                'You are not currently authorized to perform this action',
            );
            adminClient.setStoreHeader(euStore.storeId);
            expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.EUR]);
            adminClient.setStoreHeader(defaultStoreId);
            expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.USD]);
        });
    });

    // The Markets a price list of a Seller can name
    describe('of a Seller', () => {
        const sellerAdmin = { emailAddress: 'market-seller-admin@test.com', password: 'test-password' };
        const priceListAdmin = { emailAddress: 'market-seller-prices@test.com', password: 'test-password' };
        const storePriceListAdmin = {
            emailAddress: 'market-store-prices@test.com',
            password: 'test-password',
        };
        let sellerId: string;
        let idleSellerId: string;
        let sellerStore: { storeId: string; token: string; defaultMarketId: string };
        let pendingListingId: string;

        beforeAll(async () => {
            sellerId = (await adminClient.query(createSellerDocument, { input: { name: 'Market Seller' } }))
                .createSeller.id;
            idleSellerId = (await adminClient.query(createSellerDocument, { input: { name: 'Idle Seller' } }))
                .createSeller.id;
            sellerStore = await createStore(adminClient, { code: 'seller-store' });
            const { createListing: approved } = await adminClient.query(createListingDocument, {
                input: { productVariantId: 'T_1', storeId: euStore.storeId, sellerId },
            });
            await adminClient.query(setListingStatusDocument, {
                id: approved.id,
                status: ListingStatus.LISTED,
            });
            const { createListing: pending } = await adminClient.query(createListingDocument, {
                input: { productVariantId: 'T_1', storeId: sellerStore.storeId, sellerId },
            });
            pendingListingId = pending.id;
            await createAdminWithRole(
                adminClient,
                sellerAdmin,
                [Permission.ReadMarket],
                [sellerScope(sellerId)],
            );
            await createAdminWithRole(
                adminClient,
                priceListAdmin,
                [Permission.ReadPriceList],
                [sellerScope(sellerId)],
            );
            await createAdminWithRole(
                adminClient,
                storePriceListAdmin,
                [Permission.ReadPriceList],
                [storeScope(euStore.storeId)],
            );
        });

        afterEach(async () => {
            adminClient.setSellerHeader(undefined);
            adminClient.setStoreHeader(undefined);
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
        });

        it('lists the Markets of the Stores where the Seller has a LISTED Listing', async () => {
            const { markets } = await adminClient.query(marketsDocument, {
                sellerId,
                options: { sort: { code: 'ASC' } },
            });
            // Not those of seller-store, whose Listing is still pending
            expect(markets.items.map(m => m.id)).toEqual([atMarketId, euStore.defaultMarketId]);
            expect(markets.totalItems).toBe(2);
        });

        it('pages them', async () => {
            const { markets } = await adminClient.query(marketsDocument, {
                sellerId,
                options: { sort: { code: 'ASC' }, take: 1, skip: 1 },
            });
            expect(markets.items.map(m => m.id)).toEqual([euStore.defaultMarketId]);
            expect(markets.totalItems).toBe(2);
        });

        it('lists no Market for a Seller with no approved Listing', async () => {
            const { markets } = await adminClient.query(marketsDocument, { sellerId: idleSellerId });
            expect(markets).toEqual({ items: [], totalItems: 0 });
        });

        it('narrows them to the given Store, which is empty when the Seller does not sell there', async () => {
            const { markets: inEuStore } = await adminClient.query(marketsDocument, {
                sellerId,
                storeId: euStore.storeId,
            });
            expect(inEuStore.totalItems).toBe(2);
            const { markets: inDefaultStore } = await adminClient.query(marketsDocument, {
                sellerId,
                storeId: defaultStoreId,
            });
            expect(inDefaultStore).toEqual({ items: [], totalItems: 0 });
        });

        it('adds the Markets of a Store once its Listing is approved', async () => {
            await adminClient.query(setListingStatusDocument, {
                id: pendingListingId,
                status: ListingStatus.LISTED,
            });
            const { markets } = await adminClient.query(marketsDocument, { sellerId });
            expect(markets.items.map(m => m.id).sort()).toEqual(
                [atMarketId, euStore.defaultMarketId, sellerStore.defaultMarketId].sort(),
            );
        });

        it("lists only the context's Store in a Store context", async () => {
            await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
            adminClient.setSalesChannelToken(euStore.token);
            const { markets } = await adminClient.query(marketsDocument, { sellerId });
            expect(markets.items.map(m => m.id).sort()).toEqual([atMarketId, euStore.defaultMarketId].sort());
            await expectRejects(
                () => adminClient.query(marketsDocument, { sellerId, storeId: sellerStore.storeId }),
                'You are not currently authorized to perform this action',
            );
        });

        // The Markets which the Seller's price lists can name
        it("lists the Seller's own Markets for its admin with ReadPriceList, in every Store it sells in", async () => {
            await adminClient.asUserWithCredentials(priceListAdmin.emailAddress, priceListAdmin.password);
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(sellerId);
            const { markets } = await adminClient.query(sellerMarketsDocument, { sellerId });
            expect(markets.items.map(m => m.id).sort()).toEqual(
                [atMarketId, euStore.defaultMarketId, sellerStore.defaultMarketId].sort(),
            );
            // A Store header does not narrow them, a storeId does
            adminClient.setStoreHeader(euStore.storeId);
            const { markets: withStoreHeader } = await adminClient.query(sellerMarketsDocument, { sellerId });
            expect(withStoreHeader.totalItems).toBe(3);
            adminClient.setStoreHeader(undefined);
            const { markets: inSellerStore } = await adminClient.query(sellerMarketsDocument, {
                sellerId,
                storeId: sellerStore.storeId,
            });
            expect(inSellerStore.items.map(m => m.id)).toEqual([sellerStore.defaultMarketId]);
        });

        it("gives a Seller's admin the same Markets with allStores", async () => {
            await adminClient.asUserWithCredentials(priceListAdmin.emailAddress, priceListAdmin.password);
            adminClient.setSellerHeader(sellerId);
            const { markets } = await adminClient.query(sellerMarketsDocument, { sellerId, allStores: true });
            expect(markets.items.map(m => m.id).sort()).toEqual(
                [atMarketId, euStore.defaultMarketId, sellerStore.defaultMarketId].sort(),
            );
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, { allStores: true }),
                'You are not currently authorized to perform this action',
            );
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, { sellerId: idleSellerId, allStores: true }),
                'You are not currently authorized to perform this action',
            );
            await expectRejects(
                () =>
                    adminClient.query(sellerMarketsDocument, {
                        sellerId,
                        storeId: sellerStore.storeId,
                        allStores: true,
                    }),
                'The arguments allStores and storeId contradict each other',
            );

            // A global administrator who acts for the Seller is in its context too
            await adminClient.asSuperAdmin();
            adminClient.setSellerHeader(sellerId);
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, { allStores: true }),
                'You are not currently authorized to perform this action',
            );
        });

        it('offers no Store or global currencies in an implicit or explicit Seller context', async () => {
            await adminClient.asUserWithCredentials(priceListAdmin.emailAddress, priceListAdmin.password);
            expect(await marketCurrencyCodes(adminClient)).toEqual([]);

            await adminClient.asSuperAdmin();
            adminClient.setSellerHeader(sellerId);
            expect(await marketCurrencyCodes(adminClient)).toEqual([]);
            adminClient.setStoreHeader(euStore.storeId);
            expect(await marketCurrencyCodes(adminClient)).toEqual([]);
        });

        it("refuses a Seller's admin the Markets of another Seller, or of a Store", async () => {
            await adminClient.asUserWithCredentials(priceListAdmin.emailAddress, priceListAdmin.password);
            adminClient.setSellerHeader(sellerId);
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, { sellerId: idleSellerId }),
                'You are not currently authorized to perform this action',
            );
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, {}),
                'You are not currently authorized to perform this action',
            );
            await expectRejects(
                () => adminClient.query(sellerMarketsDocument, { storeId: euStore.storeId }),
                'You are not currently authorized to perform this action',
            );
        });

        // A Seller context reads a Market's identity, not its Store's configuration
        it("hides the Store's Zones, stock locations and assortment list of a Market from a Seller's admin", async () => {
            await adminClient.asUserWithCredentials(priceListAdmin.emailAddress, priceListAdmin.password);
            adminClient.setSalesChannelToken(null);
            adminClient.setSellerHeader(sellerId);
            for (const field of [
                'defaultTaxZone { id }',
                'defaultShippingZone { id }',
                'stockLocations { id }',
                'assortmentProductIds',
                'assortmentVariantIds',
            ]) {
                await expectRejects(
                    () =>
                        adminClient.query(
                            gql(`
                                query SellerMarketStoreConfig($sellerId: ID) {
                                    markets(sellerId: $sellerId) { items { id ${field} } }
                                }
                            `),
                            { sellerId },
                        ),
                    'You are not currently authorized to perform this action',
                );
            }
        });

        // ReadPriceList reads Markets only in a Seller context
        it('refuses a Store admin with ReadPriceList alone', async () => {
            await adminClient.asUserWithCredentials(
                storePriceListAdmin.emailAddress,
                storePriceListAdmin.password,
            );
            adminClient.setSalesChannelToken(euStore.token);
            await expectRejects(
                () => adminClient.query(marketsDocument, { sellerId }),
                'You are not currently authorized to perform this action',
            );
            await expectRejects(
                () => adminClient.query(marketsDocument, {}),
                'You are not currently authorized to perform this action',
            );
        });

        it("can't be read by a Seller's admin, whose role holds no Market permission", async () => {
            await adminClient.asUserWithCredentials(sellerAdmin.emailAddress, sellerAdmin.password);
            adminClient.setSellerHeader(sellerId);
            await expectRejects(
                () => adminClient.query(marketsDocument, { sellerId }),
                'You are not currently authorized to perform this action',
            );
        });
    });

    // One Store selling into Germany and Austria in EUR, and Switzerland in CHF
    describe('prices, tax and currency per Market', () => {
        const dachMarketIds: Record<string, string> = {};
        let chOrderId: string;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asSuperAdmin();
            const { zones } = await adminClient.query(getZonesDocument, {});
            const europeId = zones.items.find(z => z.name === 'Europe')?.id as string;
            const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
            const standardId = taxCategories.items.find(c => c.name === 'Standard Tax')?.id as string;
            for (const [code, name, rate] of [
                ['DE', 'Germany', 19],
                ['CH', 'Switzerland', 8.1],
            ] as const) {
                const { createCountry } = await adminClient.query(createCountryDocument, {
                    input: { code, enabled: true, translations: [{ languageCode: LanguageCode.en, name }] },
                });
                countryIds[code] = createCountry.id;
                await adminClient.query(createTaxRateDocument, {
                    input: {
                        name: `${name} standard`,
                        enabled: true,
                        value: rate,
                        categoryId: standardId,
                        regionId: createCountry.id,
                    },
                });
            }
            // Austria has no rate of its own: the Europe Zone's 20% applies
            for (const [code, currencyCode] of [
                ['DE', CurrencyCode.EUR],
                ['AT', CurrencyCode.EUR],
                ['CH', CurrencyCode.CHF],
            ] as const) {
                const market = await createMarket(adminClient, {
                    storeId: defaultStoreId,
                    code: code.toLowerCase(),
                    currencyCode,
                    taxCountryCode: code,
                    defaultTaxZoneId: europeId,
                    countryIds: [countryIds[code]],
                });
                dachMarketIds[market.code] = market.id;
            }
            // A ProductVariant has a price, so it is written in the context of a Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await adminClient.query(updateProductVariantsDocument, {
                input: [
                    {
                        id: 'T_1',
                        prices: [
                            { currencyCode: CurrencyCode.EUR, price: 1000 },
                            { currencyCode: CurrencyCode.CHF, price: 1100 },
                        ],
                    },
                ],
            });
            adminClient.setSalesChannelToken(null);
        });

        it.each([
            ['de', CurrencyCode.EUR, 1000, 1190],
            ['at', CurrencyCode.EUR, 1000, 1200],
            ['ch', CurrencyCode.CHF, 1100, 1189],
        ])(
            'prices in the currency and with the tax of the Market %s',
            async (code, currencyCode, price, withTax) => {
                shopClient.setMarketCode(code);
                const { product } = await shopClient.query(variantPriceDocument);
                expect(product.variants.find((v: { id: string }) => v.id === 'T_1')).toEqual({
                    id: 'T_1',
                    price,
                    priceWithTax: withTax,
                    currencyCode,
                });
            },
        );

        it('accepts a currency code in the query string only when it is the currency of the Market', async () => {
            shopClient.setMarketCode('ch');
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument, undefined, {
                currencyCode: 'CHF',
            });
            expect(activeMarketProbe.currencyCode).toBe(CurrencyCode.CHF);
            await expectRejects(
                () => shopClient.query(activeMarketDocument, undefined, { currencyCode: 'EUR' }),
                'The currency "EUR" was requested, but the Market of the request uses "CHF"',
            );
        });

        it('creates an Order in the currency of the Market, with its tax', async () => {
            await shopClient.asAnonymousUser();
            shopClient.setMarketCode('ch');
            const { addItemToOrder } = await shopClient.query(addItemDocument);
            expect(addItemToOrder).toEqual({
                id: expect.any(String),
                currencyCode: CurrencyCode.CHF,
                lines: [{ unitPrice: 1100, unitPriceWithTax: 1189 }],
            });
        });

        it('records the Store, Market and SalesChannel of the Order', async () => {
            const { activeOrder } = await shopClient.query(activeOrderIdDocument);
            chOrderId = activeOrder!.id;
            const { order } = await adminClient.query(orderScopeDocument, { id: chOrderId });
            expect(order).toEqual(
                expect.objectContaining({
                    currencyCode: CurrencyCode.CHF,
                    storeId: defaultStoreId,
                    salesChannelId: defaultSalesChannelId,
                    market: { id: dachMarketIds.ch, code: 'ch' },
                }),
            );
        });

        // The Market is chosen per request, so a request in another Market of the same Store does
        // not write the session's active scope
        it("keeps the session's active Market when a request names another Market", async () => {
            const sessions = server.app.get(TransactionalConnection).rawConnection.getRepository(Session);
            const token = shopClient.getAuthToken();
            const before = await sessions.findOneByOrFail({ token });
            const chMarketId = dachMarketIds.ch.replace(/^T_/, '');
            expect(String(before.activeMarketId)).toBe(chMarketId);
            shopClient.setMarketCode('de');
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe.code).toBe('de');
            const after = await sessions.findOneByOrFail({ token });
            expect([after.activeStoreId, String(after.activeMarketId), after.updatedAt]).toEqual([
                before.activeStoreId,
                chMarketId,
                before.updatedAt,
            ]);
        });

        it('keeps the Market of an Order with lines when a request names another Market', async () => {
            shopClient.setMarketCode('de');
            const { addItemToOrder } = await shopClient.query(addItemDocument);
            expect(addItemToOrder).toEqual({
                id: chOrderId,
                currencyCode: CurrencyCode.CHF,
                lines: [{ unitPrice: 1100, unitPriceWithTax: 1189 }],
            });
            const { order } = await adminClient.query(orderScopeDocument, { id: chOrderId });
            expect(order.market.code).toBe('ch');
            expect(order.lines).toEqual([{ quantity: 2, unitPrice: 1100 }]);
        });

        it('refuses a shipping address outside the countries of the Market of the Order', async () => {
            // The request is in the German Market, but the Order is in the Swiss one
            shopClient.setMarketCode('de');
            await expectRejects(
                () => shopClient.query(setShippingCountryDocument, { countryCode: 'DE' }),
                'The Order can\'t be shipped to "DE": it is not a country of its Market "ch"',
            );
            const { setOrderShippingAddress } = await shopClient.query(setShippingCountryDocument, {
                countryCode: 'CH',
            });
            // the country is valid, so the union resolves to Order
            expect(
                (
                    setOrderShippingAddress as Extract<
                        typeof setOrderShippingAddress,
                        { shippingAddress: unknown }
                    >
                ).shippingAddress!.countryCode,
            ).toBe('CH');
        });

        it("doesn't move an Order to a Market which doesn't ship to its shipping address", async () => {
            shopClient.setMarketCode('ch');
            const { setOrderMarket } = await shopClient.query(setOrderMarketDocument, { marketCode: 'de' });
            expect(setOrderMarket).toEqual({
                errorCode: 'SHIPPING_COUNTRY_NOT_IN_MARKET_ERROR',
                countryCode: 'CH',
                marketCode: 'de',
            });
            const { order } = await adminClient.query(orderScopeDocument, { id: chOrderId });
            expect(order.market.code).toBe('ch');
        });

        it("leaves an empty Order in its Market when the request's Market doesn't ship to its address", async () => {
            await shopClient.asAnonymousUser();
            shopClient.setMarketCode('ch');
            const { addItemToOrder } = await shopClient.query(addItemDocument);
            await shopClient.query(setShippingCountryDocument, { countryCode: 'CH' });
            await shopClient.query(removeAllLinesDocument);

            shopClient.setMarketCode('de');
            const { addItemToOrder: added } = await shopClient.query(addItemDocument);
            expect(added).toEqual({
                id: (addItemToOrder as Extract<typeof addItemToOrder, { id: string }>).id,
                currencyCode: CurrencyCode.CHF,
                lines: [{ unitPrice: 1100, unitPriceWithTax: 1189 }],
            });
        });

        it('prices a draft Order in the Market it was created in', async () => {
            // Draft Orders are created in the context of a Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            adminClient.setMarketCode('ch');
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            expect(createDraftOrder.currencyCode).toBe(CurrencyCode.CHF);
            // A later request in the default Market
            adminClient.setMarketCode(null);
            const { addItemToDraftOrder } = await adminClient.query(addItemToDraftOrderDocument, {
                orderId: createDraftOrder.id,
            });
            expect(addItemToDraftOrder).toEqual({
                currencyCode: CurrencyCode.CHF,
                lines: [{ unitPrice: 1100 }],
            });

            const { setDraftOrderMarket } = await adminClient.query(setDraftOrderMarketDocument, {
                orderId: createDraftOrder.id,
                marketId: dachMarketIds.de,
            });
            expect(setDraftOrderMarket).toEqual({
                currencyCode: CurrencyCode.EUR,
                lines: [{ unitPrice: 1000 }],
            });
            // Back, so that the EUR Markets have no Orders for the currency removal below
            const { setDraftOrderMarket: back } = await adminClient.query(setDraftOrderMarketDocument, {
                orderId: createDraftOrder.id,
                marketId: dachMarketIds.ch,
            });
            expect((back as Extract<typeof back, { currencyCode: unknown }>).currencyCode).toBe(
                CurrencyCode.CHF,
            );
            adminClient.setSalesChannelToken(null);
        });

        // An Order is priced in its Market, in its own currency
        it("can't delete a Market with Orders, or change its currency", async () => {
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: dachMarketIds.ch });
            expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteMarket.message).toContain(
                'The Market "ch" can\'t be deleted, because it has Orders',
            );
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: dachMarketIds.ch, currencyCode: CurrencyCode.EUR },
                    }),
                'The currency of the Market "ch" can\'t change, because it has Orders',
            );
        });

        it('deletes a Market without Orders, and publishes its deletion', async () => {
            const deleted: MarketEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(MarketEvent)
                .subscribe(event => event.type === 'deleted' && deleted.push(event));
            try {
                for (const code of ['de', 'at']) {
                    const { deleteMarket } = await adminClient.query(deleteMarketDocument, {
                        id: dachMarketIds[code],
                    });
                    expect(deleteMarket.result).toBe(DeletionResult.DELETED);
                }
                const { markets } = await adminClient.query(marketsDocument, { storeId: defaultStoreId });
                expect(markets.items.map(m => m.code)).not.toEqual(expect.arrayContaining(['de']));
                expect(markets.items.map(m => m.code)).not.toEqual(expect.arrayContaining(['at']));
                await vi.waitFor(() =>
                    expect(deleted.map(e => String(e.entity.id)).sort()).toEqual(
                        [dachMarketIds.de, dachMarketIds.at].map(id => id.replace(/^T_/, '')).sort(),
                    ),
                );
            } finally {
                subscription.unsubscribe();
            }
        });
    });

    describe('the assortment list', () => {
        const assortmentDocument = graphql(`
            mutation AddToMarketAssortment($input: MarketAssortmentInput!) {
                addToMarketAssortment(input: $input) {
                    id
                    assortmentProductIds
                    assortmentVariantIds
                }
            }
        `);
        const removeExclusionsDocument = graphql(`
            mutation RemoveFromMarketAssortment($input: MarketAssortmentInput!) {
                removeFromMarketAssortment(input: $input) {
                    id
                    assortmentProductIds
                    assortmentVariantIds
                }
            }
        `);
        const adminPurchasableDocument = graphql(`
            query ExcludedVariantPurchasable($id: ID!) {
                productVariant(id: $id) {
                    purchasable {
                        isPurchasable
                        reason
                    }
                }
            }
        `);
        const shopProductDocument = gql`
            query ShopProductInMarket {
                product(id: "T_1") {
                    variants {
                        id
                    }
                }
                products {
                    totalItems
                }
            }
        `;
        let mxMarketId: string;

        beforeAll(async () => {
            const { market } = await adminClient.query(marketDocument, { id: defaultMarketId });
            ({ id: mxMarketId } = await createMarket(adminClient, {
                storeId: defaultStoreId,
                code: 'mx',
                currencyCode: CurrencyCode.USD,
                defaultTaxZoneId: market?.defaultTaxZone?.id,
            }));
            // The catalog of the default Store is read and written in its context
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        afterAll(() => {
            adminClient.setMarketCode(null);
            adminClient.setSalesChannelToken(null);
        });

        it('hide an excluded variant in the Market only', async () => {
            const { addToMarketAssortment } = await adminClient.query(assortmentDocument, {
                input: { marketId: mxMarketId, productVariantIds: ['T_2'] },
            });
            expect(addToMarketAssortment.assortmentVariantIds).toEqual(['T_2']);

            shopClient.setMarketCode('mx');
            const inMx = await shopClient.query(shopProductDocument);
            expect(inMx.product.variants.map((v: { id: string }) => v.id)).toEqual(['T_1', 'T_3', 'T_4']);
            shopClient.setMarketCode(null);
            const elsewhere = await shopClient.query(shopProductDocument);
            expect(elsewhere.product.variants.map((v: { id: string }) => v.id)).toEqual([
                'T_1',
                'T_2',
                'T_3',
                'T_4',
            ]);
        });

        it('give the Admin reason NOT_IN_MARKET, and UNAVAILABLE to a shopper', async () => {
            adminClient.setMarketCode('mx');
            const { productVariant } = await adminClient.query(adminPurchasableDocument, { id: 'T_2' });
            expect(productVariant?.purchasable).toEqual({ isPurchasable: false, reason: 'NOT_IN_MARKET' });

            shopClient.setMarketCode('mx');
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });
            expect(addItemToOrder).toMatchObject({
                errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                reason: 'UNAVAILABLE',
            });
        });

        // An item added to an Order is checked in the Market of the Order, as its price and its
        // checkout are, and not in the Market of the request
        it('refuse an excluded variant in a draft Order of the Market, whatever the Market of the request', async () => {
            adminClient.setMarketCode('mx');
            const { createDraftOrder: inMx } = await adminClient.query(createDraftOrderDocument);
            adminClient.setMarketCode(null);
            const { createDraftOrder: inDefault } = await adminClient.query(createDraftOrderDocument);
            try {
                const { addItemToDraftOrder: refused } = await adminClient.query(
                    addVariantToDraftOrderDocument,
                    { orderId: inMx.id, productVariantId: 'T_2' },
                );
                expect(refused).toEqual({
                    errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                    reason: 'NOT_IN_MARKET',
                });

                adminClient.setMarketCode('mx');
                const { addItemToDraftOrder: added } = await adminClient.query(
                    addVariantToDraftOrderDocument,
                    { orderId: inDefault.id, productVariantId: 'T_2' },
                );
                expect(added).toEqual({ lines: [{ productVariant: { id: 'T_2' } }] });
            } finally {
                adminClient.setMarketCode(null);
                for (const { id } of [inMx, inDefault]) {
                    await adminClient.query(deleteDraftOrderDocument, { orderId: id });
                }
            }
        });

        it('keep an Order with an excluded variant out of the Market, unless its line is removed', async () => {
            const moveOrderDocument = gql`
                mutation MoveOrderToMarket($removeUnpurchasable: Boolean) {
                    setOrderMarket(marketCode: "mx", removeUnpurchasable: $removeUnpurchasable) {
                        ... on Order {
                            market {
                                code
                            }
                            lines {
                                productVariant {
                                    sku
                                }
                            }
                        }
                        ... on OrderLinesNotPurchasableError {
                            errorCode
                            lines {
                                productVariantId
                                reason
                            }
                        }
                    }
                }
            `;
            const activeOrderDocument = gql`
                query OrderToMove {
                    activeOrder {
                        market {
                            code
                        }
                        lines {
                            id
                        }
                    }
                }
            `;
            shopClient.setMarketCode(null);
            await shopClient.asAnonymousUser();
            for (const productVariantId of ['T_1', 'T_2']) {
                await shopClient.query(addItemToOrderDocument, { productVariantId, quantity: 1 });
            }
            const { activeOrder: original } = await shopClient.query(activeOrderDocument);
            const { setOrderMarket: refused } = await shopClient.query(moveOrderDocument);
            expect(refused).toEqual({
                errorCode: 'ORDER_LINES_NOT_PURCHASABLE_ERROR',
                lines: [{ productVariantId: 'T_2', reason: 'UNAVAILABLE' }],
            });
            const { activeOrder } = await shopClient.query(activeOrderDocument);
            expect(activeOrder.market.code).toBe(original.market.code);
            expect(activeOrder.lines).toHaveLength(2);

            const { setOrderMarket: moved } = await shopClient.query(moveOrderDocument, {
                removeUnpurchasable: true,
            });
            expect(moved).toEqual({
                market: { code: 'mx' },
                lines: [{ productVariant: { sku: 'L2201308' } }],
            });
        });

        it('keep a draft Order with an excluded variant out of the Market', async () => {
            const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
            try {
                await adminClient.query(addVariantToDraftOrderDocument, {
                    orderId: createDraftOrder.id,
                    productVariantId: 'T_2',
                });
                const { setDraftOrderMarket } = await adminClient.query(
                    gql`
                        mutation MoveDraftOrderToMarket($orderId: ID!, $marketId: ID!) {
                            setDraftOrderMarket(orderId: $orderId, marketId: $marketId) {
                                ... on OrderLinesNotPurchasableError {
                                    errorCode
                                    lines {
                                        productVariantId
                                        reason
                                    }
                                }
                            }
                        }
                    `,
                    { orderId: createDraftOrder.id, marketId: mxMarketId },
                );
                expect(setDraftOrderMarket).toEqual({
                    errorCode: 'ORDER_LINES_NOT_PURCHASABLE_ERROR',
                    lines: [{ productVariantId: 'T_2', reason: 'NOT_IN_MARKET' }],
                });
            } finally {
                await adminClient.query(deleteDraftOrderDocument, { orderId: createDraftOrder.id });
            }
        });

        it('hide the excluded variant among the variants of a Collection', async () => {
            const { createCollection } = await adminClient.query(createCollectionDocument, {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Laptops', slug: 'laptops', description: '' },
                    ],
                    filters: [
                        {
                            code: 'variant-id-filter',
                            arguments: [
                                { name: 'variantIds', value: '["T_1", "T_2", "T_3", "T_4"]' },
                                { name: 'combineWithAnd', value: 'true' },
                            ],
                        },
                    ],
                },
            });
            await awaitRunningJobs(adminClient);
            shopClient.setMarketCode('mx');
            const { collection } = await shopClient.query(
                gql`
                    query CollectionVariantsInMarket($id: ID!) {
                        collection(id: $id) {
                            productVariants {
                                items {
                                    id
                                }
                                totalItems
                            }
                        }
                    }
                `,
                { id: createCollection.id },
            );
            expect(collection.productVariants).toEqual({
                items: [{ id: 'T_1' }, { id: 'T_3' }, { id: 'T_4' }],
                totalItems: 3,
            });
        });

        it('hide a Product whose only variants which the Market sells are disabled', async () => {
            await adminClient.query(assortmentDocument, {
                input: { marketId: mxMarketId, productVariantIds: ['T_3', 'T_4'] },
            });
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_1', enabled: false }],
            });
            try {
                shopClient.setMarketCode('mx');
                const result = await shopClient.query(shopProductDocument);
                expect(result.product).toBeNull();
                expect(result.products.totalItems).toBe(0);
            } finally {
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: 'T_1', enabled: true }],
                });
                await adminClient.query(removeExclusionsDocument, {
                    input: { marketId: mxMarketId, productVariantIds: ['T_3', 'T_4'] },
                });
            }
        });

        it('hide a Product whose variants are all excluded, with the Product itself', async () => {
            await adminClient.query(assortmentDocument, {
                input: { marketId: mxMarketId, productIds: ['T_1'] },
            });
            shopClient.setMarketCode('mx');
            const result = await shopClient.query(shopProductDocument);
            expect(result.product).toBeNull();
            expect(result.products.totalItems).toBe(0);
        });

        it('sell the variants again once they leave the assortment list', async () => {
            const { removeFromMarketAssortment } = await adminClient.query(removeExclusionsDocument, {
                input: { marketId: mxMarketId, productIds: ['T_1'], productVariantIds: ['T_2'] },
            });
            expect(removeFromMarketAssortment).toMatchObject({
                assortmentProductIds: [],
                assortmentVariantIds: [],
            });
            shopClient.setMarketCode('mx');
            const result = await shopClient.query(shopProductDocument);
            expect(result.product.variants).toHaveLength(4);
            expect(result.products.totalItems).toBe(1);
        });

        it("refuse a Product which is not in the Store's catalog", async () => {
            await expect(
                adminClient.query(assortmentDocument, {
                    input: { marketId: mxMarketId, productIds: ['T_999'] },
                }),
            ).rejects.toThrow('No Product with the id');
        });
    });

    describe('with other entities', () => {
        it("can't delete a Zone which is a Market's default zone", async () => {
            const { createZone } = await adminClient.query(createZoneDocument, {
                input: { name: 'Alps', memberIds: [countryIds.AT] },
            });
            await adminClient.query(updateMarketDocument, {
                input: { id: atMarketId, defaultShippingZoneId: createZone.id },
            });
            const { deleteZone } = await adminClient.query(deleteZoneDocument, { id: createZone.id });
            expect(deleteZone.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteZone.message).toContain('following Markets: at');
        });

        it('gives a Store created after a further Market a Market of its own', async () => {
            const later = await createStore(adminClient, {
                code: 'later-store',
                currencyCode: CurrencyCode.GBP,
            });
            const { markets } = await adminClient.query(marketsDocument, { storeId: later.storeId });
            expect(markets.items.map(m => [m.id, m.code, m.isDefault])).toEqual([
                [later.defaultMarketId, 'later-store', true],
            ]);
            shopClient.setSalesChannelToken(later.token);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe).toEqual({
                id: later.defaultMarketId,
                code: 'later-store',
                currencyCode: CurrencyCode.GBP,
            });
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it("can't change the currency of a Store's default Market once it has Orders", async () => {
            const store = await createStore(adminClient, {
                code: 'currency-store',
                currencyCode: CurrencyCode.GBP,
            });
            adminClient.setSalesChannelToken(store.token);
            try {
                const { createDraftOrder } = await adminClient.query(createDraftOrderDocument);
                expect(createDraftOrder.currencyCode).toBe(CurrencyCode.GBP);
            } finally {
                adminClient.setSalesChannelToken(null);
            }

            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: store.defaultMarketId, currencyCode: CurrencyCode.EUR },
                    }),
                'The currency of the Market "currency-store" can\'t change, because it has Orders',
            );
            const { market } = await adminClient.query(marketDocument, { id: store.defaultMarketId });
            expect(market?.currencyCode).toBe(CurrencyCode.GBP);
        });

        // A search plugin re-prices a Market on these events
        it('publishes the Markets which are created, updated and deleted', async () => {
            const store = await createStore(adminClient, {
                code: 'currency-events-store',
                currencyCode: CurrencyCode.GBP,
            });
            const events: MarketEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(MarketEvent)
                .subscribe(event => events.push(event));
            const summary = () =>
                events.map(e => [e.type, e.entity.currencyCode, (e.input as any)?.currencyCode ?? null]);
            try {
                await adminClient.query(updateMarketDocument, {
                    input: { id: store.defaultMarketId, currencyCode: CurrencyCode.EUR },
                });
                await vi.waitFor(() =>
                    expect(summary()).toEqual([['updated', CurrencyCode.EUR, CurrencyCode.EUR]]),
                );
                expect(events[0].entity.id.toString()).toBe(String(store.defaultMarketId).replace(/^T_/, ''));

                events.length = 0;
                const gbpMarket = await createMarket(adminClient, {
                    storeId: store.storeId,
                    code: 'currency-events-store-gbp',
                    currencyCode: CurrencyCode.GBP,
                });
                await vi.waitFor(() =>
                    expect(summary()).toEqual([['created', CurrencyCode.GBP, CurrencyCode.GBP]]),
                );

                events.length = 0;
                const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: gbpMarket.id });
                expect(deleteMarket.result).toBe(DeletionResult.DELETED);
                await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['deleted']));

                // A change of the Store which writes no Market publishes none
                events.length = 0;
                await adminClient.query(updateStoreDocument, {
                    input: { id: store.storeId, trackInventory: false },
                });
                await new Promise(resolve => setTimeout(resolve, 100));
                expect(events).toEqual([]);
            } finally {
                subscription.unsubscribe();
            }
        });

        it('refuses to delete a Store which has placed Orders, and deletes its draft Orders with it', async () => {
            const store = await createStore(adminClient, {
                code: 'orders-store',
                currencyCode: CurrencyCode.GBP,
            });
            adminClient.setSalesChannelToken(store.token);
            const { createDraftOrder: placed } = await adminClient.query(createDraftOrderDocument);
            const { createDraftOrder: draft } = await adminClient.query(createDraftOrderDocument);
            adminClient.setSalesChannelToken(null);
            const orders = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
            await orders.update(placed.id.replace(/^T_/, ''), { orderPlacedAt: new Date() });

            const { deleteStore: refused } = await adminClient.query(deleteStoreResultMessageDocument, {
                id: store.storeId,
            });
            expect(refused.result).toBe(DeletionResult.NOT_DELETED);
            expect(refused.message).toContain('its Store still has records in order');

            await orders.update(placed.id.replace(/^T_/, ''), { orderPlacedAt: null as any });
            const { deleteStore } = await adminClient.query(deleteStoreResultMessageDocument, {
                id: store.storeId,
            });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
            expect(await orders.countBy({ id: draft.id.replace(/^T_/, '') })).toBe(0);
        });

        it('updates stockLocationIds on a default Market', async () => {
            const store = await createStore(adminClient, {
                code: 'stock-loc-default-market',
                currencyCode: CurrencyCode.EUR,
            });
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const rawStoreId = store.storeId.replace(/^T_/, '');
            const loc = await connection.getRepository(StockLocation).save(
                new StockLocation({
                    name: 'EU Warehouse',
                    description: '',
                    ownerStoreId: rawStoreId,
                }),
            );
            const locId = `T_${String(loc.id)}`;

            const { updateMarket: assigned } = await adminClient.query(updateMarketDocument, {
                input: { id: store.defaultMarketId, stockLocationIds: [locId] },
            });
            expect(assigned.stockLocations.map(sl => sl.id)).toEqual([locId]);

            const { updateMarket: cleared } = await adminClient.query(updateMarketDocument, {
                input: { id: store.defaultMarketId, stockLocationIds: [] },
            });
            expect(cleared.stockLocations).toEqual([]);
        });

        it('rejects assigning a Zone owned by another Store on Market create and update', async () => {
            const storeA = await createStore(adminClient, {
                code: 'zone-guard-store-a',
                currencyCode: CurrencyCode.EUR,
            });
            const storeB = await createStore(adminClient, {
                code: 'zone-guard-store-b',
                currencyCode: CurrencyCode.EUR,
            });
            // Create a Store-owned Zone in Store A
            adminClient.setSalesChannelToken(storeA.token);
            let storeAZoneId: string;
            try {
                const { createZone } = await adminClient.query(createZoneDocument, {
                    input: { name: 'Store A Private Zone' },
                });
                storeAZoneId = createZone.id;
            } finally {
                adminClient.setSalesChannelToken(null);
            }

            // Creating a Market in Store B with Store A's Zone must fail
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: storeB.storeId,
                            code: 'b-bad-tax-zone',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                            defaultTaxZoneId: storeAZoneId,
                        },
                    }),
                'is owned by a Store, so only that Store can use it',
            );
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: storeB.storeId,
                            code: 'b-bad-ship-zone',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                            defaultShippingZoneId: storeAZoneId,
                        },
                    }),
                'is owned by a Store, so only that Store can use it',
            );

            // Updating a non-default Market in Store B with Store A's Zone must also fail
            const validMarket = await createMarket(adminClient, {
                storeId: storeB.storeId,
                code: 'b-valid',
                currencyCode: CurrencyCode.EUR,
            });
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: validMarket.id, defaultTaxZoneId: storeAZoneId },
                    }),
                'is owned by a Store, so only that Store can use it',
            );
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: validMarket.id, defaultShippingZoneId: storeAZoneId },
                    }),
                'is owned by a Store, so only that Store can use it',
            );
        });

        it('refuses deleting a Market which restricts a PaymentMethod or is in SalesChannel.allowedMarkets', async () => {
            const store = await createStore(adminClient, {
                code: 'currency-guard-store',
                currencyCode: CurrencyCode.GBP,
            });
            await createMarket(adminClient, {
                storeId: store.storeId,
                code: 'currency-guard-store-eur',
                currencyCode: CurrencyCode.EUR,
            });
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const rawStoreId = store.storeId.replace(/^T_/, '');
            const eurMarket = await connection.getRepository(Market).findOneOrFail({
                where: { storeId: rawStoreId, currencyCode: CurrencyCode.EUR },
            });

            // 1. Restrict a PaymentMethod to the EUR Market
            const pm = await connection.getRepository(PaymentMethod).save(
                new PaymentMethod({
                    code: 'eur-only-pm',
                    enabled: true,
                    handler: { code: 'dummy-payment-handler', args: [] },
                    ownerStoreId: rawStoreId,
                    markets: [eurMarket],
                }),
            );
            const { deleteMarket: pmBlocked } = await adminClient.query(deleteMarketDocument, {
                id: String(eurMarket.id),
            });
            expect(pmBlocked.result).toBe(DeletionResult.NOT_DELETED);
            expect(pmBlocked.message).toContain('payment methods are restricted to it: eur-only-pm');
            // PaymentMethod restriction must still hold the EUR Market (not widened to all Markets)
            const pmAfter = await connection.getRepository(PaymentMethod).findOneOrFail({
                where: { id: pm.id },
                relations: { markets: true },
            });
            expect(pmAfter.markets.map(m => String(m.id))).toEqual([String(eurMarket.id)]);

            // Clear PaymentMethod restriction, then add EUR Market to SalesChannel.allowedMarkets (not defaultMarket)
            await connection.getRepository(PaymentMethod).remove(pm);
            const gbpDefaultMarket = await connection.getRepository(Market).findOneOrFail({
                where: { id: store.defaultMarketId.replace(/^T_/, '') },
            });
            const sc = await connection.getRepository(SalesChannel).save(
                new SalesChannel({
                    storeId: rawStoreId,
                    code: 'eur-allowed-sc',
                    token: 'eur-allowed-sc-token',
                    defaultMarketId: gbpDefaultMarket.id,
                    allowedMarkets: [gbpDefaultMarket, eurMarket],
                }),
            );
            const { deleteMarket: scBlocked } = await adminClient.query(deleteMarketDocument, {
                id: String(eurMarket.id),
            });
            expect(scBlocked.result).toBe(DeletionResult.NOT_DELETED);
            expect(scBlocked.message).toContain('of the following SalesChannels');
            expect(scBlocked.message).toContain('eur-allowed-sc');
            // SalesChannel allowedMarkets must still include the EUR Market
            const scAfter = await connection.getRepository(SalesChannel).findOneOrFail({
                where: { id: sc.id },
                relations: { allowedMarkets: true },
            });
            expect(scAfter.allowedMarkets.map(m => String(m.id)).sort()).toEqual(
                [String(gbpDefaultMarket.id), String(eurMarket.id)].sort(),
            );
        });

        it('deletes the further Markets of a Store with the Store', async () => {
            const { deleteStore } = await adminClient.query(deleteStoreResultMessageDocument, {
                id: euStore.storeId,
            });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
            const { market } = await adminClient.query(marketDocument, { id: atMarketId });
            expect(market).toBeNull();
        });
    });
});

describe('marketCurrencyCodes', () => {
    const { server, adminClient } = createMarketTestEnvironment();

    beforeAll(async () => {
        await server.init(marketTestData);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('requires an authenticated administrator', async () => {
        await expectRejects(
            () => marketCurrencyCodes(adminClient),
            'You are not currently authorized to perform this action',
        );
    });

    // Here, because the other describe has a second Store from the start
    it('lists the Markets of the only Store with and without allStores', async () => {
        await adminClient.asSuperAdmin();
        const { markets } = await adminClient.query(marketsDocument, { allStores: true });
        expect(markets.totalItems).toBe(1);
        expect(markets).toEqual((await adminClient.query(marketsDocument, {})).markets);
    });

    it('includes non-default Markets in a single Store and ignores retained and migrated base prices', async () => {
        await adminClient.asSuperAdmin();
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const store = await getInitialStore(adminClient);
        const storeId = store.id.replace(/^T_/, '');
        const ch = await createMarket(adminClient, { code: 'ch', currencyCode: CurrencyCode.CHF });
        // The extra list is how the v3 migration preserves a price in a currency with no Market.
        await writeBaseLists(
            connection.manager,
            [storeId],
            [{ storeId, storeCode: store.code, currencyCode: CurrencyCode.JPY, pricesIncludeTax: false }],
        );
        const chf = await findBaseList(connection, storeId, CurrencyCode.CHF);
        const jpy = await findBaseList(connection, storeId, CurrencyCode.JPY);
        await insertPriceListEntries(connection, [
            { priceListId: chf.id, variantId: 1, price: 2500 },
            { priceListId: jpy.id, variantId: 1, price: 3600 },
        ]);
        expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.CHF, CurrencyCode.USD]);

        const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: ch.id });
        expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.USD]);
        const entries = await connection.getRepository(PriceListEntry).find({
            where: [{ priceListId: chf.id }, { priceListId: jpy.id }],
            relations: { priceList: true },
            order: { price: 'ASC' },
        });
        expect(entries.map(e => [e.priceList.currencyCode, e.priceList.isBase, e.price])).toEqual([
            [CurrencyCode.CHF, true, 2500],
            [CurrencyCode.JPY, true, 3600],
        ]);
    });

    it('reads distinct currencies across Stores in one Market query, beyond the first 100 Markets', async () => {
        await adminClient.asSuperAdmin();
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const { storeId } = await createStore(adminClient, {
            code: 'large-store',
            currencyCode: CurrencyCode.EUR,
        });
        const rawStoreId = storeId.replace(/^T_/, '');
        await connection.getRepository(Market).insert(
            Array.from({ length: 100 }, (_, i) => ({
                storeId: rawStoreId,
                code: `eur-${i}`,
                currencyCode: CurrencyCode.EUR,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: false,
            })),
        );
        const usd = await createMarket(adminClient, { storeId, code: 'us', currencyCode: CurrencyCode.USD });
        await createMarket(adminClient, { storeId, code: 'gb', currencyCode: CurrencyCode.GBP });
        const allCurrencies = [CurrencyCode.EUR, CurrencyCode.GBP, CurrencyCode.USD];
        const logQuery = vi.spyOn(connection.logger, 'logQuery');
        try {
            expect(await marketCurrencyCodes(adminClient)).toEqual(allCurrencies);
            const marketQueries = logQuery.mock.calls.filter(([sql]) => /FROM ["`]?market["`]?\s/i.test(sql));
            expect(marketQueries).toHaveLength(1);
            expect(marketQueries[0][0]).toMatch(/SELECT DISTINCT .*currencyCode/i);
        } finally {
            logQuery.mockRestore();
        }

        const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: usd.id });
        expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        expect(await marketCurrencyCodes(adminClient)).toEqual(allCurrencies);
        adminClient.setStoreHeader(storeId);
        expect(await marketCurrencyCodes(adminClient)).toEqual([CurrencyCode.EUR, CurrencyCode.GBP]);
    });
});
