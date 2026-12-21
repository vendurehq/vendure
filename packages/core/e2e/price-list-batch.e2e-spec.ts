/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import {
    EventBus,
    mergeConfig,
    PriceListEntry,
    PriceListEntryEvent,
    Tag,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    createAdministratorDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { createPriceListDocument, createSellerDocument } from './utils/marketplace-fixture';
import { sellerScope, storeScope } from './utils/role-scope';

/**
 * savePriceListEntryChanges saves changes to the entries of several PriceLists together, and
 * validatePriceListEntryChanges checks them without saving. Each change states the entry it is
 * based on, so that a save never overwrites an entry which changed after it was read.
 */

const STORE_A_TOKEN = 'price-batch-store-a';
const STORE_B_TOKEN = 'price-batch-store-b';
const LATE_FAILURE_PRICE = 4242;

const dbType = process.env.DB ?? 'sqljs';
/**
 * The cases which hold a transaction open on a second connection run only on Postgres, MySQL and
 * MariaDB, which CI runs. They are skipped on sql.js and SQLite: these run every query on one
 * connection and take no row locks, so a save cannot wait for another writer there.
 */
const locksRows = ['postgres', 'mysql', 'mariadb'].includes(dbType);

const failureFields = `
    kind
    index
    priceListId
    productVariantId
    minQuantity
    code
    message
`;

const saveDocument = gql`
    mutation SavePriceListEntryChanges($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            entries {
                id
                priceListId
                productVariantId
                type
                price
                percentage
                minQuantity
                updatedAt
                customFields {
                    note
                    erpCode
                    tag {
                        id
                        value
                    }
                }
            }
            failures {
                ${failureFields}
            }
        }
    }
`;

const validateDocument = gql`
    query ValidatePriceListEntryChanges($input: PriceListEntryChangesInput!) {
        validatePriceListEntryChanges(input: $input) {
            valid
            failures {
                ${failureFields}
            }
        }
    }
`;

const entriesDocument = gql`
    query BatchPriceListEntries($priceListId: ID!) {
        priceListEntries(priceListId: $priceListId) {
            items {
                id
                productVariantId
                type
                price
                percentage
                minQuantity
                updatedAt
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
    }
`;

const baseListsDocument = gql`
    query BatchBaseLists {
        priceLists(options: { filter: { isBase: { eq: true } } }) {
            items {
                id
                currencyCode
                owner {
                    kind
                    storeId
                }
            }
        }
    }
`;

const createTagDocument = gql`
    mutation BatchCreateTag($input: CreateTagInput!) {
        createTag(input: $input) {
            id
            value
        }
    }
`;

const softDeleteVariantDocument = gql`
    mutation BatchDeleteVariant($id: ID!) {
        deleteProductVariant(id: $id) {
            result
        }
    }
`;

interface Entry {
    id: string;
    productVariantId: string;
    type: string;
    price: number | null;
    percentage: number | null;
    minQuantity: number;
    updatedAt: string;
    customFields: { note: string | null; erpCode: string | null; tag: { id: string; value: string } | null };
}

const fixed = (productVariantId: string, price: number, minQuantity = 1, customFields?: object) => ({
    productVariantId,
    type: 'FIXED_PRICE',
    price,
    minQuantity,
    ...(customFields ? { customFields } : {}),
});
const percentageOff = (productVariantId: string, percentage: number, minQuantity = 1) => ({
    productVariantId,
    type: 'PERCENTAGE_DISCOUNT',
    percentage,
    minQuantity,
});
const absent = { exists: false };
type ReadEntry = Pick<Entry, 'id' | 'type' | 'price' | 'percentage' | 'updatedAt'>;
const asRead = ({ id, updatedAt, type, price, percentage }: ReadEntry) => ({
    exists: true,
    id,
    updatedAt,
    type,
    price,
    percentage,
});
/** The database id of an e2e id such as T_12. */
const dbId = (id: string) => Number(id.replace('T_', ''));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('PriceList entry changes across lists', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                PriceListEntry: [
                    { name: 'note', type: 'string', nullable: true },
                    { name: 'erpCode', type: 'string', nullable: true, pattern: '^ERP-' },
                    { name: 'tag', type: 'relation', entity: Tag, nullable: true },
                    {
                        name: 'internalCode',
                        type: 'string',
                        nullable: true,
                        requiresPermission: Permission.SuperAdmin,
                    },
                ],
            },
        }),
    );

    let storeAId: string;
    let storeBId: string;
    let sellerId: string;
    /** Global variants, which every list may price */
    const globalVariants = ['T_1', 'T_2', 'T_3', 'T_4'];
    let storeAVariantId: string;
    let storeBVariantId: string;
    let deletedVariantId: string;
    let listA1: string;
    let listA2: string;
    let storeABaseId: string;
    let listB: string;
    let sellerList: string;
    let tagId: string;

    const events: PriceListEntryEvent[] = [];
    let subscription: Subscription;

    async function asSuperAdminIn(token: string | null) {
        await adminClient.asSuperAdmin();
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(token);
    }

    async function asStoreAAdmin() {
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        await adminClient.asUserWithCredentials('batch-admin-a@test.com', 'test');
    }

    async function asSellerAdmin() {
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(sellerId);
        await adminClient.asUserWithCredentials('batch-seller@test.com', 'test');
    }

    async function save(input: object) {
        const { savePriceListEntryChanges } = await adminClient.query(saveDocument, { input });
        return savePriceListEntryChanges as {
            saved: boolean;
            entries: Array<Entry & { priceListId: string }>;
            failures: Array<Record<string, any>>;
        };
    }

    async function validate(input: object) {
        const { validatePriceListEntryChanges } = await adminClient.query(validateDocument, { input });
        return validatePriceListEntryChanges as { valid: boolean; failures: Array<Record<string, any>> };
    }

    /** The entries of a list by `<variant>:<minQuantity>`, read as a SuperAdmin in the list's Store */
    async function cells(priceListId: string, token = STORE_A_TOKEN): Promise<Map<string, Entry>> {
        await asSuperAdminIn(token);
        const { priceListEntries } = await adminClient.query(entriesDocument, { priceListId });
        return new Map(
            (priceListEntries.items as Entry[]).map(entry => [
                `${entry.productVariantId}:${entry.minQuantity}`,
                entry,
            ]),
        );
    }

    /** Creates or replaces entries of one list without stating what they replace, as an import does */
    async function upsert(priceListId: string, entries: object[]) {
        const result = await save({ upserts: entries.map(entry => ({ priceListId, entry })) });
        if (!result.saved) {
            throw new Error(result.failures.map(failure => failure.message).join('; '));
        }
        return result.entries as ReadEntry[];
    }

    /** Waits for an event of a marker write, so that any earlier event has been delivered too. */
    async function flushEvents() {
        await asSuperAdminIn(STORE_A_TOKEN);
        const count = events.length;
        await upsert(listA2, [fixed('T_4', 1, 999)]);
        await vi.waitFor(() => expect(events.length).toBeGreaterThan(count));
        events.length = 0;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        subscription = server.app
            .get(EventBus)
            .ofType(PriceListEntryEvent)
            .subscribe(event => events.push(event));

        await asSuperAdminIn(null);
        ({ storeId: storeAId } = await createStore(adminClient, {
            code: 'price-batch-store-a',
            token: STORE_A_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        ({ storeId: storeBId } = await createStore(adminClient, {
            code: 'price-batch-store-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));

        const createVariant = async (token: string, sku: string) => {
            await asSuperAdminIn(token);
            const { createProduct } = await adminClient.query(createProductDocument, {
                input: {
                    translations: [
                        {
                            languageCode: LanguageCode.en,
                            name: sku,
                            slug: sku.toLowerCase(),
                            description: '',
                        },
                    ],
                },
            });
            const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
                input: [
                    {
                        productId: createProduct.id,
                        sku,
                        price: 1000,
                        translations: [{ languageCode: LanguageCode.en, name: sku }],
                    },
                ],
            });
            return createProductVariants[0]!.id;
        };
        // A Product created in a Store's context is owned by that Store
        storeAVariantId = await createVariant(STORE_A_TOKEN, 'BATCH-A');
        deletedVariantId = await createVariant(STORE_A_TOKEN, 'BATCH-A-DELETED');
        storeBVariantId = await createVariant(STORE_B_TOKEN, 'BATCH-B');

        const createList = async (token: string, code: string, owner: object, priority: number) => {
            await asSuperAdminIn(token);
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    name: code,
                    code,
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    priority,
                    owner: owner as any,
                },
            });
            return createPriceList.id;
        };
        listA1 = await createList(STORE_A_TOKEN, 'batch-a1', { kind: OwnerKind.STORE, storeId: storeAId }, 5);
        listA2 = await createList(STORE_A_TOKEN, 'batch-a2', { kind: OwnerKind.STORE, storeId: storeAId }, 6);
        listB = await createList(STORE_B_TOKEN, 'batch-b', { kind: OwnerKind.STORE, storeId: storeBId }, 5);

        await asSuperAdminIn(STORE_A_TOKEN);
        const { priceLists } = await adminClient.query(baseListsDocument);
        storeABaseId = priceLists.items.find(
            (l: any) => l.owner?.kind === 'STORE' && l.owner.storeId === storeAId && l.currencyCode === 'USD',
        ).id;

        await asSuperAdminIn(null);
        const { createSeller } = await adminClient.query(createSellerDocument, {
            input: { name: 'Batch Seller' },
        });
        sellerId = createSeller.id;
        sellerList = await createList(null as any, 'batch-seller', { kind: OwnerKind.SELLER, sellerId }, 4);

        const priceRole = (code: string) =>
            adminClient.query(createRoleDocument, {
                input: {
                    code,
                    description: code,
                    permissions: [
                        Permission.ReadCatalog,
                        Permission.ReadPriceList,
                        Permission.UpdatePriceList,
                    ],
                },
            });
        adminClient.setSalesChannelToken(STORE_A_TOKEN);
        const { createRole: storeRole } = await priceRole('batch-store-a-prices');
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Batch',
                lastName: 'Store',
                emailAddress: 'batch-admin-a@test.com',
                password: 'test',
                roleAssignments: [{ roleId: storeRole.id, scope: storeScope(storeAId) }],
            },
        });
        adminClient.setSalesChannelToken(null);
        const { createRole: sellerRole } = await priceRole('batch-seller-prices');
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Batch',
                lastName: 'Seller',
                emailAddress: 'batch-seller@test.com',
                password: 'test',
                roleAssignments: [{ roleId: sellerRole.id, scope: sellerScope(sellerId) }],
            },
        });

        const { createTag } = await adminClient.query(createTagDocument, { input: { value: 'batch-tag' } });
        tagId = createTag.id;

        await asSuperAdminIn(STORE_A_TOKEN);
        await adminClient.query(softDeleteVariantDocument, { id: deletedVariantId });

        server.app.get(EventBus).registerBlockingEventHandler({
            event: PriceListEntryEvent,
            id: 'price-batch-late-failure',
            handler: event => {
                if (event.type === 'upserted' && event.entries.some(e => e.price === LATE_FAILURE_PRICE)) {
                    throw new Error('A blocking handler failed after the writes');
                }
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        subscription?.unsubscribe();
        await server.destroy();
    });

    describe('separate saves', () => {
        it('leaves the first list changed when the second save fails', async () => {
            await asStoreAAdmin();
            await upsert(listA1, [fixed('T_1', 1500)]);
            await expect(upsert(storeABaseId, [percentageOff('T_1', 10)])).rejects.toThrow(
                'A base or global price list has no PERCENTAGE_DISCOUNT entries',
            );

            expect((await cells(listA1)).get('T_1:1')?.price).toBe(1500);
            expect((await cells(storeABaseId)).get('T_1:1')?.type).not.toBe('PERCENTAGE_DISCOUNT');
        });

        it('saves neither change of the same pair across lists', async () => {
            const before = await cells(listA1);
            const baseEntry = (await cells(storeABaseId)).get('T_2:1');
            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    { priceListId: listA1, entry: fixed('T_2', 1600), expected: absent },
                    {
                        priceListId: storeABaseId,
                        entry: percentageOff('T_2', 10),
                        expected: baseEntry ? asRead(baseEntry) : absent,
                    },
                ],
            });

            expect(result).toEqual({
                saved: false,
                entries: [],
                failures: [
                    {
                        kind: 'UPSERT',
                        index: 1,
                        priceListId: storeABaseId,
                        productVariantId: 'T_2',
                        minQuantity: 1,
                        code: 'INVALID_ENTRY',
                        message: 'A base or global price list has no PERCENTAGE_DISCOUNT entries',
                    },
                ],
            });
            expect(await cells(listA1)).toEqual(before);
        });
    });

    describe('saving', () => {
        it('saves additions, edits, removals, percentages, tiers and a zero price together', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [edited, removed] = await upsert(listA2, [fixed('T_1', 2000), fixed('T_2', 2100)]);
            await flushEvents();

            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    { priceListId: listA1, entry: fixed('T_3', 0), expected: absent },
                    { priceListId: listA1, entry: fixed('T_3', 900, 10), expected: absent },
                    { priceListId: listA2, entry: percentageOff('T_1', 12.3456), expected: asRead(edited) },
                    { priceListId: listA1, entry: fixed(storeAVariantId, 700), expected: absent },
                ],
                removals: [{ priceListId: listA2, productVariantId: 'T_2', expected: asRead(removed) }],
            });

            expect(result.saved).toBe(true);
            expect(result.failures).toEqual([]);
            expect(
                result.entries.map(e => [
                    e.priceListId,
                    e.productVariantId,
                    e.minQuantity,
                    e.type,
                    e.price,
                    e.percentage,
                ]),
            ).toEqual([
                [listA1, 'T_3', 1, 'FIXED_PRICE', 0, null],
                [listA1, 'T_3', 10, 'FIXED_PRICE', 900, null],
                [listA2, 'T_1', 1, 'PERCENTAGE_DISCOUNT', null, 12.3456],
                [listA1, storeAVariantId, 1, 'FIXED_PRICE', 700, null],
            ]);
            // The edit keeps the entry, and its updatedAt moves on
            expect(result.entries[2].id).toBe(edited.id);
            expect(new Date(result.entries[2].updatedAt).getTime()).toBeGreaterThan(
                new Date(edited.updatedAt).getTime(),
            );

            const a1 = await cells(listA1);
            expect(a1.get('T_3:1')?.price).toBe(0);
            expect(a1.get('T_3:10')?.price).toBe(900);
            const a2 = await cells(listA2);
            expect(a2.get('T_1:1')).toMatchObject({
                type: 'PERCENTAGE_DISCOUNT',
                price: null,
                percentage: 12.3456,
            });
            // A removal deletes the entry: a zero price is still an entry
            expect(a2.has('T_2:1')).toBe(false);

            await vi.waitFor(() => expect(events).toHaveLength(3));
            expect(events.map(e => [String(e.priceList.id), e.type, e.entries.length]).sort()).toEqual(
                [
                    [String(dbId(listA1)), 'upserted', 3],
                    [String(dbId(listA2)), 'deleted', 1],
                    [String(dbId(listA2)), 'upserted', 1],
                ].sort(),
            );
            events.length = 0;
        });

        it('keeps custom fields which a change leaves out, and clears those it sets to null', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            // The response of a single-list upsert which saves a relation can be the expectation
            const [entry] = await upsert(listA1, [
                fixed('T_4', 400, 1, { note: 'keep me', erpCode: 'ERP-1', tagId }),
            ]);
            // Saving the relation must not leave a later read with another updatedAt
            expect((await cells(listA1)).get('T_4:1')?.updatedAt).toBe(entry.updatedAt);

            const changed = await save({
                upserts: [
                    {
                        priceListId: listA1,
                        entry: fixed('T_4', 410, 1, { erpCode: 'ERP-2' }),
                        expected: asRead(entry),
                    },
                ],
            });
            expect(changed).toMatchObject({ saved: true, failures: [] });
            expect(changed.entries[0].customFields).toEqual({
                note: 'keep me',
                erpCode: 'ERP-2',
                tag: { id: tagId, value: 'batch-tag' },
            });

            const cleared = await save({
                upserts: [
                    {
                        priceListId: listA1,
                        entry: fixed('T_4', 420, 1, { note: null, tagId: null }),
                        expected: asRead(changed.entries[0]),
                    },
                ],
            });
            expect(cleared.entries[0].customFields).toEqual({ note: null, erpCode: 'ERP-2', tag: null });
            expect((await cells(listA1)).get('T_4:1')).toMatchObject({
                price: 420,
                updatedAt: cleared.entries[0].updatedAt,
                customFields: { note: null, erpCode: 'ERP-2', tag: null },
            });
            await flushEvents();
        });

        it('validates the custom fields of each entry, and reports a failure per change', async () => {
            await asStoreAAdmin();
            const before = await cells(listA1);
            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 20, { erpCode: 'wrong' }),
                        expected: absent,
                    },
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 21, { internalCode: 'x' }),
                        expected: absent,
                    },
                    { priceListId: listA1, entry: fixed('T_1', 1, 22), expected: absent },
                ],
            });
            expect(result.saved).toBe(false);
            expect(result.failures.map(f => [f.index, f.code])).toEqual([
                [0, 'INVALID_ENTRY'],
                [1, 'INVALID_ENTRY'],
            ]);
            expect(result.failures[0].message).toMatch(/erpCode/);
            expect(result.failures[1].message).toMatch(/internalCode/);
            expect(await cells(listA1)).toEqual(before);
        });

        it('creates, replaces and removes entries for changes which state no entry', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [replaced] = await upsert(listA2, [fixed('T_3', 300, 300)]);
            await upsert(listA2, [fixed('T_3', 310, 310)]);
            await flushEvents();

            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    { priceListId: listA2, entry: percentageOff('T_3', 15, 300) },
                    { priceListId: listA2, entry: fixed('T_3', 320, 320) },
                ],
                removals: [{ priceListId: listA2, productVariantId: 'T_3', minQuantity: 310 }],
            });

            expect(result).toMatchObject({
                saved: true,
                entries: [
                    { id: replaced.id, type: 'PERCENTAGE_DISCOUNT', price: null, percentage: 15 },
                    { type: 'FIXED_PRICE', price: 320, minQuantity: 320 },
                ],
                failures: [],
            });
            const after = await cells(listA2);
            expect(after.get('T_3:300')).toMatchObject({ id: replaced.id, percentage: 15 });
            expect(after.get('T_3:320')?.price).toBe(320);
            expect(after.has('T_3:310')).toBe(false);
            await flushEvents();
        });

        it('fails a removal which states no entry when the list has none, and saves nothing', async () => {
            await asStoreAAdmin();
            const before = await cells(listA2);
            const change = {
                upserts: [{ priceListId: listA2, entry: fixed('T_3', 330, 330) }],
                removals: [{ priceListId: listA2, productVariantId: 'T_3', minQuantity: 331 }],
            };

            expect(await validate(change)).toEqual({
                valid: false,
                failures: [expect.objectContaining({ kind: 'REMOVAL', index: 0, code: 'ENTRY_MISSING' })],
            });
            const result = await save(change);
            expect(result).toMatchObject({
                saved: false,
                entries: [],
                failures: [{ kind: 'REMOVAL', index: 0, code: 'ENTRY_MISSING' }],
            });
            expect(await cells(listA2)).toEqual(before);
        });
    });

    describe('validation', () => {
        it('reports the failures which a save would report, and saves and publishes nothing', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [stale] = await upsert(listA2, [fixed('T_3', 300)]);
            await wait(5);
            await upsert(listA2, [fixed('T_3', 310)]);
            await flushEvents();
            const before = await cells(listA2);
            const input = {
                upserts: [
                    { priceListId: listA2, entry: fixed('T_3', 320), expected: asRead(stale) },
                    { priceListId: listA2, entry: fixed('T_3', 330, 50), expected: absent },
                ],
            };

            await asStoreAAdmin();
            const validation = await validate(input);
            expect(validation).toEqual({
                valid: false,
                failures: [expect.objectContaining({ kind: 'UPSERT', index: 0, code: 'ENTRY_CHANGED' })],
            });
            const saved = await save(input);
            expect(saved.failures).toEqual(validation.failures);

            const valid = await validate({
                upserts: [{ priceListId: listA2, entry: fixed('T_3', 340, 60), expected: absent }],
            });
            expect(valid).toEqual({ valid: true, failures: [] });

            expect(await cells(listA2)).toEqual(before);
            await wait(200);
            expect(events).toEqual([]);
        });
    });

    describe('expectations', () => {
        it('rejects a stale edit, and saves the same edit again once it was read again', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [read] = await upsert(listA1, [fixed('T_2', 500, 2)]);
            await wait(5);
            // Another administrator changes the entry after it was read
            await upsert(listA1, [fixed('T_2', 510, 2)]);

            await asStoreAAdmin();
            const input = (expected: object) => ({
                upserts: [
                    { priceListId: listA2, entry: fixed('T_2', 520, 2), expected: absent },
                    { priceListId: listA1, entry: fixed('T_2', 530, 2), expected },
                ],
            });
            const stale = await save(input(asRead(read)));
            expect(stale).toMatchObject({
                saved: false,
                failures: [
                    {
                        index: 1,
                        priceListId: listA1,
                        productVariantId: 'T_2',
                        minQuantity: 2,
                        code: 'ENTRY_CHANGED',
                        message: expect.stringMatching(/at minQuantity 2 changed after it was read$/),
                    },
                ],
            });
            expect((await cells(listA2)).has('T_2:2')).toBe(false);
            expect((await cells(listA1)).get('T_2:2')?.price).toBe(510);

            // The client keeps its draft, reads the entry again and retries
            const fresh = (await cells(listA1)).get('T_2:2')!;
            await asStoreAAdmin();
            const retried = await save(input(asRead(fresh)));
            expect(retried.saved).toBe(true);
            expect((await cells(listA1)).get('T_2:2')?.price).toBe(530);
            expect((await cells(listA2)).get('T_2:2')?.price).toBe(520);
            await flushEvents();
        });

        it('rejects an edit or removal of an entry whose values changed but whose updatedAt did not', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [fixedRead] = await upsert(listA1, [fixed('T_2', 540, 6)]);
            const [percentageRead] = await upsert(listA1, [percentageOff('T_2', 10, 7)]);
            await flushEvents();
            // TypeORM stamps a write which does not set updatedAt with CURRENT_TIMESTAMP, which is in
            // whole seconds on MySQL, MariaDB and SQLite. A second write in the same second then
            // leaves updatedAt as it was. This stands for such a write on every database.
            const repository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceListEntry);
            await repository.update(
                { id: dbId(fixedRead.id) },
                { price: 550, updatedAt: new Date(fixedRead.updatedAt) },
            );
            await repository.update(
                { id: dbId(percentageRead.id) },
                { percentage: 15, updatedAt: new Date(percentageRead.updatedAt) },
            );
            const before = await cells(listA1);
            expect(before.get('T_2:6')).toMatchObject({ price: 550, updatedAt: fixedRead.updatedAt });
            expect(before.get('T_2:7')).toMatchObject({
                percentage: 15,
                updatedAt: percentageRead.updatedAt,
            });

            await asStoreAAdmin();
            const result = await save({
                upserts: [{ priceListId: listA1, entry: fixed('T_2', 560, 6), expected: asRead(fixedRead) }],
                removals: [
                    {
                        priceListId: listA1,
                        productVariantId: 'T_2',
                        minQuantity: 7,
                        expected: asRead(percentageRead),
                    },
                ],
            });
            expect(result.failures.map(f => [f.kind, f.index, f.code])).toEqual([
                ['UPSERT', 0, 'ENTRY_CHANGED'],
                ['REMOVAL', 0, 'ENTRY_CHANGED'],
            ]);
            expect(await cells(listA1)).toEqual(before);
        });

        it('rejects an addition to a cell which got an entry after it was read, and keeps that entry', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            // The cell was empty when read. Then another administrator creates an entry there.
            const [created] = await upsert(listA1, [fixed('T_1', 610, 3)]);

            await asStoreAAdmin();
            const result = await save({
                upserts: [{ priceListId: listA1, entry: fixed('T_1', 620, 3), expected: absent }],
            });
            expect(result.failures.map(f => f.code)).toEqual(['ENTRY_EXISTS']);
            expect((await cells(listA1)).get('T_1:3')).toMatchObject({ id: created.id, price: 610 });
            await flushEvents();
        });

        it('rejects an edit or removal of an entry which was removed, or removed and created again', async () => {
            await asSuperAdminIn(STORE_A_TOKEN);
            const [gone, replaced, removed] = await upsert(listA1, [
                fixed('T_1', 700, 4),
                fixed('T_1', 710, 5),
                fixed('T_1', 715, 6),
            ]);
            const removal = await save({
                removals: [4, 5, 6].map(minQuantity => ({
                    priceListId: listA1,
                    productVariantId: 'T_1',
                    minQuantity,
                })),
            });
            expect(removal.saved).toBe(true);
            const [recreated] = await upsert(listA1, [fixed('T_1', 720, 5)]);

            await asStoreAAdmin();
            const result = await save({
                upserts: [{ priceListId: listA1, entry: fixed('T_1', 730, 4), expected: asRead(gone) }],
                removals: [
                    {
                        priceListId: listA1,
                        productVariantId: 'T_1',
                        minQuantity: 5,
                        expected: asRead(replaced),
                    },
                    {
                        priceListId: listA1,
                        productVariantId: 'T_1',
                        minQuantity: 6,
                        expected: asRead(removed),
                    },
                ],
            });
            expect(result.failures.map(f => [f.kind, f.index, f.code])).toEqual([
                ['UPSERT', 0, 'ENTRY_MISSING'],
                ['REMOVAL', 0, 'ENTRY_REPLACED'],
                ['REMOVAL', 1, 'ENTRY_MISSING'],
            ]);
            const after = await cells(listA1);
            expect(after.has('T_1:4')).toBe(false);
            expect(after.has('T_1:6')).toBe(false);
            expect(after.get('T_1:5')).toMatchObject({ id: recreated.id, price: 720 });
            await flushEvents();
        });

        it('rejects incomplete expectations and changes which repeat an entry', async () => {
            await asStoreAAdmin();
            const entry = (await cells(listA1)).get('T_1:5')!;
            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 30),
                        expected: { exists: true, id: entry.id },
                    },
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 31),
                        expected: { exists: false, id: entry.id },
                    },
                    { priceListId: listA1, entry: fixed('T_1', 1, 5), expected: asRead(entry) },
                    // The default minQuantity is 1, so these are the same entry
                    {
                        priceListId: listA2,
                        entry: { ...fixed('T_4', 1), minQuantity: undefined },
                        expected: absent,
                    },
                    { priceListId: listA2, entry: fixed('T_4', 2, 1), expected: absent },
                    // Another tier of the same variant is another entry
                    { priceListId: listA2, entry: fixed('T_4', 3, 70), expected: absent },
                    // An existing entry's type and the value which the type uses must be given
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 33),
                        expected: { ...asRead(entry), type: null },
                    },
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 34),
                        expected: { ...asRead(entry), price: null },
                    },
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 35),
                        expected: { ...asRead(entry), percentage: 5 },
                    },
                    {
                        priceListId: listA1,
                        entry: fixed('T_1', 1, 36),
                        expected: { exists: false, price: 1 },
                    },
                ],
                removals: [
                    { priceListId: listA1, productVariantId: 'T_1', minQuantity: 5, expected: asRead(entry) },
                    { priceListId: listA1, productVariantId: 'T_1', minQuantity: 32, expected: absent },
                    { priceListId: listA1, productVariantId: 'T_1', minQuantity: 0, expected: asRead(entry) },
                ],
            });
            expect(result.failures.map(f => [f.kind, f.index, f.code])).toEqual([
                ['UPSERT', 0, 'INVALID_EXPECTATION'],
                ['UPSERT', 1, 'INVALID_EXPECTATION'],
                ['UPSERT', 4, 'DUPLICATE_CHANGE'],
                ['UPSERT', 6, 'INVALID_EXPECTATION'],
                ['UPSERT', 7, 'INVALID_EXPECTATION'],
                ['UPSERT', 8, 'INVALID_EXPECTATION'],
                ['UPSERT', 9, 'INVALID_EXPECTATION'],
                ['REMOVAL', 0, 'DUPLICATE_CHANGE'],
                ['REMOVAL', 1, 'INVALID_EXPECTATION'],
                ['REMOVAL', 2, 'INVALID_ENTRY'],
            ]);
            expect(result.saved).toBe(false);
        });

        it('rejects invalid amounts and quantities', async () => {
            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    { priceListId: listA1, entry: fixed('T_1', -1, 40), expected: absent },
                    { priceListId: listA1, entry: fixed('T_1', 10.5, 41), expected: absent },
                    { priceListId: listA1, entry: percentageOff('T_1', 101, 42), expected: absent },
                    { priceListId: listA1, entry: fixed('T_1', 1, 0), expected: absent },
                    { priceListId: storeABaseId, entry: percentageOff('T_1', 5, 43), expected: absent },
                ],
            });
            expect(result.failures.map(f => [f.index, f.code, f.message])).toEqual([
                [0, 'INVALID_ENTRY', 'A FIXED_PRICE entry needs a price of 0 or more, and no percentage'],
                [1, 'INVALID_ENTRY', 'A FIXED_PRICE entry needs a price of 0 or more, and no percentage'],
                [
                    2,
                    'INVALID_ENTRY',
                    'A PERCENTAGE_DISCOUNT entry needs a percentage above 0 and at most 100, and no price',
                ],
                [3, 'INVALID_ENTRY', "An entry's minQuantity must be a positive integer"],
                [4, 'INVALID_ENTRY', 'A base or global price list has no PERCENTAGE_DISCOUNT entries'],
            ]);
        });
    });

    describe('access', () => {
        it('rejects the whole request for a list of another Store, as for a list which does not exist', async () => {
            await asStoreAAdmin();
            const before = await cells(listA1);
            const attempt = (priceListId: string) =>
                save({
                    upserts: [
                        { priceListId: listA1, entry: fixed('T_1', 1, 80), expected: absent },
                        { priceListId, entry: fixed('T_1', 1, 80), expected: absent },
                    ],
                });
            await asStoreAAdmin();
            const otherStore = await attempt(listB).catch((e: Error) => e.message);
            await asStoreAAdmin();
            const missing = await attempt('T_99999').catch((e: Error) => e.message);
            expect(otherStore).toMatch(/No PriceList with the id "\d+" could be found/);
            expect(missing).toMatch(/No PriceList with the id "\d+" could be found/);
            await asStoreAAdmin();
            await expect(
                validate({ upserts: [{ priceListId: listB, entry: fixed('T_1', 1), expected: absent }] }),
            ).rejects.toThrow('No PriceList with the id');
            expect(await cells(listA1)).toEqual(before);
        });

        it('rejects a Seller list for a Store administrator, and a Store list for a Seller administrator', async () => {
            await asStoreAAdmin();
            await expect(
                save({ upserts: [{ priceListId: sellerList, entry: fixed('T_1', 1), expected: absent }] }),
            ).rejects.toThrow();
            await asSellerAdmin();
            await expect(
                save({ upserts: [{ priceListId: listA1, entry: fixed('T_1', 1, 81), expected: absent }] }),
            ).rejects.toThrow();
            expect((await cells(listA1)).has('T_1:81')).toBe(false);
        });

        it('lets a Seller administrator change its own list, only for variants which the Seller may price', async () => {
            await asSellerAdmin();
            const denied = await save({
                upserts: [
                    { priceListId: sellerList, entry: fixed('T_1', 850), expected: absent },
                    { priceListId: sellerList, entry: fixed(storeAVariantId, 860), expected: absent },
                ],
            });
            expect(denied.failures.map(f => [f.index, f.code])).toEqual([[1, 'VARIANT_NOT_ALLOWED']]);

            await asSellerAdmin();
            const saved = await save({
                upserts: [{ priceListId: sellerList, entry: fixed('T_1', 850), expected: absent }],
            });
            expect(saved.saved).toBe(true);
            await flushEvents();
        });

        it('rejects variants of another Store, deleted variants and unknown variants', async () => {
            await asStoreAAdmin();
            const result = await save({
                upserts: [
                    { priceListId: listA1, entry: fixed(storeBVariantId, 1), expected: absent },
                    { priceListId: listA1, entry: fixed(deletedVariantId, 1), expected: absent },
                    { priceListId: listA1, entry: fixed('T_999', 1), expected: absent },
                ],
            });
            expect(result.failures.map(f => [f.index, f.code])).toEqual([
                [0, 'VARIANT_NOT_ALLOWED'],
                [1, 'VARIANT_NOT_ALLOWED'],
                [2, 'VARIANT_NOT_ALLOWED'],
            ]);
        });

        it('rejects more than 50 changes', async () => {
            await asStoreAAdmin();
            const upserts = Array.from({ length: 51 }, (_, i) => ({
                priceListId: listA1,
                entry: fixed('T_1', 1, 100 + i),
                expected: absent,
            }));
            await expect(save({ upserts })).rejects.toThrow('Cannot take more than 50');
            await asStoreAAdmin();
            await expect(validate({ upserts })).rejects.toThrow('Cannot take more than 50');
        });
    });

    describe('failure after the writes', () => {
        it('rolls back every write and delivers no event when a blocking handler fails', async () => {
            await flushEvents();
            const beforeA1 = await cells(listA1);
            const beforeA2 = await cells(listA2);
            await asStoreAAdmin();
            await expect(
                save({
                    upserts: [
                        { priceListId: listA1, entry: fixed('T_2', 900, 90), expected: absent },
                        {
                            priceListId: listA2,
                            entry: fixed('T_2', LATE_FAILURE_PRICE, 90),
                            expected: absent,
                        },
                    ],
                    removals: [
                        {
                            priceListId: listA1,
                            productVariantId: 'T_4',
                            expected: asRead(beforeA1.get('T_4:1')!),
                        },
                    ],
                }),
            ).rejects.toThrow('A blocking handler failed after the writes');

            expect(await cells(listA1)).toEqual(beforeA1);
            expect(await cells(listA2)).toEqual(beforeA2);
            await wait(200);
            expect(events).toEqual([]);
        });
    });

    describe('concurrent writers', () => {
        it('saves exactly one of two concurrent additions to the same cell', async () => {
            await asStoreAAdmin();
            const attempt = (price: number, otherQuantity: number) =>
                save({
                    upserts: [
                        { priceListId: listA2, entry: fixed('T_1', price, otherQuantity), expected: absent },
                        { priceListId: listA1, entry: fixed('T_1', price, 200), expected: absent },
                    ],
                });
            const results = await Promise.all([attempt(1001, 201), attempt(1002, 202)]);

            const winners = results.filter(r => r.saved);
            const losers = results.filter(r => !r.saved);
            expect(winners).toHaveLength(1);
            expect(losers).toHaveLength(1);
            expect(losers[0].failures).toEqual([expect.objectContaining({ index: 1, code: 'ENTRY_EXISTS' })]);
            const winningPrice = winners[0].entries[0].price;
            const a1 = await cells(listA1);
            const a2 = await cells(listA2);
            expect(a1.get('T_1:200')?.price).toBe(winningPrice);
            expect(a2.has(`T_1:${winningPrice === 1001 ? 201 : 202}`)).toBe(true);
            expect(a2.has(`T_1:${winningPrice === 1001 ? 202 : 201}`)).toBe(false);
            await flushEvents();
        });

        it.skipIf(!locksRows)(
            'replaces an entry which a concurrent writer created, for a change which states no entry',
            async () => {
                await flushEvents();
                const connection = server.app.get(TransactionalConnection).rawConnection;
                const queryRunner = connection.createQueryRunner();
                await queryRunner.startTransaction('READ COMMITTED');
                let settled = false;
                let pending: ReturnType<typeof save> | undefined;
                try {
                    await queryRunner.manager.insert(PriceListEntry, {
                        priceListId: dbId(listA1),
                        productVariantId: dbId('T_2'),
                        minQuantity: 240,
                        type: 'FIXED_PRICE' as any,
                        price: 1400,
                        percentage: null,
                    });
                    await asStoreAAdmin();
                    pending = save({
                        upserts: [{ priceListId: listA1, entry: fixed('T_2', 1410, 240) }],
                    });
                    pending.finally(() => (settled = true)).catch(() => undefined);
                    await wait(500);
                    // The save waits for the uncommitted entry. On Postgres it waits at its insert,
                    // which then conflicts, so the save runs again and updates the entry. On MySQL
                    // and MariaDB it waits at its locking read, which then finds the entry.
                    expect(settled).toBe(false);
                    await queryRunner.commitTransaction();
                } finally {
                    if (queryRunner.isTransactionActive) {
                        await queryRunner.rollbackTransaction();
                    }
                    await queryRunner.release();
                }
                const result = await pending;
                expect(result).toMatchObject({ saved: true, failures: [], entries: [{ price: 1410 }] });
                expect((await cells(listA1)).get('T_2:240')?.price).toBe(1410);
                await flushEvents();
            },
        );

        it.skipIf(!locksRows)(
            'waits for a concurrent creator of the same cell, then saves nothing',
            async () => {
                await flushEvents();
                const connection = server.app.get(TransactionalConnection).rawConnection;
                const queryRunner = connection.createQueryRunner();
                await queryRunner.startTransaction('READ COMMITTED');
                let settled = false;
                let pending: ReturnType<typeof save> | undefined;
                try {
                    await queryRunner.manager.insert(PriceListEntry, {
                        priceListId: dbId(listA1),
                        productVariantId: dbId('T_2'),
                        minQuantity: 220,
                        type: 'FIXED_PRICE' as any,
                        price: 1200,
                        percentage: null,
                    });
                    await asStoreAAdmin();
                    pending = save({
                        upserts: [
                            // Inserted first, so that the rollback has a write to undo
                            { priceListId: listA2, entry: fixed('T_2', 1210, 220), expected: absent },
                            { priceListId: listA1, entry: fixed('T_2', 1220, 220), expected: absent },
                        ],
                    });
                    pending.finally(() => (settled = true)).catch(() => undefined);
                    await wait(500);
                    // The save waits for the uncommitted entry: on Postgres at its insert, on
                    // MySQL and MariaDB at its locking read
                    expect(settled).toBe(false);
                    await queryRunner.commitTransaction();
                } finally {
                    if (queryRunner.isTransactionActive) {
                        await queryRunner.rollbackTransaction();
                    }
                    await queryRunner.release();
                }
                const result = await pending;
                expect(result).toMatchObject({
                    saved: false,
                    entries: [],
                    failures: [{ index: 1, code: 'ENTRY_EXISTS' }],
                });
                expect((await cells(listA1)).get('T_2:220')?.price).toBe(1200);
                expect((await cells(listA2)).has('T_2:220')).toBe(false);
                await wait(200);
                expect(events).toEqual([]);
            },
        );

        it.skipIf(!locksRows)(
            'waits for a concurrent single-list edit of an entry, then rejects the change which did not read it',
            async () => {
                await asSuperAdminIn(STORE_A_TOKEN);
                const [read] = await upsert(listA1, [fixed('T_2', 1300, 230)]);
                await flushEvents();
                const connection = server.app.get(TransactionalConnection).rawConnection;
                const queryRunner = connection.createQueryRunner();
                await queryRunner.startTransaction('READ COMMITTED');
                let settled = false;
                let pending: ReturnType<typeof save> | undefined;
                try {
                    // Another writer's upsert of the entry, in a transaction which is still open
                    await queryRunner.manager.upsert(
                        PriceListEntry,
                        {
                            priceListId: dbId(listA1),
                            productVariantId: dbId('T_2'),
                            minQuantity: 230,
                            type: 'FIXED_PRICE' as any,
                            price: 1310,
                            percentage: null,
                            updatedAt: new Date(new Date(read.updatedAt).getTime() + 1000),
                        },
                        ['priceListId', 'productVariantId', 'minQuantity'],
                    );
                    await asStoreAAdmin();
                    pending = save({
                        upserts: [
                            { priceListId: listA2, entry: fixed('T_2', 1320, 230), expected: absent },
                            { priceListId: listA1, entry: fixed('T_2', 1330, 230), expected: asRead(read) },
                        ],
                    });
                    pending.finally(() => (settled = true)).catch(() => undefined);
                    await wait(500);
                    // The save waits for the row lock of the uncommitted edit, rather than check
                    // the entry as it was before and then overwrite the edit
                    expect(settled).toBe(false);
                    await queryRunner.commitTransaction();
                } finally {
                    if (queryRunner.isTransactionActive) {
                        await queryRunner.rollbackTransaction();
                    }
                    await queryRunner.release();
                }
                const result = await pending;
                expect(result.failures.map(f => [f.index, f.code])).toEqual([[1, 'ENTRY_CHANGED']]);
                expect((await cells(listA1)).get('T_2:230')?.price).toBe(1310);
                expect((await cells(listA2)).has('T_2:230')).toBe(false);
            },
        );
    });
});
