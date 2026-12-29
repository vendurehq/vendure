import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    LanguageCode,
    OwnerKind,
    Permission,
    PriceListEntryType,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { TransactionalConnection } from '@vendure/core';
import { createMarket, createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql, VariablesOf } from './graphql/graphql-admin';
import { updateVariantDocument } from './graphql/shared-definitions';
import { createAdminWithRole } from './utils/admin-with-role';
import { awaitRunningJobs } from './utils/await-running-jobs';
import {
    createListingDocument,
    createPriceListDocument,
    createSellerDocument,
} from './utils/marketplace-fixture';
import { upsertPriceListEntries } from './utils/price-list-entries';
import { sellerScope, storeScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';

const summariesDocument = graphql(`
    query BasePriceSummaries($id: ID!) {
        productVariant(id: $id) {
            id
            basePriceSummaries {
                currencyCode
                price
                pricesIncludeTax
                priceListId
                priceList {
                    id
                    code
                    currencyCode
                    isBase
                }
                storeId
                store {
                    id
                    code
                }
                otherEntryCount
            }
            priceListEntries {
                totalItems
                items {
                    priceList {
                        currencyCode
                    }
                }
            }
        }
    }
`);

const summaryListDocument = graphql(`
    query BasePriceSummaryList($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                basePriceSummaries {
                    currencyCode
                    price
                    priceList {
                        id
                        code
                    }
                    store {
                        id
                        code
                    }
                    otherEntryCount
                }
            }
        }
    }
`);

const listingSummariesDocument = graphql(`
    query BasePriceSummariesOfListings {
        listings {
            items {
                productVariant {
                    id
                    basePriceSummaries {
                        price
                        priceList {
                            code
                        }
                        storeId
                        otherEntryCount
                    }
                }
            }
        }
    }
`);

const variantListDocument = graphql(`
    query BasePriceVariantList($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                productId
            }
        }
    }
`);

const createProductDocument = graphql(`
    mutation SummariesCreateProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`);

const createProductVariantsDocument = graphql(`
    mutation SummariesCreateVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

const addToMarketAssortmentDocument = graphql(`
    mutation SummariesAddToMarketAssortment($input: MarketAssortmentInput!) {
        addToMarketAssortment(input: $input) {
            id
        }
    }
`);

const removeFromMarketAssortmentDocument = graphql(`
    mutation SummariesRemoveFromMarketAssortment($input: MarketAssortmentInput!) {
        removeFromMarketAssortment(input: $input) {
            id
        }
    }
`);

const deleteMarketDocument = graphql(`
    mutation SummariesDeleteMarket($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`);

type OwnerInput = VariablesOf<typeof createProductDocument>['input']['owner'];
type Prices = Array<{ currencyCode: CurrencyCode; price: number }>;

const { EUR, GBP, USD } = CurrencyCode;
const defaultStore = 'default-store';

// The tests run in order: the later ones build on the Stores and prices of the earlier ones
describe('ProductVariant.basePriceSummaries', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    let defaultStoreId: string;

    beforeAll(async () => {
        await server.init({
            initialData: { ...initialData, collections: [] },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        defaultStoreId = adminClient.getStoreHeader() ?? 'T_1';
        inGlobalContext();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    afterEach(async () => {
        await adminClient.asSuperAdmin();
        inGlobalContext();
    });

    function inGlobalContext() {
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(null);
        adminClient.setStoreHeader(undefined);
    }

    async function createVariant(name: string, owner?: OwnerInput) {
        const translation = { languageCode: LanguageCode.en, name };
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: { owner, translations: [{ ...translation, slug: name, description: '' }] },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [{ productId: createProduct.id, sku: name, translations: [translation] }],
        });
        return { productId: createProduct.id, variantId: createProductVariants[0]?.id as string };
    }

    /** Sets the base prices of the Store, or without one the global default prices. */
    async function setPrices(variantId: string, prices: Prices, storeId?: string) {
        adminClient.setStoreHeader(storeId);
        await adminClient.query(updateVariantDocument, { input: [{ id: variantId, prices }] });
        adminClient.setStoreHeader(undefined);
    }

    async function getVariant(id: string) {
        const { productVariant } = await adminClient.query(summariesDocument, { id });
        if (!productVariant) {
            throw new Error(`The variant ${id} was not found`);
        }
        return productVariant;
    }

    /** The summaries as `[currency, price, list, Store, other entries]`. */
    async function getSummaries(id: string) {
        const { basePriceSummaries, priceListEntries } = await getVariant(id);
        for (const summary of basePriceSummaries) {
            expect(summary.priceList.id).toBe(summary.priceListId);
            expect(summary.priceList.currencyCode).toBe(summary.currencyCode);
            expect(summary.store?.id ?? null).toBe(summary.storeId);
            // The count is that of the entries which the same user reads in `priceListEntries`
            const inCurrency = priceListEntries.items.filter(
                entry => entry.priceList?.currencyCode === summary.currencyCode,
            );
            expect(summary.otherEntryCount).toBe(inCurrency.length - (summary.price == null ? 0 : 1));
        }
        return basePriceSummaries.map(s => [
            s.currencyCode,
            s.price,
            s.priceList.code,
            s.store?.code ?? null,
            s.otherEntryCount,
        ]);
    }

    describe('with one Store', () => {
        let mug: Awaited<ReturnType<typeof createVariant>>;

        it('has the missing price of the Store', async () => {
            mug = await createVariant('mug', { kind: OwnerKind.GLOBAL });
            await listProductsInStores(adminClient, [mug.productId], [defaultStoreId]);
            const [missing, ...others] = (await getVariant(mug.variantId)).basePriceSummaries;
            expect(others).toEqual([]);
            expect(missing).toMatchObject({
                currencyCode: USD,
                price: null,
                pricesIncludeTax: false,
                priceList: { code: 'base-usd', isBase: true },
                storeId: defaultStoreId,
                otherEntryCount: 0,
            });
        });

        it('has the global default price, which the Store inherits', async () => {
            await setPrices(mug.variantId, [{ currencyCode: USD, price: 1000 }]);
            const [inherited, ...others] = (await getVariant(mug.variantId)).basePriceSummaries;
            expect(others).toEqual([]);
            expect(inherited).toMatchObject({
                currencyCode: USD,
                price: 1000,
                pricesIncludeTax: false,
                priceList: { code: 'default-usd', isBase: false },
                storeId: null,
                store: null,
                otherEntryCount: 0,
            });
        });

        it('has the own price of the Store next to the global default price', async () => {
            await setPrices(mug.variantId, [{ currencyCode: USD, price: 1200 }], defaultStoreId);
            const summaries = await getSummaries(mug.variantId);
            expect(summaries.map(([currencyCode, price, list]) => [currencyCode, price, list])).toEqual([
                [USD, 1000, 'default-usd'],
                [USD, 1200, 'base-usd'],
            ]);
            expect(summaries.map(summary => summary[4])).toEqual([1, 1]);
        });

        it('has only the price which the Store sells at in a Store context', async () => {
            adminClient.setStoreHeader(defaultStoreId);
            const { basePriceSummaries } = await getVariant(mug.variantId);
            expect(basePriceSummaries).toHaveLength(1);
            expect(basePriceSummaries[0]).toMatchObject({
                price: 1200,
                storeId: defaultStoreId,
                otherEntryCount: 1,
            });
        });
    });

    describe('with several Stores', () => {
        let euStoreId: string;
        let ukStoreId: string;
        let gbMarketId: string;
        let lamp: Awaited<ReturnType<typeof createVariant>>;

        beforeAll(async () => {
            euStoreId = (
                await createStore(adminClient, { code: 'eu', currencyCode: EUR, pricesIncludeTax: true })
            ).storeId;
            gbMarketId = (
                await createMarket(adminClient, { storeId: euStoreId, code: 'eu-gb', currencyCode: GBP })
            ).id;
            ukStoreId = (await createStore(adminClient, { code: 'uk', currencyCode: GBP })).storeId;
            lamp = await createVariant('lamp', { kind: OwnerKind.GLOBAL });
        }, TEST_SETUP_TIMEOUT_MS);

        it('has the missing price of each currency of each Store which sells the variant', async () => {
            // The default Store sells every global Product, the others only those which they list
            expect(await getSummaries(lamp.variantId)).toEqual([[USD, null, 'base-usd', defaultStore, 0]]);
            await listProductsInStores(adminClient, [lamp.productId], [euStoreId, ukStoreId]);
            expect(await getSummaries(lamp.variantId)).toEqual([
                [EUR, null, 'base-eur', 'eu', 0],
                [GBP, null, 'base-gbp', 'eu', 0],
                [GBP, null, 'base-gbp', 'uk', 0],
                [USD, null, 'base-usd', defaultStore, 0],
            ]);
        });

        it('has the missing price of a Store which has paused the variant', async () => {
            const { variantId, productId } = await createVariant('paused', { kind: OwnerKind.GLOBAL });
            await listProductsInStores(adminClient, [productId], [defaultStoreId], StoreListingStatus.PAUSED);
            expect(await getSummaries(variantId)).toEqual([[USD, null, 'base-usd', defaultStore, 0]]);
        });

        it('orders the prices by currency, then the global default before the Stores', async () => {
            await setPrices(lamp.variantId, [{ currencyCode: GBP, price: 900 }], ukStoreId);
            await setPrices(lamp.variantId, [{ currencyCode: EUR, price: 1100 }], euStoreId);
            // Both Stores which sell in GBP: one has its own price, the other lacks one
            expect(await getSummaries(lamp.variantId)).toEqual([
                [EUR, 1100, 'base-eur', 'eu', 0],
                [GBP, null, 'base-gbp', 'eu', 1],
                [GBP, 900, 'base-gbp', 'uk', 0],
                [USD, null, 'base-usd', defaultStore, 0],
            ]);
            await setPrices(lamp.variantId, [
                { currencyCode: USD, price: 1300 },
                { currencyCode: GBP, price: 1000 },
                { currencyCode: EUR, price: 1200 },
            ]);
            expect(await getSummaries(lamp.variantId)).toEqual([
                [EUR, 1200, 'default-eur', null, 1],
                [EUR, 1100, 'base-eur', 'eu', 1],
                // The Store "eu" inherits this price, so it no longer lacks one
                [GBP, 1000, 'default-gbp', null, 1],
                [GBP, 900, 'base-gbp', 'uk', 1],
                [USD, 1300, 'default-usd', null, 0],
            ]);
            const { basePriceSummaries } = await getVariant(lamp.variantId);
            expect(basePriceSummaries.map(s => s.pricesIncludeTax)).toEqual([
                true,
                true,
                false,
                false,
                false,
            ]);
        });

        it('has the prices which the Store sells at in a Store context', async () => {
            adminClient.setStoreHeader(euStoreId);
            // No USD, in which the Store does not sell
            expect(await getSummaries(lamp.variantId)).toEqual([
                [EUR, 1100, 'base-eur', 'eu', 1],
                [GBP, 1000, 'default-gbp', null, 0],
            ]);
        });

        it('counts tiers and the entries of other lists', async () => {
            const { createPriceList: sale } = await adminClient.query(createPriceListDocument, {
                input: {
                    owner: { kind: OwnerKind.STORE, storeId: euStoreId },
                    name: 'Sale',
                    code: 'sale',
                    currencyCode: EUR,
                    pricesIncludeTax: true,
                    enabled: false,
                },
            });
            const fixed = { productVariantId: lamp.variantId, type: PriceListEntryType.FIXED_PRICE };
            await upsertPriceListEntries(adminClient, sale.id, [
                { ...fixed, price: 1000 },
                { ...fixed, price: 950, minQuantity: 10 },
            ]);
            const inEuro = async () =>
                (await getSummaries(lamp.variantId)).filter(([currencyCode]) => currencyCode === EUR);
            expect(await inEuro()).toEqual([
                [EUR, 1200, 'default-eur', null, 3],
                [EUR, 1100, 'base-eur', 'eu', 3],
            ]);
            adminClient.setStoreHeader(euStoreId);
            expect(await inEuro()).toEqual([[EUR, 1100, 'base-eur', 'eu', 3]]);
        });

        it('shows a Store administrator nothing of another Store', async () => {
            const credentials = { emailAddress: 'uk-catalog@test.com', password: 'test-password' };
            await createAdminWithRole(
                adminClient,
                credentials,
                [Permission.ReadCatalog, Permission.ReadPriceList],
                [storeScope(ukStoreId)],
            );
            await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
            expect(await getSummaries(lamp.variantId)).toEqual([[GBP, 900, 'base-gbp', 'uk', 1]]);
        });

        it('misses no price in a currency whose Markets all exclude the variant', async () => {
            const kettle = await createVariant('kettle', { kind: OwnerKind.GLOBAL });
            await listProductsInStores(adminClient, [kettle.productId], [euStoreId]);
            const inDollars = [USD, null, 'base-usd', defaultStore, 0];
            const inEuro = [EUR, null, 'base-eur', 'eu', 0];
            const inPounds = [GBP, null, 'base-gbp', 'eu', 0];
            for (const item of [
                { productIds: [kettle.productId] },
                { productVariantIds: [kettle.variantId] },
            ]) {
                const input = { marketId: gbMarketId, ...item };
                expect(await getSummaries(kettle.variantId)).toEqual([inEuro, inPounds, inDollars]);
                await adminClient.query(addToMarketAssortmentDocument, { input });
                expect(await getSummaries(kettle.variantId)).toEqual([inEuro, inDollars]);
                await adminClient.query(removeFromMarketAssortmentDocument, { input });
            }
            // Another Market in the currency still sells it
            const second = await createMarket(adminClient, {
                storeId: euStoreId,
                code: 'eu-gb-2',
                currencyCode: GBP,
            });
            await adminClient.query(addToMarketAssortmentDocument, {
                input: { marketId: gbMarketId, productIds: [kettle.productId] },
            });
            expect(await getSummaries(kettle.variantId)).toEqual([inEuro, inPounds, inDollars]);
            await adminClient.query(deleteMarketDocument, { id: second.id });
        });

        it('leaves out the price of a currency in which the Store no longer sells', async () => {
            const { variantId, productId } = await createVariant('chair', { kind: OwnerKind.GLOBAL });
            await listProductsInStores(adminClient, [productId], [euStoreId]);
            const chf = await createMarket(adminClient, {
                storeId: euStoreId,
                code: 'eu-ch',
                currencyCode: CurrencyCode.CHF,
            });
            await setPrices(variantId, [{ currencyCode: CurrencyCode.CHF, price: 500 }], euStoreId);
            await setPrices(variantId, [{ currencyCode: CurrencyCode.CHF, price: 600 }]);
            const inFrancs = async () =>
                (await getSummaries(variantId)).filter(([currencyCode]) => currencyCode === CurrencyCode.CHF);
            expect(await inFrancs()).toEqual([
                [CurrencyCode.CHF, 600, 'default-chf', null, 1],
                [CurrencyCode.CHF, 500, 'base-chf', 'eu', 1],
            ]);
            await adminClient.query(deleteMarketDocument, { id: chf.id });
            expect(await inFrancs()).toEqual([]);
            // The prices are kept, for when the Store sells in the currency again
            expect((await getVariant(variantId)).priceListEntries.totalItems).toBe(2);
        });

        it("has only the Store's price for a Product which the Store owns", async () => {
            const own = await createVariant('uk-only', { kind: OwnerKind.STORE, storeId: ukStoreId });
            expect(await getSummaries(own.variantId)).toEqual([[GBP, null, 'base-gbp', 'uk', 0]]);
            await setPrices(own.variantId, [{ currencyCode: GBP, price: 700 }]);
            expect(await getSummaries(own.variantId)).toEqual([[GBP, 700, 'base-gbp', 'uk', 0]]);
        });

        it('reads a list of variants with the same number of queries as one variant', async () => {
            const { productVariants } = await adminClient.query(variantListDocument, {
                options: { take: 25, sort: { id: 'ASC' } },
            });
            const productIds = [...new Set(productVariants.items.map(v => v.productId))];
            await listProductsInStores(adminClient, productIds, [euStoreId]);
            // The jobs which this starts also run queries
            await awaitRunningJobs(adminClient, 10_000, 1000);

            const connection = server.app.get(TransactionalConnection).rawConnection;
            const countQueries = async (query: () => Promise<unknown>) => {
                const logQuery = vi.spyOn(connection.logger, 'logQuery');
                try {
                    await query();
                    return logQuery.mock.calls.length;
                } finally {
                    logQuery.mockRestore();
                }
            };
            // The queries of the field alone, without those which the list itself needs
            const countFieldQueries = async (take: number) => {
                const options = { take, sort: { id: 'ASC' } } as const;
                const withoutField = await countQueries(() =>
                    adminClient.query(variantListDocument, { options }),
                );
                const withField = await countQueries(async () => {
                    const { productVariants: priced } = await adminClient.query(summaryListDocument, {
                        options,
                    });
                    expect(priced.items).toHaveLength(take);
                    for (const { basePriceSummaries } of priced.items) {
                        // The global default price, and the missing prices of the Store "eu"
                        expect(basePriceSummaries.map(s => s.store?.code)).toEqual(['eu', 'eu', undefined]);
                    }
                });
                return withField - withoutField;
            };
            await countFieldQueries(1); // Fills the caches which outlive a request
            const forOne = await countFieldQueries(1);
            expect(forOne).toBeGreaterThan(0);
            expect(await countFieldQueries(25)).toBe(forOne);
        });

        describe('of a Seller', () => {
            const credentials = { emailAddress: 'summaries-seller@test.com', password: 'test-password' };
            let sellerId: string;
            let sellerListId: string;

            beforeAll(async () => {
                inGlobalContext();
                sellerId = (await adminClient.query(createSellerDocument, { input: { name: 'Acme' } }))
                    .createSeller.id;
                sellerListId = (
                    await adminClient.query(createPriceListDocument, {
                        input: {
                            owner: { kind: OwnerKind.SELLER, sellerId },
                            name: 'Acme prices',
                            code: 'acme-eur',
                            currencyCode: EUR,
                            pricesIncludeTax: true,
                            isBase: true,
                        },
                    })
                ).createPriceList.id;
                await createAdminWithRole(
                    adminClient,
                    credentials,
                    [Permission.ReadCatalog, Permission.ReadPriceList],
                    [sellerScope(sellerId)],
                );
            });

            it("has the price of the Seller's base list for the Seller's own Product", async () => {
                const { variantId } = await createVariant('acme-vase', { kind: OwnerKind.SELLER, sellerId });
                // The shop does not sell it, so no Store lacks a price
                expect(await getSummaries(variantId)).toEqual([]);
                await upsertPriceListEntries(adminClient, sellerListId, [
                    { productVariantId: variantId, type: PriceListEntryType.FIXED_PRICE, price: 4000 },
                ]);
                const expected = [[EUR, 4000, 'acme-eur', null, 0]];
                expect(await getSummaries(variantId)).toEqual(expected);
                await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
                expect(await getSummaries(variantId)).toEqual(expected);
            });

            it("leaves the Seller's price of a shared Product to its offer, and counts it", async () => {
                await adminClient.query(createListingDocument, {
                    input: { productVariantId: lamp.variantId, storeId: euStoreId, sellerId },
                });
                await upsertPriceListEntries(adminClient, sellerListId, [
                    { productVariantId: lamp.variantId, type: PriceListEntryType.FIXED_PRICE, price: 1050 },
                ]);
                const inEuro = async () =>
                    (await getSummaries(lamp.variantId)).filter(([currencyCode]) => currencyCode === EUR);
                expect(await inEuro()).toEqual([
                    [EUR, 1200, 'default-eur', null, 4],
                    [EUR, 1100, 'base-eur', 'eu', 4],
                ]);
                // A Store does not see the Seller's price
                adminClient.setStoreHeader(euStoreId);
                expect(await inEuro()).toEqual([[EUR, 1100, 'base-eur', 'eu', 3]]);
            });

            it('shows a Seller nothing of the shop', async () => {
                await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
                const { productVariants } = await adminClient.query(summaryListDocument, {});
                const lists = productVariants.items.flatMap(v =>
                    v.basePriceSummaries.map(s => s.priceList.code),
                );
                expect(new Set(lists)).toEqual(new Set(['acme-eur']));
                // It reads a shared Product only through its own Listing
                const { productVariant } = await adminClient.query(summariesDocument, { id: lamp.variantId });
                expect(productVariant).toBeNull();
                const { listings } = await adminClient.query(listingSummariesDocument);
                expect(listings.items).toEqual([
                    {
                        productVariant: {
                            id: lamp.variantId,
                            basePriceSummaries: [
                                {
                                    price: 1050,
                                    priceList: { code: 'acme-eur' },
                                    storeId: null,
                                    otherEntryCount: 0,
                                },
                            ],
                        },
                    },
                ]);
            });
        });
    });
});
