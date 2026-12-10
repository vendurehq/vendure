/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    BuyerIdentityService,
    BuyerTargetService,
    BuyerTargetStrategy,
    ChannelService,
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
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import { parse } from 'graphql';
import { createRequire } from 'module';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    addCustomersToGroupDocument,
    createAdministratorDocument,
    createCustomerDocument,
    createCustomerGroupDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
    deleteChannelDocument,
    updateChannelDocument,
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

const assignProductsToStoreDocument = graphql(`
    mutation AssignProductsToStore($input: AssignProductsToChannelInput!) {
        assignProductsToChannel(input: $input) {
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

    async function createChannel(
        code: string,
        token: string,
        currencies: CurrencyCode[] = [CurrencyCode.USD],
    ) {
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

    /** The id of the Channel's own Market: another Market of a Store may have taken the Channel's id. */
    async function defaultMarketIdOf(channelId: string) {
        const { markets } = await adminClient.query(storeMarketsDocument, { storeId: channelId });
        return markets.items.find(m => m.isDefault)!.id;
    }

    async function asSuperAdminIn(token: string) {
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(token);
    }

    async function asStoreAAdmin() {
        adminClient.setChannelToken(STORE_A_TOKEN);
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
        storeAId = await createChannel('price-list-store-a', STORE_A_TOKEN);
        storeBId = await createChannel('price-list-store-b', STORE_B_TOKEN);
        globalVariantId = 'T_1';

        adminClient.setChannelToken(STORE_A_TOKEN);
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
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'Wholesale' },
        });
        customerGroupId = createCustomerGroup.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('base lists', () => {
        it('gives a new Channel one public base list per currency, owned by its Store', async () => {
            const channelId = await createChannel('two-currencies', 'two-currencies', [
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
                    owner: { kind: 'STORE', storeId: channelId },
                    targets: [{ type: 'public', targetId: null }],
                });
            }
        });

        it('adds a base list when a currency is added, and follows pricesIncludeTax', async () => {
            await asSuperAdminIn(STORE_B_TOKEN);
            await adminClient.query(updateChannelDocument, {
                input: {
                    id: storeBId,
                    availableCurrencyCodes: [CurrencyCode.USD, CurrencyCode.EUR],
                    pricesIncludeTax: true,
                },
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

        it('keeps base-<old> entries when changing defaultCurrencyCode while retaining the old currency', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const channelId = await createChannel('keep-old-currency', 'keep-old-currency', [
                CurrencyCode.GBP,
            ]);
            await asSuperAdminIn('keep-old-currency');
            const [gbpBaseBefore] = await baseLists('keep-old-currency');
            expect(gbpBaseBefore.code).toBe('base-gbp');
            await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: gbpBaseBefore.id,
                entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 4200 }],
            });

            // Change defaultCurrencyCode to EUR without removing GBP from availableCurrencyCodes
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(updateChannelDocument, {
                input: { id: channelId, defaultCurrencyCode: CurrencyCode.EUR },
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

        it('relabels base-<old> only after validation succeeds when removing the old default currency', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const channelId = await createChannel('relabel-after-val', 'relabel-after-val', [
                CurrencyCode.GBP,
                CurrencyCode.CAD,
            ]);
            await asSuperAdminIn('relabel-after-val');
            const beforeLists = await baseLists('relabel-after-val');
            const gbpBase = beforeLists.find(l => l.currencyCode === 'GBP')!;
            await adminClient.query(upsertPriceListEntriesDocument, {
                priceListId: gbpBase.id,
                entries: [{ productVariantId: globalVariantId, type: 'FIXED_PRICE', price: 3100 }],
            });

            // A CAD Market used as a SalesChannel's defaultMarket makes removing CAD fail validation.
            const rawChannelId = channelId.replace(/^T_/, '');
            const ctx = await server.app.get(RequestContextService).create({
                apiType: 'admin',
                isGlobal: true,
            });
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const cadMarket = await connection.getRepository(Market).findOneOrFail({
                where: { storeId: rawChannelId, currencyCode: CurrencyCode.CAD },
            });
            await connection.getRepository(SalesChannel).save(
                new SalesChannel({
                    storeId: rawChannelId,
                    code: 'cad-sc',
                    token: 'cad-sc-token',
                    defaultMarketId: cadMarket.id,
                }),
            );

            // Attempt to switch default GBP -> EUR and remove both GBP and CAD (fails because CAD Market is in use)
            await expect(
                server.app.get(ChannelService).update(ctx, {
                    id: rawChannelId,
                    defaultCurrencyCode: CurrencyCode.EUR,
                    availableCurrencyCodes: [CurrencyCode.EUR],
                }),
            ).rejects.toThrow('error.market-currency-used-by-sales-channels');

            // Even outside a transaction, base-gbp must NOT have been relabeled before validation failed
            const afterFailed = await baseLists('relabel-after-val');
            expect(afterFailed.find(l => l.id === gbpBase.id)?.currencyCode).toBe(CurrencyCode.GBP);
            expect(afterFailed.find(l => l.id === gbpBase.id)?.code).toBe('base-gbp');

            // When CAD is kept and only GBP is removed, validation passes and base-gbp relabels to base-eur
            await server.app.get(ChannelService).update(ctx, {
                id: rawChannelId,
                defaultCurrencyCode: CurrencyCode.EUR,
                availableCurrencyCodes: [CurrencyCode.EUR, CurrencyCode.CAD],
            });
            const afterSuccess = await baseLists('relabel-after-val');
            const relabeled = afterSuccess.find(l => l.id === gbpBase.id)!;
            expect(relabeled.currencyCode).toBe(CurrencyCode.EUR);
            expect(relabeled.code).toBe('base-eur');
        });

        it('deletes the lists of a Store with its Channel', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const channelId = await createChannel('to-delete', 'to-delete');
            await asSuperAdminIn('to-delete');
            await adminClient.query(createPriceListDocument, {
                input: { name: 'Sale', code: 'sale', currencyCode: CurrencyCode.USD, priority: 5 },
            });
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const { deleteChannel } = await adminClient.query(deleteChannelDocument, { id: channelId });
            expect(deleteChannel.result).toBe(DeletionResult.DELETED);
            const remaining = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceList)
                // The Admin API encodes ids with the "T_" prefix; the database holds the plain id.
                .count({ where: { ownerStoreId: channelId.replace(/^T_/, '') } });
            expect(remaining).toBe(0);
        });

        // A list which names no Markets applies in every Market of its currency, so losing its last
        // Market must not widen it.
        it('removes the Markets of a deleted Channel from other lists, and disables a list left with none', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const goneId = await createChannel('market-gone', 'market-gone');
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

            const { deleteChannel } = await adminClient.query(deleteChannelDocument, { id: goneId });
            expect(deleteChannel.result).toBe(DeletionResult.DELETED);

            const { priceList: disabled } = await adminClient.query(priceListDocument, { id: onlyGone });
            expect(disabled).toMatchObject({ marketIds: [], enabled: false });
            const { priceList: narrowed } = await adminClient.query(priceListDocument, { id: goneAndA });
            expect(narrowed).toMatchObject({ marketIds: [storeAId], enabled: true });
            for (const id of [onlyGone, goneAndA]) {
                await adminClient.query(deletePriceListDocument, { id });
            }
        });

        it("removes a Market from the lists of its old currency when the Channel's currency changes", async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const channelId = await createChannel('market-moves', 'market-moves');
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: 'USD only',
                    code: 'usd-only',
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    marketIds: [await defaultMarketIdOf(channelId)],
                },
            });
            await adminClient.query(updateChannelDocument, {
                input: {
                    id: channelId,
                    defaultCurrencyCode: CurrencyCode.EUR,
                    availableCurrencyCodes: [CurrencyCode.EUR],
                },
            });
            const { priceList } = await adminClient.query(priceListDocument, { id: createPriceList.id });
            expect(priceList).toMatchObject({ marketIds: [], enabled: false });
            await adminClient.query(deletePriceListDocument, { id: createPriceList.id });
            await adminClient.query(deleteChannelDocument, { id: channelId });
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
                // The populated Customer belongs to the default Channel's Store, not Store A.
                [
                    { targets: [{ type: 'customer', targetId: 'T_1' }] },
                    'The "customer" target 1 does not exist',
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
            // The Store's one Market has the Store's id and is in the Channel's default currency, EUR.
            const marketId = (await baseLists('two-currencies'))[0].owner!.storeId!;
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

                // A global context reads every list, so also Store A's discount on a global variant
                await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
                const { productVariant: global } = await adminClient.query(variantPriceListEntriesDocument, {
                    id: globalVariantId,
                });
                expect(global!.priceListEntries.items.find(e => e.priceList?.id === saleId)).toMatchObject({
                    type: 'PERCENTAGE_DISCOUNT',
                    percentage: 15,
                });

                // Store B's context can't read Store A's lists, so not their entries either
                await adminClient.query(assignProductsToStoreDocument, {
                    input: { channelId: storeBId, productIds: [global!.product.id] },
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
                await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('rejects invalid entries', async () => {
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

            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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

        it('reads every owner in a global context', async () => {
            const { priceLists } = await adminClient.query(priceListsDocument, {
                options: { filter: { code: { eq: 'summer' } } },
            });
            // Store A's was deleted above; Store B's remains.
            expect(priceLists.items.map(l => l.owner)).toEqual([{ kind: 'STORE', storeId: storeBId }]);
        });
    });

    describe('validity', () => {
        it('publishes an event when the validity of a list starts and ends', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
        });

        it('gives the keys which a buyer matches', async () => {
            await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
            const customerId = storeACustomerId.replace('T_', '');
            await adminClient.query(addCustomersToGroupDocument, {
                groupId: customerGroupId,
                customerIds: [storeACustomerId],
            });
            const channel = await server.app.get(ChannelService).getChannelFromToken(STORE_A_TOKEN);
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', channelOrToken: channel });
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
