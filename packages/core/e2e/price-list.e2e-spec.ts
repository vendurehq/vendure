/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    BuyerIdentityService,
    BuyerTargetService,
    BuyerTargetStrategy,
    defaultBuyerTargetStrategies,
    EventBus,
    ID,
    Market,
    mergeConfig,
    PriceList,
    PriceListEntryEvent,
    PriceListValidityEvent,
    RequestContextService,
    SalesChannel,
    SettingsStoreEntry,
    Tag,
    TransactionalConnection,
} from '@vendure/core';
import {
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import { parse } from 'graphql';
import { createRequire } from 'module';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    addCustomersToGroupDocument,
    createAdministratorDocument,
    createCustomerDocument,
    createCustomerGroupDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';

/**
 * PriceLists hold the prices of ProductVariants, one currency per list. Each Store has a base list
 * per currency, which Vendure creates with the Store. Lists are owned globally or by a Store, and
 * only the owner, or a global admin, may edit one.
 */

// Internal, so not in the public exports. Required by Node, as @vendure/core is, so that it is the
// same class which the server registered.
const { PriceListValidityService } = createRequire(import.meta.url)(
    '@vendure/core/dist/service/helpers/price-list/price-list-validity.service',
);

const STORE_A_TOKEN = 'price-list-store-a';
const STORE_B_TOKEN = 'price-list-store-b';

const priceListFragment = graphql(`
    fragment PriceListFields on PriceList {
        id
        name
        code
        currencyCode
        marketIds
        pricesIncludeTax
        priority
        validFrom
        validUntil
        enabled
        isBase
        percentageAdjustment
        owner {
            kind
            storeId
        }
        targets {
            type
            targetId
        }
    }
`);

const priceListsDocument = graphql(
    `
        query PriceLists($options: PriceListListOptions) {
            priceLists(options: $options) {
                items {
                    ...PriceListFields
                }
                totalItems
            }
        }
    `,
    [priceListFragment],
);

const priceListDocument = graphql(
    `
        query PriceList($id: ID!) {
            priceList(id: $id) {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);

const createPriceListDocument = graphql(
    `
        mutation CreatePriceList($input: CreatePriceListInput!) {
            createPriceList(input: $input) {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);

const updatePriceListDocument = graphql(
    `
        mutation UpdatePriceList($input: UpdatePriceListInput!) {
            updatePriceList(input: $input) {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);

const deletePriceListDocument = graphql(`
    mutation DeletePriceList($id: ID!) {
        deletePriceList(id: $id) {
            result
            message
        }
    }
`);

const priceListEntriesDocument = graphql(`
    query PriceListEntries($priceListId: ID!, $options: PriceListEntryListOptions) {
        priceListEntries(priceListId: $priceListId, options: $options) {
            items {
                id
                productVariantId
                productVariant {
                    id
                    sku
                }
                type
                price
                percentage
                minQuantity
            }
            totalItems
        }
    }
`);

const upsertPriceListEntriesDocument = graphql(`
    mutation UpsertPriceListEntries($priceListId: ID!, $entries: [CreatePriceListEntryInput!]!) {
        upsertPriceListEntries(priceListId: $priceListId, entries: $entries) {
            id
            productVariantId
            type
            price
            percentage
            minQuantity
        }
    }
`);

const storeMarketsDocument = graphql(`
    query PriceListStoreMarkets($storeId: ID) {
        markets(storeId: $storeId) {
            items {
                id
                isDefault
            }
        }
    }
`);

const variantPriceListEntriesDocument = graphql(`
    query VariantPriceListEntries($id: ID!, $options: PriceListEntryListOptions) {
        productVariant(id: $id) {
            id
            product {
                id
            }
            priceListEntries(options: $options) {
                items {
                    id
                    type
                    price
                    percentage
                    minQuantity
                    priceList {
                        id
                        code
                        currencyCode
                        isBase
                        owner {
                            kind
                            storeId
                        }
                    }
                }
                totalItems
            }
        }
    }
`);

const listProductsInStoreDocument = graphql(`
    mutation ListProductsInStore($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const deleteStoreDocument = graphql(`
    mutation PriceListDeleteStore($id: ID!) {
        deleteStore(id: $id) {
            result
        }
    }
`);

const updateMarketDocument = graphql(`
    mutation PriceListUpdateMarket($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
        }
    }
`);

const updateVariantPricesDocument = graphql(`
    mutation PriceListUpdateVariantPrices($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`);

const deletePriceListEntriesDocument = graphql(`
    mutation DeletePriceListEntries($priceListId: ID!, $ids: [ID!]!) {
        deletePriceListEntries(priceListId: $priceListId, ids: $ids) {
            result
            message
        }
    }
`);

describe('PriceList', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: {
                buyerTargetStrategies: [
                    ...defaultBuyerTargetStrategies,
                    new LoyaltyTierBuyerTargetStrategy(),
                ],
            },
            customFields: {
                PriceListEntry: [
                    { name: 'note', type: 'string', nullable: true },
                    { name: 'erpCode', type: 'string', nullable: true },
                    { name: 'tag', type: 'relation', entity: Tag, nullable: true },
                ],
            },
        }),
    );
    let storeAId: string;
    let storeBId: string;
    let globalVariantId: string;
    let storeAVariantId: string;
    let customerGroupId: string;
    let storeACustomerId: string;

    async function createStoreWithMarkets(
        code: string,
        token: string,
        currencies: CurrencyCode[] = [CurrencyCode.USD],
    ) {
        // Stores and Markets are created in a global context
        await asSuperAdminIn(null);
        const { storeId } = await createStore(adminClient, {
            code,
            token,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: currencies[0],
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        for (const currencyCode of currencies.slice(1)) {
            await createMarket(adminClient, {
                storeId,
                code: `${code}-${currencyCode.toLowerCase()}`,
                currencyCode,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
        }
        return storeId;
    }

    /** The id of the Store's default Market: another Market of a Store may have taken the Store's id. */
    async function defaultMarketIdOf(storeId: string) {
        await asSuperAdminIn(null);
        const { markets } = await adminClient.query(storeMarketsDocument, { storeId });
        return markets.items.find(m => m.isDefault)!.id;
    }

    async function asSuperAdminIn(token: string | null) {
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(token);
    }

    async function asStoreAAdmin() {
        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        await adminClient.asUserWithCredentials('price-admin-a@test.com', 'test');
    }

    async function baseLists(token: string) {
        await asSuperAdminIn(token);
        const { priceLists } = await adminClient.query(priceListsDocument, {
            options: { filter: { isBase: { eq: true } }, sort: { code: 'ASC' as any } },
        });
        return priceLists.items;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        storeAId = await createStoreWithMarkets('price-list-store-a', STORE_A_TOKEN);
        storeBId = await createStoreWithMarkets('price-list-store-b', STORE_B_TOKEN);
        globalVariantId = 'T_1';

        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-a-prices',
                description: 'Store A price admin',
                permissions: [
                    Permission.ReadCatalog,
                    Permission.CreatePriceList,
                    Permission.ReadPriceList,
                    Permission.UpdatePriceList,
                    Permission.DeletePriceList,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Price',
                lastName: 'Admin',
                emailAddress: 'price-admin-a@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeAId) }],
            },
        });
        // A Product created in Store A's context is owned by Store A.
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Store A tee', slug: 'a-tee', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'A-TEE',
                    price: 1000,
                    translations: [{ languageCode: LanguageCode.en, name: 'Store A tee' }],
                },
            ],
        });
        storeAVariantId = createProductVariants[0]!.id;
        // A Customer created in Store A's context belongs to Store A.
        const { createCustomer } = await adminClient.query(createCustomerDocument, {
            input: { firstName: 'Ann', lastName: 'Buyer', emailAddress: 'ann@store-a.test' },
        });
        if (!('id' in createCustomer)) {
            throw new Error('Could not create the Customer');
        }
        storeACustomerId = createCustomer.id;
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'Wholesale' },
        });
        customerGroupId = createCustomerGroup.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('base lists', () => {
        it('gives a new Store one public base list per currency, owned by its Store', async () => {
            const storeId = await createStoreWithMarkets('two-currencies', 'two-currencies', [
                CurrencyCode.EUR,
                CurrencyCode.GBP,
            ]);
            const lists = await baseLists('two-currencies');
            expect(lists.map(l => [l.code, l.currencyCode])).toEqual([
                ['base-eur', 'EUR'],
                ['base-gbp', 'GBP'],
            ]);
            for (const list of lists) {
                expect(list).toMatchObject({
                    isBase: true,
                    priority: 0,
                    enabled: true,
                    pricesIncludeTax: false,
                    validFrom: null,
                    validUntil: null,
                    percentageAdjustment: null,
                    marketIds: [],
                    owner: { kind: 'STORE', storeId },
                    targets: [{ type: 'public', targetId: null }],
                });
            }
        });

        it('adds a base list when a Market in another currency is added, and follows pricesIncludeTax', async () => {
            await asSuperAdminIn(STORE_B_TOKEN);
            await createMarket(adminClient, {
                storeId: storeBId,
                code: 'price-list-store-b-eur',
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await adminClient.query(updateMarketDocument, {
                input: { id: await defaultMarketIdOf(storeBId), pricesIncludeTax: true },
            });
            const lists = await baseLists(STORE_B_TOKEN);
            expect(lists.map(l => [l.currencyCode, l.pricesIncludeTax])).toEqual([
                ['EUR', true],
                ['USD', true],
            ]);
        });

        it('lists the other lists with isBase false', async () => {
            await asSuperAdminIn(STORE_B_TOKEN);
            const { priceLists } = await adminClient.query(priceListsDocument, {
                options: { filter: { isBase: { eq: false } } },
            });
            expect(priceLists.items.every(l => !l.isBase)).toBe(true);
        });

        it('rejects changes which a base list does not allow', async () => {
            const [base] = await baseLists(STORE_A_TOKEN);
            for (const [input, message] of [
                [{ priority: 1 }, 'A base price list has priority 0'],
                [{ enabled: false }, 'A base price list is always enabled and has no validity dates'],
                [{ validUntil: new Date('2030-01-01').toISOString() }, 'A base price list is always enabled'],
                [{ percentageAdjustment: 10 }, 'A base price list has no percentage adjustment'],
                [
                    { targets: [{ type: 'customer', targetId: 'T_1' }] },
                    'A base price list must target the public',
                ],
                [
                    { pricesIncludeTax: true },
                    'A base price list takes pricesIncludeTax from the Markets of its Store',
                ],
            ] as const) {
                await assertThrowsWithMessage(
                    () => adminClient.query(updatePriceListDocument, { input: { id: base.id, ...input } }),
                    message,
                )();
            }
            const { updatePriceList } = await adminClient.query(updatePriceListDocument, {
                input: { id: base.id, name: 'Store A prices' },
            });
            expect(updatePriceList.name).toBe('Store A prices');
        });

        it('does not delete a base list', async () => {
            const [base] = await baseLists(STORE_A_TOKEN);
            const { deletePriceList } = await adminClient.query(deletePriceListDocument, { id: base.id });
            expect(deletePriceList).toEqual({
                result: DeletionResult.NOT_DELETED,
                message: 'A base price list cannot be deleted. It is deleted with its Store',
            });
        });

        it('allows no PERCENTAGE_DISCOUNT entry in a base list', async () => {
            const [base] = await baseLists(STORE_A_TOKEN);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(upsertPriceListEntriesDocument, {
                        priceListId: base.id,
                        entries: [
                            {
                                productVariantId: storeAVariantId,
                                type: 'PERCENTAGE_DISCOUNT',
                                percentage: 10,
                            },
                        ],
                    }),
                'A base or global price list has no PERCENTAGE_DISCOUNT entries',
            )();
        });

        it('keeps base-<old> entries when a Market in another currency is added', async () => {
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await createStoreWithMarkets('keep-old-currency', 'keep-old-currency', [CurrencyCode.GBP]);
            await asSuperAdminIn('keep-old-currency');
            const [gbpBaseBefore] = await baseLists('keep-old-currency');
            expect(gbpBaseBefore.code).toBe('base-gbp');
            await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: gbpBaseBefore.id,
                entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 4200 }],
            });

            // Add a EUR Market, keeping the GBP one
            await createMarket(adminClient, {
                code: 'keep-old-currency-eur',
                currencyCode: CurrencyCode.EUR,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });

            const listsAfter = await baseLists('keep-old-currency');
            expect(listsAfter.map(l => [l.code, l.currencyCode])).toEqual([
                ['base-eur', 'EUR'],
                ['base-gbp', 'GBP'],
            ]);
            const gbpBaseAfter = listsAfter.find(l => l.currencyCode === 'GBP')!;
            const eurBaseAfter = listsAfter.find(l => l.currencyCode === 'EUR')!;
            // The original base-gbp list kept its id and entries rather than being relabeled to base-eur
            expect(gbpBaseAfter.id).toBe(gbpBaseBefore.id);
            const { priceListEntries: gbpEntries } = await adminClient.query(priceListEntriesDocument, {
                priceListId: gbpBaseAfter.id,
            });
            expect(gbpEntries.items.map(e => e.price)).toEqual([4200]);
            const { priceListEntries: eurEntries } = await adminClient.query(priceListEntriesDocument, {
                priceListId: eurBaseAfter.id,
            });
            expect(eurEntries.items).toEqual([]);
        });

        it("moves a Store's base prices to the new currency of its default Market", async () => {
            const storeId = await createStoreWithMarkets('relabel', 'relabel', [CurrencyCode.GBP]);
            const [gbpBase] = await baseLists('relabel');
            await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: gbpBase.id,
                entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 4200 }],
            });

            await asSuperAdminIn(null);
            await adminClient.query(updateMarketDocument, {
                input: { id: await defaultMarketIdOf(storeId), currencyCode: CurrencyCode.EUR },
            });

            const lists = await baseLists('relabel');
            expect(lists.map(l => [l.id, l.code, l.currencyCode])).toEqual([[gbpBase.id, 'base-eur', 'EUR']]);
            const { priceListEntries } = await adminClient.query(priceListEntriesDocument, {
                priceListId: gbpBase.id,
            });
            expect(priceListEntries.items.map(e => e.price)).toEqual([4200]);
            await asSuperAdminIn(null);
            await adminClient.query(deleteStoreDocument, { id: storeId });
        });

        it('deletes the lists of a Store with it', async () => {
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const storeId = await createStoreWithMarkets('to-delete', 'to-delete');
            await asSuperAdminIn('to-delete');
            await adminClient.query(createPriceListDocument, {
                input: { name: 'Sale', code: 'sale', currencyCode: CurrencyCode.USD, priority: 5 },
            });
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: storeId });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
            const remaining = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceList)
                // The Admin API encodes ids with the "T_" prefix; the database holds the plain id.
                .count({ where: { ownerStoreId: storeId.replace(/^T_/, '') } });
            expect(remaining).toBe(0);
        });

        // A list which names no Markets applies in every Market of its currency, so losing its last
        // Market must not widen it.
        it('removes the Markets of a deleted Store from other lists, and disables a list left with none', async () => {
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const goneId = await createStoreWithMarkets('market-gone', 'market-gone');
            const goneMarketId = await defaultMarketIdOf(goneId);
            const createGlobal = async (code: string, marketIds: string[]) =>
                (
                    await adminClient.query(createPriceListDocument, {
                        input: {
                            name: code,
                            code,
                            currencyCode: CurrencyCode.USD,
                            pricesIncludeTax: false,
                            marketIds,
                        },
                    })
                ).createPriceList.id;
            const onlyGone = await createGlobal('only-gone', [goneMarketId]);
            const goneAndA = await createGlobal('gone-and-a', [goneMarketId, storeAId]);

            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: goneId });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);

            const { priceList: disabled } = await adminClient.query(priceListDocument, { id: onlyGone });
            expect(disabled).toMatchObject({ marketIds: [], enabled: false });
            const { priceList: narrowed } = await adminClient.query(priceListDocument, { id: goneAndA });
            expect(narrowed).toMatchObject({ marketIds: [storeAId], enabled: true });
            for (const id of [onlyGone, goneAndA]) {
                await adminClient.query(deletePriceListDocument, { id });
            }
        });

        it("removes a Market from the lists of its old currency when the Market's currency changes", async () => {
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const storeId = await createStoreWithMarkets('market-moves', 'market-moves');
            const marketId = await defaultMarketIdOf(storeId);
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'USD only',
                    code: 'usd-only',
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    marketIds: [marketId],
                },
            });
            await adminClient.query(updateMarketDocument, {
                input: { id: marketId, currencyCode: CurrencyCode.EUR },
            });
            const { priceList } = await adminClient.query(priceListDocument, { id: createPriceList.id });
            expect(priceList).toMatchObject({ marketIds: [], enabled: false });
            await adminClient.query(deletePriceListDocument, { id: createPriceList.id });
            await adminClient.query(deleteStoreDocument, { id: storeId });
        });
    });

    describe('Store lists', () => {
        let saleId: string;

        it('creates a list owned by the Store of the context', async () => {
            await asStoreAAdmin();
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'Summer sale',
                    code: 'summer',
                    currencyCode: CurrencyCode.USD,
                    priority: 10,
                    validFrom: new Date('2026-06-01').toISOString(),
                    validUntil: new Date('2026-09-01').toISOString(),
                    percentageAdjustment: 12.5,
                },
            });
            saleId = createPriceList.id;
            expect(createPriceList).toMatchObject({
                code: 'summer',
                isBase: false,
                priority: 10,
                percentageAdjustment: 12.5,
                pricesIncludeTax: null,
                owner: { kind: 'STORE', storeId: storeAId },
                targets: [{ type: 'public', targetId: null }],
            });
        });

        it('makes codes unique per owner', async () => {
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: { name: 'Again', code: 'summer', currencyCode: CurrencyCode.USD },
                    }),
                'The price list code "summer" is already used by this owner',
            )();
            // Another owner may use the code.
            await asSuperAdminIn(STORE_B_TOKEN);
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: { name: 'B summer', code: 'summer', currencyCode: CurrencyCode.USD },
            });
            expect(createPriceList.owner).toEqual({ kind: 'STORE', storeId: storeBId });
        });

        it('shows a Store only its own lists and the global ones', async () => {
            await asStoreAAdmin();
            const { priceLists } = await adminClient.query(priceListsDocument, {});
            expect(
                priceLists.items.every(l => l.owner?.storeId === storeAId || l.owner?.kind === 'GLOBAL'),
            ).toBe(true);
            // default-usd is the global list that the seeded prices are in
            expect(priceLists.items.map(l => l.code).sort()).toEqual(['base-usd', 'default-usd', 'summer']);

            await asSuperAdminIn(STORE_B_TOKEN);
            const { priceList } = await adminClient.query(priceListDocument, { id: saleId });
            expect(priceList).toBeNull();
        });

        it('updates targets, Markets and validity', async () => {
            await asStoreAAdmin();
            const { updatePriceList } = await adminClient.query(updatePriceListDocument, {
                input: {
                    id: saleId,
                    targets: [
                        { type: 'customerGroup', targetId: customerGroupId },
                        { type: 'customer', targetId: storeACustomerId },
                    ],
                    marketIds: [storeAId],
                    validFrom: null,
                    validUntil: null,
                },
            });
            expect(updatePriceList).toMatchObject({
                marketIds: [storeAId],
                validFrom: null,
                validUntil: null,
            });
            expect(updatePriceList.targets).toEqual([
                { type: 'customer', targetId: storeACustomerId },
                { type: 'customerGroup', targetId: customerGroupId },
            ]);
            const { updatePriceList: again } = await adminClient.query(updatePriceListDocument, {
                input: { id: saleId, targets: [{ type: 'customer', targetId: storeACustomerId }] },
            });
            expect(again.targets).toEqual([{ type: 'customer', targetId: storeACustomerId }]);
        });

        it('rejects bad targets, Markets and validity', async () => {
            for (const [input, message] of [
                [{ targets: [] }, 'A price list needs at least one target'],
                [{ targets: [{ type: 'planet', targetId: '1' }] }, 'Unknown price list target type "planet"'],
                [{ targets: [{ type: 'customer' }] }, 'A "customer" target needs a targetId'],
                [
                    { targets: [{ type: 'public' }, { type: 'customer', targetId: 'T_1' }] },
                    'A public price list has no other targets',
                ],
                [{ marketIds: [storeBId] }, "is not a Market of the list's owner in its currency"],
                [
                    { targets: [{ type: 'customerGroup', targetId: 'T_999' }] },
                    'The "customerGroup" target 999 does not exist',
                ],
                [
                    { targets: [{ type: 'customer', targetId: 'T_999' }] },
                    'The "customer" target 999 does not exist',
                ],
                [{ targets: [{ type: 'salesChannel', targetId: storeBId }] }, 'The "salesChannel" target'],
                [
                    {
                        validFrom: new Date('2026-02-01').toISOString(),
                        validUntil: new Date('2026-01-01').toISOString(),
                    },
                    "A price list's validUntil must be after its validFrom",
                ],
                [{ percentageAdjustment: 101 }, 'A percentage adjustment must be between -1000 and 100'],
            ] as const) {
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(updatePriceListDocument, {
                            input: { id: saleId, ...input } as any,
                        }),
                    message,
                )();
            }
        });

        it('rejects a Market of another currency', async () => {
            // The Store's default Market is in EUR.
            const marketId = await defaultMarketIdOf((await baseLists('two-currencies'))[0].owner!.storeId!);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            name: 'GBP sale',
                            code: 'gbp-sale',
                            currencyCode: CurrencyCode.GBP,
                            marketIds: [marketId],
                        },
                    }),
                'is not a Market of the list',
            )();
        });

        describe('entries', () => {
            let entryIds: string[];

            it('upserts fixed prices, tiers and discounts, by variant and minQuantity', async () => {
                await asStoreAAdmin();
                const { upsertPriceListEntries } = await adminClient.query(upsertPriceListEntriesDocument, {
                    priceListId: saleId,
                    entries: [
                        { productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 900 },
                        {
                            productVariantId: storeAVariantId,
                            type: 'FIXED_PRICE',
                            price: 800,
                            minQuantity: 10,
                        },
                        { productVariantId: globalVariantId, type: 'PERCENTAGE_DISCOUNT', percentage: 15 },
                    ],
                });
                entryIds = upsertPriceListEntries.map(e => e.id);
                expect(
                    upsertPriceListEntries.map(e => [
                        e.productVariantId,
                        e.type,
                        e.price,
                        e.percentage,
                        e.minQuantity,
                    ]),
                ).toEqual([
                    [storeAVariantId, 'FIXED_PRICE', 900, null, 1],
                    [storeAVariantId, 'FIXED_PRICE', 800, null, 10],
                    [globalVariantId, 'PERCENTAGE_DISCOUNT', null, 15, 1],
                ]);

                const { upsertPriceListEntries: updated } = await adminClient.query(
                    upsertPriceListEntriesDocument,
                    {
                        priceListId: saleId,
                        entries: [
                            {
                                productVariantId: storeAVariantId,
                                type: 'FIXED_PRICE',
                                price: 850,
                                minQuantity: 10,
                            },
                        ],
                    },
                );
                expect(updated[0].id).toBe(entryIds[1]);
                expect(updated[0].price).toBe(850);

                const { priceListEntries } = await adminClient.query(priceListEntriesDocument, {
                    priceListId: saleId,
                    options: { sort: { minQuantity: 'ASC' as any, id: 'ASC' as any } },
                });
                expect(priceListEntries.totalItems).toBe(3);
                expect(priceListEntries.items.find(e => e.id === entryIds[1])).toMatchObject({
                    price: 850,
                    productVariant: { id: storeAVariantId, sku: 'A-TEE' },
                });
            });

            it("lists a variant's entries in every list the context can read, with their lists", async () => {
                await asStoreAAdmin();
                const { productVariant } = await adminClient.query(variantPriceListEntriesDocument, {
                    id: storeAVariantId,
                });
                const entries = productVariant!.priceListEntries.items;
                // Store A's base list, then its sale, by minimum quantity
                expect(productVariant!.priceListEntries.totalItems).toBe(3);
                expect(entries.map(e => [e.priceList?.code, e.priceList?.isBase, e.minQuantity])).toEqual([
                    ['base-usd', true, 1],
                    ['summer', false, 1],
                    ['summer', false, 10],
                ]);
                expect(
                    entries
                        .filter(e => e.priceList?.id === saleId)
                        .map(e => [e.price, e.minQuantity])
                        .sort((a, b) => a[1]! - b[1]!),
                ).toEqual([
                    [900, 1],
                    [850, 10],
                ]);
                expect(entries.find(e => e.priceList?.id === saleId)?.priceList).toMatchObject({
                    code: 'summer',
                    currencyCode: CurrencyCode.USD,
                    owner: { kind: 'STORE', storeId: storeAId },
                });
                expect(
                    entries.every(
                        e =>
                            e.priceList?.owner?.kind === 'GLOBAL' || e.priceList?.owner?.storeId === storeAId,
                    ),
                ).toBe(true);

                // List options apply
                const { productVariant: tiers } = await adminClient.query(variantPriceListEntriesDocument, {
                    id: storeAVariantId,
                    options: { filter: { minQuantity: { eq: 10 } } },
                });
                expect(tiers!.priceListEntries.items.map(e => e.price)).toEqual([850]);

                // The ids in a filter are decoded like the ids of any argument
                const { productVariant: inSale } = await adminClient.query(variantPriceListEntriesDocument, {
                    id: storeAVariantId,
                    options: {
                        filter: {
                            priceListId: { in: [saleId] },
                            productVariantId: { eq: storeAVariantId },
                        },
                    },
                });
                expect(inSale!.priceListEntries.items.map(e => [e.priceList?.id, e.minQuantity])).toEqual([
                    [saleId, 1],
                    [saleId, 10],
                ]);

                // A global context reads every list, so also Store A's discount on a global variant
                await asSuperAdminIn(null);
                const { productVariant: global } = await adminClient.query(variantPriceListEntriesDocument, {
                    id: globalVariantId,
                });
                expect(global!.priceListEntries.items.find(e => e.priceList?.id === saleId)).toMatchObject({
                    type: 'PERCENTAGE_DISCOUNT',
                    percentage: 15,
                });

                // Store B's context can't read Store A's lists, so not their entries either
                await adminClient.query(listProductsInStoreDocument, {
                    input: { storeIds: [storeBId], productIds: [global!.product.id], status: 'LISTED' },
                });
                await asSuperAdminIn(STORE_B_TOKEN);
                const { productVariant: inStoreB } = await adminClient.query(
                    variantPriceListEntriesDocument,
                    { id: globalVariantId },
                );
                const storeBEntries = inStoreB!.priceListEntries.items;
                expect(storeBEntries.length).toBeGreaterThan(0);
                expect(inStoreB!.priceListEntries.totalItems).toBe(storeBEntries.length);
                expect(storeBEntries.some(e => e.priceList?.id === saleId)).toBe(false);
                expect(
                    storeBEntries.every(
                        e =>
                            e.priceList?.owner?.kind === 'GLOBAL' || e.priceList?.owner?.storeId === storeBId,
                    ),
                ).toBe(true);
                await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            });

            it('rejects invalid entries', async () => {
                await asSuperAdminIn(STORE_A_TOKEN);
                for (const [entries, message] of [
                    [
                        [{ productVariantId: storeAVariantId, type: 'FIXED_PRICE' }],
                        'A FIXED_PRICE entry needs a price',
                    ],
                    [
                        [{ productVariantId: storeAVariantId, type: 'PERCENTAGE_DISCOUNT', percentage: 120 }],
                        'A PERCENTAGE_DISCOUNT entry needs a percentage above 0 and at most 100',
                    ],
                    [
                        [
                            {
                                productVariantId: storeAVariantId,
                                type: 'FIXED_PRICE',
                                price: 1,
                                minQuantity: 0,
                            },
                        ],
                        "An entry's minQuantity must be a positive integer",
                    ],
                    [
                        [
                            { productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 1 },
                            { productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 2 },
                        ],
                        'The entries repeat the variant',
                    ],
                ] as const) {
                    await assertThrowsWithMessage(
                        () =>
                            adminClient.query(upsertPriceListEntriesDocument, {
                                priceListId: saleId,
                                entries: entries as any,
                            }),
                        message,
                    )();
                }
            });

            it("rejects a variant of another Store's Product", async () => {
                await asSuperAdminIn(STORE_B_TOKEN);
                const [base] = await baseLists(STORE_B_TOKEN);
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(upsertPriceListEntriesDocument, {
                            priceListId: base.id,
                            entries: [{ productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 1 }],
                        }),
                    "cannot be priced by this price list's owner",
                )();
            });

            it('deletes entries', async () => {
                await asStoreAAdmin();
                const { deletePriceListEntries: none } = await adminClient.query(
                    deletePriceListEntriesDocument,
                    { priceListId: saleId, ids: ['T_9999'] },
                );
                expect(none).toEqual({
                    result: DeletionResult.NOT_DELETED,
                    message: 'None of the given entries belong to this price list',
                });
                const { deletePriceListEntries } = await adminClient.query(deletePriceListEntriesDocument, {
                    priceListId: saleId,
                    ids: [entryIds[0]],
                });
                expect(deletePriceListEntries.result).toBe(DeletionResult.DELETED);
                const { priceListEntries } = await adminClient.query(priceListEntriesDocument, {
                    priceListId: saleId,
                });
                expect(priceListEntries.items.map(e => e.id).sort()).toEqual(
                    [entryIds[1], entryIds[2]].sort(),
                );
            });
        });

        it('deletes a list with its entries', async () => {
            await asStoreAAdmin();
            const { deletePriceList } = await adminClient.query(deletePriceListDocument, { id: saleId });
            expect(deletePriceList.result).toBe(DeletionResult.DELETED);
            const { priceList } = await adminClient.query(priceListDocument, { id: saleId });
            expect(priceList).toBeNull();
        });
    });

    describe('bulk upsert, custom fields and batching', () => {
        let bulkListId: string;
        let tagAId: string;
        let tagBId: string;

        const upsertWithCustomFieldsDocument = parse(`
            mutation UpsertPriceListEntriesWithCustomFields(
                $priceListId: ID!
                $entries: [CreatePriceListEntryInput!]!
            ) {
                upsertPriceListEntries(priceListId: $priceListId, entries: $entries) {
                    id
                    productVariantId
                    type
                    price
                    percentage
                    minQuantity
                    customFields {
                        note
                        erpCode
                        tag {
                            id
                            value
                        }
                    }
                }
            }
        `);

        const createTagDocument = parse(`
            mutation CreateTag($input: CreateTagInput!) {
                createTag(input: $input) {
                    id
                    value
                }
            }
        `);

        beforeAll(async () => {
            await asStoreAAdmin();
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'Bulk ERP sync',
                    code: 'bulk-erp-sync',
                    currencyCode: CurrencyCode.USD,
                    priority: 5,
                },
            });
            bulkListId = createPriceList.id;

            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const resA = await adminClient.query<any>(createTagDocument as any, {
                input: { value: 'erp-tag-a' },
            });
            const resB = await adminClient.query<any>(createTagDocument as any, {
                input: { value: 'erp-tag-b' },
            });
            tagAId = resA.createTag.id;
            tagBId = resB.createTag.id;
        });

        it('handles mixed inserts, updates, type switches and minQuantity tiers in input order', async () => {
            await asStoreAAdmin();
            const initial = await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: bulkListId,
                entries: [
                    { productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 1000, minQuantity: 1 },
                    {
                        productVariantId: globalVariantId,
                        type: 'PERCENTAGE_DISCOUNT',
                        percentage: 10,
                        minQuantity: 1,
                    },
                ],
            });
            const [firstId, secondId] = initial.upsertPriceListEntries.map(e => e.id);

            // Mix: update existing FIXED -> PERCENTAGE, update existing PERCENTAGE -> FIXED, and insert a new tier
            const mixed = await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: bulkListId,
                entries: [
                    {
                        productVariantId: storeAVariantId,
                        type: 'FIXED_PRICE',
                        price: 750,
                        minQuantity: 5,
                    },
                    {
                        productVariantId: storeAVariantId,
                        type: 'PERCENTAGE_DISCOUNT',
                        percentage: 20,
                        minQuantity: 1,
                    },
                    {
                        productVariantId: globalVariantId,
                        type: 'FIXED_PRICE',
                        price: 1200,
                        minQuantity: 1,
                    },
                ],
            });
            expect(mixed.upsertPriceListEntries).toHaveLength(3);
            expect(mixed.upsertPriceListEntries[0]).toMatchObject({
                productVariantId: storeAVariantId,
                type: 'FIXED_PRICE',
                price: 750,
                percentage: null,
                minQuantity: 5,
            });
            expect(mixed.upsertPriceListEntries[1]).toMatchObject({
                id: firstId,
                productVariantId: storeAVariantId,
                type: 'PERCENTAGE_DISCOUNT',
                price: null,
                percentage: 20,
                minQuantity: 1,
            });
            expect(mixed.upsertPriceListEntries[2]).toMatchObject({
                id: secondId,
                productVariantId: globalVariantId,
                type: 'FIXED_PRICE',
                price: 1200,
                percentage: null,
                minQuantity: 1,
            });
        });

        it('preserves and merges scalar and relation custom fields across partial and mixed-batch upserts', async () => {
            await asStoreAAdmin();
            // Create/update with both scalar and relation custom fields
            const first: any = await adminClient.query(upsertWithCustomFieldsDocument as any, {
                priceListId: bulkListId,
                entries: [
                    {
                        productVariantId: storeAVariantId,
                        type: 'FIXED_PRICE',
                        price: 900,
                        minQuantity: 1,
                        customFields: { note: 'initial-note', erpCode: 'ERP-1', tagId: tagAId },
                    },
                    {
                        productVariantId: globalVariantId,
                        type: 'FIXED_PRICE',
                        price: 1100,
                        minQuantity: 1,
                        customFields: { note: 'global-note', erpCode: 'ERP-2', tagId: tagBId },
                    },
                ],
            });
            expect(first.upsertPriceListEntries[0].customFields).toEqual({
                note: 'initial-note',
                erpCode: 'ERP-1',
                tag: { id: tagAId, value: 'erp-tag-a' },
            });
            expect(first.upsertPriceListEntries[1].customFields).toEqual({
                note: 'global-note',
                erpCode: 'ERP-2',
                tag: { id: tagBId, value: 'erp-tag-b' },
            });

            // Mixed batch: partial customFields on entry 1, NO customFields on entry 2
            const second: any = await adminClient.query(upsertWithCustomFieldsDocument as any, {
                priceListId: bulkListId,
                entries: [
                    {
                        productVariantId: storeAVariantId,
                        type: 'FIXED_PRICE',
                        price: 950,
                        minQuantity: 1,
                        customFields: { erpCode: 'ERP-1-UPDATED' },
                    },
                    {
                        productVariantId: globalVariantId,
                        type: 'FIXED_PRICE',
                        price: 1150,
                        minQuantity: 1,
                    },
                ],
            });
            expect(second.upsertPriceListEntries[0].customFields).toEqual({
                note: 'initial-note',
                erpCode: 'ERP-1-UPDATED',
                tag: { id: tagAId, value: 'erp-tag-a' },
            });
            expect(second.upsertPriceListEntries[1].customFields).toEqual({
                note: 'global-note',
                erpCode: 'ERP-2',
                tag: { id: tagBId, value: 'erp-tag-b' },
            });

            // Explicit null clears scalar and relation custom fields
            const cleared: any = await adminClient.query(upsertWithCustomFieldsDocument as any, {
                priceListId: bulkListId,
                entries: [
                    {
                        productVariantId: storeAVariantId,
                        type: 'FIXED_PRICE',
                        price: 960,
                        minQuantity: 1,
                        customFields: { note: null, tagId: null },
                    },
                ],
            });
            expect(cleared.upsertPriceListEntries[0].customFields).toEqual({
                note: null,
                erpCode: 'ERP-1-UPDATED',
                tag: null,
            });
        });

        it('executes a single bulk write query and emits one PriceListEntryEvent for multi-row upserts', async () => {
            await asStoreAAdmin();
            const entries = Array.from({ length: 20 }, (_, i) => ({
                productVariantId: i % 2 === 0 ? storeAVariantId : globalVariantId,
                type: 'FIXED_PRICE' as const,
                price: 500 + i * 10,
                minQuantity: 100 + i,
            }));

            const events: PriceListEntryEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(PriceListEntryEvent)
                .subscribe(event => events.push(event));

            const logQuery = vi.spyOn(
                server.app.get(TransactionalConnection).rawConnection.logger,
                'logQuery',
            );
            const countPriceListEntryWrites = () =>
                logQuery.mock.calls.filter(([query]) => {
                    const sql = String(query).trim().toUpperCase();
                    return (
                        sql.includes('PRICE_LIST_ENTRY') &&
                        (sql.startsWith('INSERT') || sql.startsWith('UPDATE'))
                    );
                }).length;

            try {
                // Bulk insert of 20 entries -> 1 write query
                logQuery.mockClear();
                const inserted = await adminClient.query(upsertPriceListEntriesDocument, {
                    priceListId: bulkListId,
                    entries,
                });
                expect(inserted.upsertPriceListEntries).toHaveLength(20);
                expect(countPriceListEntryWrites()).toBe(1);

                // Bulk update of the same 20 entries -> 1 write query (no N sequential UPDATEs)
                logQuery.mockClear();
                const updated = await adminClient.query(upsertPriceListEntriesDocument, {
                    priceListId: bulkListId,
                    entries: entries.map(e => ({ ...e, price: e.price + 5 })),
                });
                expect(updated.upsertPriceListEntries).toHaveLength(20);
                expect(updated.upsertPriceListEntries.map(e => e.id)).toEqual(
                    inserted.upsertPriceListEntries.map(e => e.id),
                );
                expect(countPriceListEntryWrites()).toBe(1);

                // Post-transaction events flush asynchronously after the HTTP response resolves
                await vi.waitFor(() => expect(events).toHaveLength(2));
            } finally {
                logQuery.mockRestore();
                subscription.unsubscribe();
            }

            expect(events[0].type).toBe('upserted');
            expect(events[0].entries).toHaveLength(20);
            expect(events[1].type).toBe('upserted');
            expect(events[1].entries).toHaveLength(20);
        });
    });

    describe('global lists', () => {
        let globalListId: string;

        it('creates a global list in a global context, which must set pricesIncludeTax', async () => {
            await asSuperAdminIn(null);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: { name: 'Global sale', code: 'global-sale', currencyCode: CurrencyCode.USD },
                    }),
                'A base or global price list must set pricesIncludeTax',
            )();
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'Global sale',
                    code: 'global-sale',
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    priority: 10,
                },
            });
            globalListId = createPriceList.id;
            expect(createPriceList.owner).toEqual({ kind: 'GLOBAL', storeId: null });
        });

        // The global default lists are found by their code, so other global lists can't take it
        it('reserves the codes of the global default lists', async () => {
            await asSuperAdminIn(null);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            name: 'Not the default',
                            code: 'default-eur',
                            currencyCode: CurrencyCode.EUR,
                            pricesIncludeTax: false,
                        },
                    }),
                'The price list code "default-eur" is reserved',
            )();
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePriceListDocument, {
                        input: { id: globalListId, code: 'default-usd' },
                    }),
                'The price list code "default-usd" is reserved',
            )();
        });

        // A renamed global default list would be created again on the next global price write
        it('keeps the code of a global default list and blocks deleting, disabling, validity dates, and Markets', async () => {
            await asSuperAdminIn(null);
            const storeAMarketId = await defaultMarketIdOf(storeAId);
            const { priceLists } = await adminClient.query(priceListsDocument, {
                options: { filter: { code: { eq: 'default-usd' } } },
            });
            const defaultUsdId = priceLists.items[0].id;
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePriceListDocument, {
                        input: { id: defaultUsdId, code: 'renamed-default' },
                    }),
                'The code "default-usd" of a global default price list cannot be changed',
            )();
            for (const [input, message] of [
                [
                    { enabled: false },
                    'A global default price list is always enabled and has no validity dates',
                ],
                [
                    { validFrom: new Date('2025-01-01').toISOString() },
                    'A global default price list is always enabled and has no validity dates',
                ],
                [
                    { validUntil: new Date('2030-01-01').toISOString() },
                    'A global default price list is always enabled and has no validity dates',
                ],
                [
                    { marketIds: [storeAMarketId] },
                    'A global default price list applies in every Market of its currency and names no Markets',
                ],
            ] as const) {
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(updatePriceListDocument, { input: { id: defaultUsdId, ...input } }),
                    message,
                )();
            }
            const { deletePriceList } = await adminClient.query(deletePriceListDocument, {
                id: defaultUsdId,
            });
            expect(deletePriceList).toEqual({
                result: DeletionResult.NOT_DELETED,
                message: 'A global default price list cannot be deleted',
            });
        });

        it('is public, without percentages', async () => {
            for (const [input, message] of [
                [
                    { targets: [{ type: 'customerGroup', targetId: 'T_1' }] },
                    'A global price list must target the public',
                ],
                [{ percentageAdjustment: 10 }, 'A global price list has no percentage adjustment'],
            ] as const) {
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(updatePriceListDocument, { input: { id: globalListId, ...input } }),
                    message,
                )();
            }
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(upsertPriceListEntriesDocument, {
                        priceListId: globalListId,
                        entries: [
                            {
                                productVariantId: globalVariantId,
                                type: 'PERCENTAGE_DISCOUNT',
                                percentage: 10,
                            },
                        ],
                    }),
                'A base or global price list has no PERCENTAGE_DISCOUNT entries',
            )();
        });

        it('prices global variants only', async () => {
            const { upsertPriceListEntries } = await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: globalListId,
                entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 100 }],
            });
            expect(upsertPriceListEntries).toHaveLength(1);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(upsertPriceListEntriesDocument, {
                        priceListId: globalListId,
                        entries: [{ productVariantId: storeAVariantId, type: 'FIXED_PRICE', price: 100 }],
                    }),
                'cannot be priced by this price list',
            )();
        });

        it('is shown in a Store, but a Store admin may not edit it', async () => {
            await asStoreAAdmin();
            const { priceList } = await adminClient.query(priceListDocument, { id: globalListId });
            expect(priceList?.code).toBe('global-sale');
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePriceListDocument, { input: { id: globalListId, name: 'Mine' } }),
                'You are not currently authorized to perform this action',
            )();
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(upsertPriceListEntriesDocument, {
                        priceListId: globalListId,
                        entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 1 }],
                    }),
                'You are not currently authorized to perform this action',
            )();
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            owner: { kind: 'GLOBAL' as any },
                            name: 'x',
                            code: 'x',
                            currencyCode: CurrencyCode.USD,
                            pricesIncludeTax: false,
                        },
                    }),
                'You are not currently authorized to perform this action',
            )();
        });

        it('lets a global admin create a list for a Store', async () => {
            await asSuperAdminIn(null);
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    owner: { kind: 'STORE' as any, storeId: storeAId },
                    name: 'For A',
                    code: 'for-a',
                    currencyCode: CurrencyCode.USD,
                },
            });
            expect(createPriceList.owner).toEqual({ kind: 'STORE', storeId: storeAId });
        });

        // The basis is set when the list is created, so a later change to the Markets in its currency
        // does not change what its prices mean
        it('keeps the pricesIncludeTax of a global default list when Stores and Markets change', async () => {
            await asSuperAdminIn(null);
            const createChfStore = async (code: string, pricesIncludeTax: boolean) =>
                (
                    await createStore(adminClient, {
                        code,
                        token: code,
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.CHF,
                        pricesIncludeTax,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    })
                ).storeId;
            // The oldest Market in CHF includes tax, so the global CHF list does
            const grossId = await createChfStore('chf-gross', true);
            const netId = await createChfStore('chf-net', false);
            await adminClient.query(updateVariantPricesDocument, {
                input: [{ id: globalVariantId, prices: [{ currencyCode: CurrencyCode.CHF, price: 500 }] }],
            });
            const defaultChf = async () => {
                await asSuperAdminIn(null);
                const { priceLists } = await adminClient.query(priceListsDocument, {
                    options: { filter: { code: { eq: 'default-chf' } } },
                });
                return priceLists.items[0];
            };
            expect((await defaultChf()).pricesIncludeTax).toBe(true);

            await adminClient.query(deleteStoreDocument, { id: grossId });
            await adminClient.query(updateMarketDocument, {
                input: { id: await defaultMarketIdOf(netId), code: 'chf-net-renamed' },
            });
            expect((await defaultChf()).pricesIncludeTax).toBe(true);

            // Only an update of the list changes it
            const { id } = await defaultChf();
            await adminClient.query(updatePriceListDocument, { input: { id, pricesIncludeTax: false } });
            expect((await defaultChf()).pricesIncludeTax).toBe(false);
            await adminClient.query(deleteStoreDocument, { id: netId });
        });

        // As a v3 Channel's prices followed the Channel, while no other Market reads the list
        it('follows a pricesIncludeTax change on the only Market in the currency, and not with several', async () => {
            await asSuperAdminIn(null);
            const createSekStore = async (code: string) =>
                (
                    await createStore(adminClient, {
                        code,
                        token: code,
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.SEK,
                        pricesIncludeTax: false,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    })
                ).storeId;
            const soleId = await createSekStore('sek-sole');
            await adminClient.query(updateVariantPricesDocument, {
                input: [{ id: globalVariantId, prices: [{ currencyCode: CurrencyCode.SEK, price: 900 }] }],
            });
            const defaultSek = async () => {
                await asSuperAdminIn(null);
                const { priceLists } = await adminClient.query(priceListsDocument, {
                    options: { filter: { code: { eq: 'default-sek' } } },
                });
                return priceLists.items[0];
            };
            expect((await defaultSek()).pricesIncludeTax).toBe(false);
            const soleMarketId = await defaultMarketIdOf(soleId);
            await adminClient.query(updateMarketDocument, {
                input: { id: soleMarketId, pricesIncludeTax: true },
            });
            expect((await defaultSek()).pricesIncludeTax).toBe(true);

            const otherId = await createSekStore('sek-other');
            await adminClient.query(updateMarketDocument, {
                input: { id: soleMarketId, pricesIncludeTax: false },
            });
            expect((await defaultSek()).pricesIncludeTax).toBe(true);
            for (const id of [soleId, otherId]) {
                await adminClient.query(deleteStoreDocument, { id });
            }
        });

        it('reads every owner in a global context', async () => {
            await asSuperAdminIn(null);
            const { priceLists } = await adminClient.query(priceListsDocument, {
                options: { filter: { code: { eq: 'summer' } } },
            });
            // Store A's was deleted above; Store B's remains.
            expect(priceLists.items.map(l => l.owner)).toEqual([{ kind: 'STORE', storeId: storeBId }]);
        });
    });

    describe('validity', () => {
        it('publishes an event when the validity of a list starts and ends', async () => {
            await asSuperAdminIn(null);
            const events: PriceListValidityEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(PriceListValidityEvent)
                .subscribe(event => events.push(event));
            // Far in the future, and the runs below are given their time, so no real clock matters
            const validFrom = new Date('2100-01-01T00:00:00Z');
            const validUntil = new Date('2100-02-01T00:00:00Z');

            async function createTimedList(code: string, enabled: boolean) {
                const { createPriceList } = await adminClient.query(createPriceListDocument, {
                    input: {
                        name: code,
                        code,
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        enabled,
                        validFrom,
                        validUntil,
                    },
                });
                return createPriceList.id.replace('T_', '');
            }

            const listId = await createTimedList('timed', true);
            const disabledId = await createTimedList('timed-disabled', false);
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const validityService = server.app.get(PriceListValidityService);
            const reported = (change: 'started' | 'ended') =>
                events.flatMap(event => event[change]).filter(l => [listId, disabledId].includes(`${l.id}`));

            await validityService.publishChanges(ctx, new Date('2100-01-02T00:00:00Z'));
            expect(reported('started').map(l => `${l.id}`)).toEqual([listId]);
            expect(reported('ended')).toEqual([]);
            await validityService.publishChanges(ctx, new Date('2100-02-02T00:00:00Z'));
            subscription.unsubscribe();
            // Forget the run in 2100, or no later run would report anything
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(SettingsStoreEntry)
                .delete({ key: 'vendure.price-list.validityProcessedAt' });

            // Each boundary once, and nothing for the disabled list
            expect(reported('started').map(l => `${l.id}`)).toEqual([listId]);
            expect(reported('ended').map(l => `${l.id}`)).toEqual([listId]);
            expect(reported('started')[0]).toMatchObject({
                currencyCode: 'USD',
                ownerStoreId: null,
                ownerSellerId: null,
                markets: [],
            });
        });
    });

    describe('buyer targets', () => {
        it('accepts a target of a plugin type which exists, and no other', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const create = (code: string, targetId: string) =>
                adminClient.query(createPriceListDocument, {
                    input: {
                        name: code,
                        code,
                        currencyCode: CurrencyCode.USD,
                        targets: [{ type: 'loyaltyTier', targetId }],
                    },
                });
            const { createPriceList } = await create('gold-tier', 'gold');
            expect(createPriceList.targets).toEqual([{ type: 'loyaltyTier', targetId: 'gold' }]);
            await assertThrowsWithMessage(
                () => create('no-tier', 'silver'),
                'The "loyaltyTier" target silver does not exist',
            )();
        });

        it('rejects a CustomerGroup belonging to another CustomerPool', async () => {
            await asSuperAdminIn(null);
            const { createCustomerPool } = await adminClient.query(createCustomerPoolDocument, {
                input: { code: 'isolated-pool' },
            });
            const isolatedStore = await createStore(adminClient, {
                code: 'isolated-pool-store',
                customerPoolId: createCustomerPool.id,
            });
            const { createCustomerGroup: isolatedGroup } = await adminClient.query(
                createCustomerGroupWithPoolDocument,
                {
                    input: { name: 'Isolated VIPs', poolId: createCustomerPool.id },
                },
            );

            // Store A (on the default CustomerPool) cannot target isolatedGroup from isolated-pool
            await asSuperAdminIn(STORE_A_TOKEN);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            name: 'Cross-pool leak',
                            code: 'cross-pool-leak',
                            currencyCode: CurrencyCode.USD,
                            targets: [{ type: 'customerGroup', targetId: isolatedGroup.id }],
                        },
                    }),
                `The "customerGroup" target ${isolatedGroup.id.replace('T_', '')} does not exist`,
            )();

            // The Store on isolated-pool can target isolatedGroup, and cannot target the default pool's group
            await asSuperAdminIn(isolatedStore.token);
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'Isolated pool VIP',
                    code: 'isolated-pool-vip',
                    currencyCode: CurrencyCode.USD,
                    targets: [{ type: 'customerGroup', targetId: isolatedGroup.id }],
                },
            });
            expect(createPriceList.targets).toEqual([{ type: 'customerGroup', targetId: isolatedGroup.id }]);
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            name: 'Default pool leak',
                            code: 'default-pool-leak',
                            currencyCode: CurrencyCode.USD,
                            targets: [{ type: 'customerGroup', targetId: customerGroupId }],
                        },
                    }),
                `The "customerGroup" target ${customerGroupId.replace('T_', '')} does not exist`,
            )();

            // The populated Customer is on the default CustomerPool, so not in reach of isolated-pool
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createPriceListDocument, {
                        input: {
                            name: 'Default pool customer leak',
                            code: 'default-pool-customer-leak',
                            currencyCode: CurrencyCode.USD,
                            targets: [{ type: 'customer', targetId: 'T_1' }],
                        },
                    }),
                'The "customer" target 1 does not exist',
            )();
        });

        it('accepts a Customer of a Store which shares its CustomerPool, also without a link', async () => {
            // The populated Customer is linked to the default Store only. Store A shares its pool.
            await asStoreAAdmin();
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'Pool customer',
                    code: 'pool-customer',
                    currencyCode: CurrencyCode.USD,
                    targets: [{ type: 'customer', targetId: 'T_1' }],
                },
            });
            expect(createPriceList.targets).toEqual([{ type: 'customer', targetId: 'T_1' }]);
        });

        it('gives the keys which a buyer matches', async () => {
            await asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const customerId = storeACustomerId.replace('T_', '');
            await adminClient.query(addCustomersToGroupDocument, {
                groupId: customerGroupId,
                customerIds: [storeACustomerId],
            });
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: STORE_A_TOKEN });
            const buyer = server.app.get(BuyerIdentityService).forCustomer(ctx, Number(customerId));

            const keys = await server.app.get(BuyerTargetService).getTargetKeys(ctx, buyer);

            expect(keys.map(k => `${k.type}:${k.targetId}`)).toEqual([
                'public:',
                `customerGroup:${customerGroupId.replace('T_', '')}`,
                `customer:${customerId}`,
                `salesChannel:${String(ctx.salesChannelId)}`,
                'loyaltyTier:gold',
            ]);
        });
    });
});

const createCustomerPoolDocument = graphql(`
    mutation PriceListCreateCustomerPool($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
            code
        }
    }
`);

const createCustomerGroupWithPoolDocument = graphql(`
    mutation PriceListCreateCustomerGroupWithPool($input: CreateCustomerGroupInput!) {
        createCustomerGroup(input: $input) {
            id
            name
        }
    }
`);

/** A plugin's target type, with a single tier which every buyer is in. */
class LoyaltyTierBuyerTargetStrategy implements BuyerTargetStrategy {
    readonly type = 'loyaltyTier';

    getTargetIds() {
        return ['gold'];
    }

    hasTarget(_ctx: unknown, targetId: ID) {
        return targetId === 'gold';
    }
}
