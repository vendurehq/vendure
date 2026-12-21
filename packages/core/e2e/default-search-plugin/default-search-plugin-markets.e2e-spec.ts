import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    ListingStatus,
    PriceListEntryType,
} from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    Market,
    mergeConfig,
    RequestContextService,
    SearchItem,
    SearchPrice,
    StockLevel,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EntityTarget, ObjectLiteral } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reindexDocument } from '../graphql/admin-definitions';
import { graphql } from '../graphql/graphql-admin';
import { updateProductDocument } from '../graphql/shared-definitions';
import { searchProductsShopDocument } from '../graphql/shop-definitions';
import { awaitRunningJobs } from '../utils/await-running-jobs';
import {
    createListingDocument,
    createPriceListDocument,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
    upsertEntriesDocument,
} from '../utils/marketplace-fixture';

// Internal, so not in the public exports. Required by Node, as @vendure/core is, so that they are
// the same classes which the server registered.
const requireCore = createRequire(import.meta.url);
const { PriceListValidityService } = requireCore(
    '@vendure/core/dist/service/helpers/price-list/price-list-validity.service',
);
const { DbSearchIndexScopeData } = requireCore(
    '@vendure/core/dist/plugin/default-search-plugin/indexer/search-index-scope-data',
);

const deletePriceListDocument = graphql(`
    mutation MarketsSearchDeletePriceList($id: ID!) {
        deletePriceList(id: $id) {
            result
        }
    }
`);

const addExclusionsDocument = graphql(`
    mutation MarketsSearchAddExclusions($input: MarketAssortmentInput!) {
        addToMarketAssortment(input: $input) {
            id
        }
    }
`);

const removeExclusionsDocument = graphql(`
    mutation MarketsSearchRemoveExclusions($input: MarketAssortmentInput!) {
        removeFromMarketAssortment(input: $input) {
            id
        }
    }
`);

const createMarketDocument = graphql(`
    mutation MarketsSearchCreateMarket($input: CreateMarketInput!) {
        createMarket(input: $input) {
            id
        }
    }
`);

const deleteMarketDocument = graphql(`
    mutation MarketsSearchDeleteMarket($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`);

/**
 * Which rows of the search index each change rewrites: text rows once per variant and language,
 * price rows only in the Markets the change touches.
 */
describe('Default search plugin: updates per Store and Market', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
        }),
    );
    let m: MarketplaceFixture;
    let kettleVariantId: number;
    let kettleProductId: number;
    const numericId = (id: string) => Number(id.replace('T_', ''));

    function repository<T extends ObjectLiteral>(entity: EntityTarget<T>) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function settled() {
        await awaitRunningJobs(adminClient, 30_000);
    }

    /** The kettle's price rows, keyed by Store id */
    async function kettlePrices() {
        const rows = await repository(SearchPrice).find({ where: { productVariantId: kettleVariantId } });
        return new Map(rows.map(row => [String(row.storeId), row]));
    }

    /** The time each price row of the kettle was written, keyed by Store id */
    async function priceStamps() {
        return new Map([...(await kettlePrices())].map(([storeId, row]) => [storeId, +row.indexedAt]));
    }

    /** The Store ids whose price row of the kettle was rewritten since the stamps were taken */
    async function rewrittenSince(before: Map<string, number>) {
        const after = await priceStamps();
        return [...after].filter(([storeId, stamp]) => before.get(storeId) !== stamp).map(([id]) => id);
    }

    // A global context writes the rows of other Stores and of Sellers, and global price lists
    function inGlobalContext() {
        adminClient.setSalesChannelToken(null);
    }

    function inDefaultStore() {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
        kettleVariantId = numericId(m.kettle.variantId);
        kettleProductId = numericId(m.kettle.productId);
        // The Sellers' offers are in stock, so the default OfferSelectionStrategy picks the cheapest
        for (const seller of [m.acme, m.bolt]) {
            await repository(StockLevel).save(
                new StockLevel({
                    productVariantId: kettleVariantId,
                    stockLocationId: numericId(seller.stockLocationId),
                    stockOnHand: 10,
                    stockAllocated: 0,
                }),
            );
        }
        await settled();
        inDefaultStore();
        await adminClient.query(reindexDocument);
        await settled();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await settled();
        await server.destroy();
    });

    it('the kettle has a price row in the default Store and in MegaMart', async () => {
        expect([...(await kettlePrices()).keys()].sort()).toEqual(
            ['1', String(numericId(m.megaMart.id))].sort(),
        );
        // The buy box is Acme's, the cheapest offer with stock
        expect((await kettlePrices()).get(String(numericId(m.megaMart.id)))?.sellerId).toBe(
            numericId(m.acme.id),
        );
    });

    it('a title change of a global Product rewrites its text rows, and no price row', async () => {
        const prices = await priceStamps();
        const [itemBefore] = await repository(SearchItem).find({
            where: { productVariantId: kettleVariantId },
        });
        inDefaultStore();
        await adminClient.query(updateProductDocument, {
            input: {
                id: m.kettle.productId,
                translations: [{ languageCode: LanguageCode.en, name: 'Kettle Pro' }],
            },
        });
        await settled();
        const items = await repository(SearchItem).find({ where: { productVariantId: kettleVariantId } });
        expect(items.map(item => [item.languageCode, item.productName])).toEqual([
            [LanguageCode.en, 'Kettle Pro'],
        ]);
        expect(+items[0].indexedAt).toBeGreaterThan(+itemBefore.indexedAt);
        expect(await rewrittenSince(prices)).toEqual([]);
    });

    it('a text change in one language leaves the row of the other language as it was', async () => {
        inDefaultStore();
        await adminClient.query(updateProductDocument, {
            input: {
                id: m.kettle.productId,
                translations: [
                    {
                        languageCode: LanguageCode.de,
                        name: 'Wasserkocher',
                        slug: 'wasserkocher',
                        description: '',
                    },
                ],
            },
        });
        await settled();
        await adminClient.query(updateProductDocument, {
            input: {
                id: m.kettle.productId,
                translations: [{ languageCode: LanguageCode.de, name: 'Wasserkocher Pro' }],
            },
        });
        await settled();
        const items = await repository(SearchItem).find({
            where: { productVariantId: kettleVariantId },
            order: { languageCode: 'ASC' },
        });
        expect(items.map(item => [item.languageCode, item.productName])).toEqual([
            [LanguageCode.de, 'Wasserkocher Pro'],
            [LanguageCode.en, 'Kettle Pro'],
        ]);
    });

    it('a Store list re-prices only the Markets of that Store, and its deletion re-prices them again', async () => {
        const before = await priceStamps();
        adminClient.setSalesChannelToken(m.megaMart.token);
        const { createPriceList } = await adminClient.query(createPriceListDocument, {
            input: {
                name: 'MegaMart sale',
                code: 'megamart-sale',
                currencyCode: CurrencyCode.EUR,
                priority: 5,
            },
        });
        await adminClient.query(upsertEntriesDocument, {
            priceListId: createPriceList.id,
            entries: [
                { productVariantId: m.kettle.variantId, type: PriceListEntryType.FIXED_PRICE, price: 2000 },
            ],
        });
        await settled();
        const megaMartId = String(numericId(m.megaMart.id));
        expect(await rewrittenSince(before)).toEqual([megaMartId]);
        // The shop's offer is now the lowest
        expect((await kettlePrices()).get(megaMartId)?.minPriceWithTax).toBe(2000);

        const afterSale = await priceStamps();
        await adminClient.query(deletePriceListDocument, { id: createPriceList.id });
        await settled();
        expect(await rewrittenSince(afterSale)).toEqual([megaMartId]);
        // Acme's
        expect((await kettlePrices()).get(megaMartId)?.minPriceWithTax).toBe(2700);
    });

    it('a global list re-prices the Markets of its currency once its validity starts, and only those', async () => {
        const before = await priceStamps();
        inGlobalContext();
        // The default Store's Market is in USD, MegaMart's in EUR
        // A whole second, as MySQL stores DATETIME to the second and rounds the fraction up or down
        const validFrom = new Date(Math.ceil((Date.now() + 1500) / 1000) * 1000);
        const { createPriceList } = await adminClient.query(createPriceListDocument, {
            input: {
                name: 'Global EUR sale',
                code: 'global-eur-sale',
                currencyCode: CurrencyCode.EUR,
                priority: 10,
                pricesIncludeTax: true,
                validFrom: validFrom.toISOString(),
            },
        });
        await adminClient.query(upsertEntriesDocument, {
            priceListId: createPriceList.id,
            entries: [
                { productVariantId: m.kettle.variantId, type: PriceListEntryType.FIXED_PRICE, price: 2500 },
            ],
        });
        await settled();
        // Not valid yet, so its entries change no catalog price
        expect(await rewrittenSince(before)).toEqual([]);

        await new Promise(resolve => setTimeout(resolve, Math.max(0, +validFrom - Date.now() + 50)));
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        await server.app.get(PriceListValidityService).publishChanges(ctx, new Date());
        await settled();
        expect(await rewrittenSince(before)).toEqual([String(numericId(m.megaMart.id))]);
        await adminClient.query(deletePriceListDocument, { id: createPriceList.id });
        await settled();
    });

    it("putting a variant on a Market's assortment list disables its row in that Market, and taking it off enables the row again", async () => {
        const megaMartId = String(numericId(m.megaMart.id));
        const marketId = (await kettlePrices()).get(megaMartId)?.marketId as number;
        adminClient.setSalesChannelToken(m.megaMart.token);
        const input = { marketId: String(marketId), productVariantIds: [m.kettle.variantId] };
        await adminClient.query(addExclusionsDocument, { input });
        await settled();
        expect((await kettlePrices()).get(megaMartId)?.enabled).toBe(false);
        // The default Store's row is untouched
        expect((await kettlePrices()).get('1')?.enabled).toBe(true);
        await adminClient.query(removeExclusionsDocument, { input });
        await settled();
        expect((await kettlePrices()).get(megaMartId)?.enabled).toBe(true);
    });

    it('pausing and resuming a Seller Listing changes the buy box', async () => {
        const megaMartId = String(numericId(m.megaMart.id));
        adminClient.setSalesChannelToken(m.megaMart.token);
        await adminClient.query(setListingStatusDocument, {
            id: m.acme.kettleListingId,
            status: ListingStatus.PAUSED,
        });
        await settled();
        expect((await kettlePrices()).get(megaMartId)?.sellerId).toBe(numericId(m.bolt.id));
        await adminClient.query(setListingStatusDocument, {
            id: m.acme.kettleListingId,
            status: ListingStatus.LISTED,
        });
        await settled();
        expect((await kettlePrices()).get(megaMartId)?.sellerId).toBe(numericId(m.acme.id));
    });

    it("a Seller's Listing alone indexes the variant in a Store the shop does not list it in", async () => {
        // The Outlet does not sell the kettle itself
        const outletId = String(numericId(m.outlet.id));
        expect((await kettlePrices()).has(outletId)).toBe(false);
        inGlobalContext();
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: m.acme.id },
        });
        await adminClient.query(setListingStatusDocument, {
            id: createListing.id,
            status: ListingStatus.LISTED,
        });
        await settled();
        const row = (await kettlePrices()).get(outletId);
        expect([row?.enabled, row?.sellerId]).toEqual([true, numericId(m.acme.id)]);
        shopClient.setSalesChannelToken(m.outlet.token);
        const { search } = await shopClient.query(searchProductsShopDocument, {
            input: { term: 'kettle', groupByProduct: false },
        });
        expect(search.items.map(item => item.productVariantId)).toEqual([m.kettle.variantId]);

        // A full reindex of the Outlet keeps it
        adminClient.setSalesChannelToken(m.outlet.token);
        await adminClient.query(reindexDocument);
        await settled();
        expect((await kettlePrices()).get(outletId)?.enabled).toBe(true);

        inGlobalContext();
        await adminClient.query(setListingStatusDocument, {
            id: createListing.id,
            status: ListingStatus.PAUSED,
        });
        await settled();
        expect((await kettlePrices()).has(outletId)).toBe(false);
    });

    it('a Market without a tax zone gets no rows, and the other Markets of its Store are still indexed', async () => {
        const megaMartId = String(numericId(m.megaMart.id));
        inGlobalContext();
        const { createMarket } = await adminClient.query(createMarketDocument, {
            input: {
                storeId: m.megaMart.id,
                code: 'megamart-untaxed',
                currencyCode: CurrencyCode.USD,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: true,
            },
        });
        await settled();
        const before = await priceStamps();
        adminClient.setSalesChannelToken(m.megaMart.token);
        await adminClient.query(reindexDocument);
        await settled();
        expect(await rewrittenSince(before)).toEqual([megaMartId]);
        const marketId = numericId(createMarket.id);
        expect(await repository(SearchPrice).count({ where: { marketId } })).toBe(0);
        const { JobRecord } = requireCore(
            '@vendure/core/dist/plugin/default-job-queue-plugin/job-record.entity',
        );
        expect(
            await repository(JobRecord).count({
                where: { queueName: 'update-search-index', state: 'FAILED' },
            }),
        ).toBe(0);
        inGlobalContext();
        await adminClient.query(deleteMarketDocument, { id: createMarket.id });
        await settled();
    });

    it("a new Market gets a row for each of the Store's variants, and a deleted Market loses them", async () => {
        inGlobalContext();
        // A Market without a tax zone cannot be priced
        const megaMartMarket = await repository(Market).findOneByOrFail({
            storeId: numericId(m.megaMart.id),
        });
        const { createMarket } = await adminClient.query(createMarketDocument, {
            input: {
                storeId: m.megaMart.id,
                code: 'megamart-gb',
                defaultTaxZoneId: String(megaMartMarket.defaultTaxZoneId),
                currencyCode: CurrencyCode.GBP,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: true,
            },
        });
        await settled();
        const marketId = numericId(createMarket.id);
        const rows = await repository(SearchPrice).find({ where: { marketId } });
        expect(rows.map(row => row.productVariantId)).toContain(kettleVariantId);
        expect(rows.every(row => String(row.storeId) === String(numericId(m.megaMart.id)))).toBe(true);
        await adminClient.query(deleteMarketDocument, { id: createMarket.id });
        await settled();
        expect(await repository(SearchPrice).count({ where: { marketId } })).toBe(0);
    });

    describe('the database reads of the scope mapper', () => {
        async function data() {
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            return new DbSearchIndexScopeData(server.app.get(TransactionalConnection), ctx);
        }

        it('reads the Markets of a Store, or of a currency, with their stock locations and tax settings', async () => {
            const scopeData = await data();
            const megaMart = await scopeData.getMarkets({ storeIds: [numericId(m.megaMart.id)] });
            expect(megaMart).toEqual([
                expect.objectContaining({
                    storeId: numericId(m.megaMart.id),
                    currencyCode: CurrencyCode.EUR,
                    stockLocationIds: [],
                }),
            ]);
            expect(megaMart[0]).toHaveProperty('defaultTaxZoneId');
            expect(megaMart[0]).toHaveProperty('taxCountryCode');
            const eur = await scopeData.getMarkets({ currencyCode: CurrencyCode.EUR });
            expect(eur.map((market: any) => market.storeId).sort()).toEqual(
                [numericId(m.megaMart.id), numericId(m.outlet.id)].sort(),
            );
            expect(await scopeData.getMarkets({ storeIds: [] })).toEqual([]);
        });

        it('reads the Stores and stock locations of a Seller', async () => {
            const scopeData = await data();
            // Acme's paused Listing in the Outlet counts: a Store a Seller has any Listing in
            expect(await scopeData.getSellerStoreIds([numericId(m.acme.id)])).toEqual([
                numericId(m.megaMart.id),
                numericId(m.outlet.id),
            ]);
            expect(await scopeData.getSellerStockLocationIds([numericId(m.acme.id)])).toEqual([
                numericId(m.acme.stockLocationId),
            ]);
            expect(await scopeData.getStockLocations([numericId(m.acme.stockLocationId)])).toEqual([
                {
                    id: numericId(m.acme.stockLocationId),
                    ownerStoreId: null,
                    ownerSellerId: numericId(m.acme.id),
                    assignedStoreIds: [],
                },
            ]);
        });

        it('reads the variants of a list, and the Products and owners of variants', async () => {
            const scopeData = await data();
            expect(await scopeData.getPriceListVariantIds(numericId(m.acme.baseListId))).toEqual([
                kettleVariantId,
            ]);
            expect(await scopeData.getProductIdsOfVariants([kettleVariantId])).toEqual(
                new Map([[String(kettleVariantId), kettleProductId]]),
            );
            expect(await scopeData.getProductOwnerStoreIds([kettleProductId])).toEqual(
                new Map([[String(kettleProductId), null]]),
            );
        });

        it('reads the country codes of Regions', async () => {
            const scopeData = await data();
            // The initial data has the countries of the test config, the first of them with id 1
            const codes: string[] = await scopeData.getRegionCodes([1]);
            expect(codes).toHaveLength(1);
            expect(codes[0]).toMatch(/^[A-Z]{2}$/);
        });
    });
});
