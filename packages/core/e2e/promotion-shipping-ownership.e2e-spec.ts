/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { ID, mergeConfig, Order, Promotion, ShippingMethod, TransactionalConnection } from '@vendure/core';
import { migratePromotionAndShippingOwners } from '@vendure/core/upgrade';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadFixture, v3ChannelFixtures } from './fixtures/v3-channels';
import {
    addV3ChannelRow,
    V3ChannelEntity,
    V3PromotionChannel,
    V3ShippingMethodChannel,
    withV3ChannelTables,
    writeV3ChannelOfStore,
    writeV3DefaultChannel,
} from './fixtures/v3-channels/v3-channel-tables';
import { graphql } from './graphql/graphql-admin';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { storeScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';
/**
 * Promotions and ShippingMethods are owned by a Store or a Seller, never globally.
 */

const STORE_B_TOKEN = 'owner-store-b';
const STORE_C_TOKEN = 'owner-store-c';

const PROMOTION_FIELDS = `id name owner { kind storeId sellerId }`;
const METHOD_FIELDS = `id code availableToSellers owner { kind storeId sellerId }`;

const CREATE_PROMOTION = gql`
    mutation ($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion { ${PROMOTION_FIELDS} }
        }
    }
`;
const UPDATE_PROMOTION = gql`
    mutation ($input: UpdatePromotionInput!) {
        updatePromotion(input: $input) {
            ... on Promotion { ${PROMOTION_FIELDS} }
        }
    }
`;
const DELETE_PROMOTION = graphql(`
    mutation ($id: ID!) {
        deletePromotion(id: $id) {
            result
        }
    }
`);
const PROMOTIONS = gql`
    query {
        promotions {
            items { ${PROMOTION_FIELDS} }
        }
    }
`;
const CREATE_METHOD = gql`
    mutation ($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) { ${METHOD_FIELDS} }
    }
`;
const UPDATE_METHOD = gql`
    mutation ($input: UpdateShippingMethodInput!) {
        updateShippingMethod(input: $input) { ${METHOD_FIELDS} }
    }
`;
const METHODS = gql`
    query {
        shippingMethods {
            items { ${METHOD_FIELDS} }
        }
    }
`;

function promotionInput(name: string, extra: Record<string, unknown> = {}) {
    return {
        enabled: true,
        couponCode: name.toUpperCase(),
        conditions: [],
        actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
        translations: [{ languageCode: LanguageCode.en, name }],
        ...extra,
    };
}

function methodInput(code: string, extra: Record<string, unknown> = {}) {
    return {
        code,
        fulfillmentHandler: 'manual-fulfillment',
        checker: {
            code: 'default-shipping-eligibility-checker',
            arguments: [{ name: 'orderMinimum', value: '0' }],
        },
        calculator: {
            code: 'default-shipping-calculator',
            arguments: [
                { name: 'rate', value: '500' },
                { name: 'includesTax', value: 'auto' },
                { name: 'taxRate', value: '0' },
            ],
        },
        translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
        ...extra,
    };
}

describe('Promotion and ShippingMethod owners', () => {
    const noteField = { name: 'note', type: 'string' as const };
    const { server, adminClient, shopClient } = createTestEnvironment(
        withV3ChannelTables(
            mergeConfig(testConfig(), {
                customFields: { Promotion: [noteField], ShippingMethod: [noteField] },
            }),
        ),
    );
    let defaultStoreId: string;
    let storeBId: string;
    let sellerId: string;
    let defaultPromotionId: string;
    let defaultMethodId: string;

    /** Creates a Store in a global context */
    async function addStore(code: string, token: string): Promise<string> {
        const previousToken = adminClient.getSalesChannelToken();
        adminClient.setSalesChannelToken(null);
        try {
            const { storeId } = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            return storeId;
        } finally {
            adminClient.setSalesChannelToken(previousToken);
        }
    }

    /** `null` is a global context, which names no Store */
    function asSuperAdminIn(token: string | null) {
        adminClient.setSalesChannelToken(token);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        defaultStoreId = activeScope.store.id;
        // Stores, Sellers, global Roles and Administrators are created in a global context
        adminClient.setSalesChannelToken(null);
        storeBId = await addStore('owner-b', STORE_B_TOKEN);
        const { createSeller } = await adminClient.query(gql`
            mutation {
                createSeller(input: { name: "Acme" }) {
                    id
                }
            }
        `);
        sellerId = createSeller.id;
        const { createRole } = await adminClient.query(gql`
            mutation {
                createRole(
                    input: {
                        code: "store-marketing"
                        description: "Store marketing"
                        permissions: [
                            ${Permission.ReadPromotion}
                            ${Permission.CreatePromotion}
                            ${Permission.UpdatePromotion}
                            ${Permission.DeletePromotion}
                            ${Permission.ReadShippingMethod}
                            ${Permission.CreateShippingMethod}
                            ${Permission.UpdateShippingMethod}
                            ${Permission.DeleteShippingMethod}
                        ]
                    }
                ) {
                    id
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: 'Bee',
                    lastName: 'Admin',
                    emailAddress: 'bee@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeBId) }],
                },
            },
        );
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('gives a new row to the context Store', async () => {
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('home'),
        });
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('home'),
        });
        defaultPromotionId = createPromotion.id;
        defaultMethodId = createShippingMethod.id;
        expect(createPromotion.owner.storeId).toBe(defaultStoreId);
        expect(createShippingMethod.availableToSellers).toBe(false);

        asSuperAdminIn(STORE_B_TOKEN);
        const { createPromotion: ofB } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('bee'),
        });
        expect(ofB.owner).toEqual({ kind: 'STORE', storeId: storeBId, sellerId: null });

        // A global context reads every Store's rows
        asSuperAdminIn(null);
        const { promotions } = await adminClient.query(PROMOTIONS);
        expect(
            promotions.items
                .map((p: any) => p.name as string)
                .sort((a: string, b: string) => a.localeCompare(b)),
        ).toEqual(['bee', 'home']);
    });

    it('refuses a global owner', async () => {
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const input = { owner: { kind: 'GLOBAL' } };
        await expect(
            adminClient.query(CREATE_PROMOTION, { input: promotionInput('global', input) }),
        ).rejects.toThrow('This entity cannot be owned globally');
        await expect(
            adminClient.query(CREATE_METHOD, { input: methodInput('global', input) }),
        ).rejects.toThrow('This entity cannot be owned globally');
    });

    it('lets a global admin create rows which a Seller owns', async () => {
        asSuperAdminIn(null);
        const owner = { kind: 'SELLER', sellerId };
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('acme', { owner }),
        });
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('acme', { owner }),
        });
        expect(createPromotion.owner).toEqual({ kind: 'SELLER', storeId: null, sellerId });
        expect(createShippingMethod.owner.sellerId).toBe(sellerId);

        const { updateShippingMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id: createShippingMethod.id, code: 'acme-2', translations: [] },
        });
        expect(updateShippingMethod.code).toBe('acme-2');
    });

    it("does not let a Store admin edit another Store's rows", async () => {
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.asUserWithCredentials('bee@test.com', 'test');
        asSuperAdminIn(STORE_B_TOKEN);
        // Store B reads the rows of its own Store only
        const promotionNotFound = 'No Promotion with the id';
        await expect(
            adminClient.query(UPDATE_PROMOTION, { input: { id: defaultPromotionId, enabled: false } }),
        ).rejects.toThrow(promotionNotFound);
        await expect(adminClient.query(DELETE_PROMOTION, { id: defaultPromotionId })).rejects.toThrow(
            promotionNotFound,
        );
        await expect(
            adminClient.query(UPDATE_METHOD, {
                input: { id: defaultMethodId, code: 'taken', translations: [] },
            }),
        ).rejects.toThrow('No ShippingMethod with the id');
        const forbidden = 'You are not currently authorized to perform this action';
        // Nor give a row of its own to another Store
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('mine'),
        });
        await expect(
            adminClient.query(UPDATE_PROMOTION, {
                input: { id: createPromotion.id, owner: { kind: 'STORE', storeId: defaultStoreId } },
            }),
        ).rejects.toThrow(forbidden);
        await adminClient.asSuperAdmin();
    });

    it('moves a ShippingMethod with its owner', async () => {
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('moving', { availableToSellers: true }),
        });
        expect(createShippingMethod.availableToSellers).toBe(true);
        const id = createShippingMethod.id;
        // A global context reads the method in every Store it moves to
        asSuperAdminIn(null);
        const { updateShippingMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id, owner: { kind: 'STORE', storeId: storeBId }, translations: [] },
        });
        expect(updateShippingMethod.owner.storeId).toBe(storeBId);
        const toSeller = { id, owner: { kind: 'SELLER', sellerId }, translations: [] };
        const refused = 'A Seller-owned ShippingMethod cannot be available to Sellers';
        await expect(adminClient.query(UPDATE_METHOD, { input: toSeller })).rejects.toThrow(refused);
        await expect(
            adminClient.query(CREATE_METHOD, {
                input: methodInput('refused', { owner: toSeller.owner, availableToSellers: true }),
            }),
        ).rejects.toThrow(refused);
        await adminClient.query(UPDATE_METHOD, { input: { ...toSeller, availableToSellers: false } });
        const { shippingMethods } = await adminClient.query(METHODS);
        expect(shippingMethods.items.map((m: any) => m.code)).toContain('moving');
    });

    it('deletes a Store which owns only deleted rows', async () => {
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const storeCId = await addStore('owner-c', STORE_C_TOKEN);
        asSuperAdminIn(STORE_C_TOKEN);
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('gone'),
        });
        await adminClient.query(DELETE_PROMOTION, { id: createPromotion.id });
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { deleteStore } = await adminClient.query(gql`
            mutation {
                deleteStore(id: "${storeCId}") {
                    result
                    message
                }
            }
        `);
        expect(deleteStore).toEqual({ result: 'DELETED', message: null });
        const deleted = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Promotion)
            .findOneByOrFail({ id: createPromotion.id.replace('T_', '') });
        expect(`T_${String(deleted.ownerStoreId)}`).toBe(defaultStoreId);
    });

    it('migrates rows outside the default Store or in none, and moves the carts of a copy', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const raw = (id: string) => id.replace('T_', '');
        const defaultId = raw(defaultStoreId);
        const bId = raw(storeBId);
        // The v3 Channels of the default Store and Store B, which the migration reads
        await writeV3DefaultChannel(server);
        await writeV3ChannelOfStore(connection.manager, storeBId);
        asSuperAdminIn(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await listProductsInStores(adminClient, ['T_1'], [storeBId]);
        const create = async (name: string) => {
            const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
                input: promotionInput(name, { customFields: { note: `${name} note` } }),
            });
            return raw(createPromotion.id);
        };
        const onlyB = await create('onlyb');
        const orphan = await create('orphan');
        const shared = await create('shared');
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('shared-method', { customFields: { note: 'method note' } }),
        });
        const methodId = raw(createShippingMethod.id);

        // The v3 shape: no owner, and the Channels of each case
        const setV3 = async (entity: typeof Promotion | typeof ShippingMethod, id: string, ids: string[]) => {
            await connection
                .getRepository<Promotion | ShippingMethod>(entity)
                .update(id, { ownerStoreId: null });
            await (entity === Promotion
                ? connection.getRepository(V3PromotionChannel).delete({ promotionId: id })
                : connection.getRepository(V3ShippingMethodChannel).delete({ shippingMethodId: id }));
            for (const channelId of ids) {
                await addV3ChannelRow(connection, entity, id, channelId);
            }
        };
        await setV3(Promotion, onlyB, [bId]);
        await setV3(Promotion, orphan, []);
        await setV3(Promotion, shared, [defaultId, bId]);
        // A cart uses a ShippingMethod of its own Store only, so Store B owns the method while
        // its cart picks it, and the method takes its v3 shape after that
        await connection.getRepository(ShippingMethod).update(methodId, { ownerStoreId: bId });

        shopClient.setSalesChannelToken(STORE_B_TOKEN);
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(gql`
            mutation {
                setOrderShippingAddress(input: { streetLine1: "1 Test Street", countryCode: "GB" }) {
                    ... on Order {
                        id
                    }
                }
            }
        `);
        await shopClient.query(gql`
            mutation {
                setOrderShippingMethod(shippingMethods: [{ shippingMethodId: "T_${methodId}" }]) {
                    ... on Order {
                        id
                    }
                }
            }
        `);
        const cartMethodIds = async () => {
            const orders = await connection.getRepository(Order).find({
                where: { active: true, storeId: bId },
                relations: { shippingLines: true },
            });
            return orders.flatMap(o => o.shippingLines.map(l => String(l.shippingMethodId)));
        };
        expect(await cartMethodIds()).toEqual([methodId]);
        await setV3(ShippingMethod, methodId, [defaultId, bId]);

        const queryRunner = connection.createQueryRunner();
        const result = await migratePromotionAndShippingOwners(queryRunner);
        await queryRunner.release();

        const load = async (entity: typeof Promotion | typeof ShippingMethod, id: unknown) => {
            const row = await connection.getRepository<Promotion | ShippingMethod>(entity).findOneOrFail({
                where: { id: id as string },
            });
            return {
                owner: String(row.ownerStoreId),
                channels: await v3ChannelIdsOf(connection, entity, row.id),
                translations: row.translations.map(t => `${t.languageCode} ${t.name}`),
                note: (row.customFields as { note?: string }).note,
            };
        };
        expect(await load(Promotion, onlyB)).toMatchObject({ owner: bId, channels: [bId] });
        expect(await load(Promotion, orphan)).toMatchObject({ owner: defaultId, channels: [] });

        expect(result.promotions.copies.map(c => c.code)).toEqual(['SHARED']);
        expect(result.shippingMethods.copies.map(c => c.code)).toEqual(['shared-method']);
        const [promotionCopy] = result.promotions.copies;
        const [methodCopy] = result.shippingMethods.copies;
        expect(await load(Promotion, promotionCopy.copyId)).toEqual({
            owner: bId,
            channels: [bId],
            translations: ['en shared'],
            note: 'shared note',
        });
        expect(await load(ShippingMethod, methodCopy.copyId)).toEqual({
            owner: bId,
            channels: [bId],
            translations: ['en shared-method'],
            note: 'method note',
        });
        expect(await cartMethodIds()).toEqual([String(methodCopy.copyId)]);
    });
});

describe('migratePromotionAndShippingOwners()', () => {
    // The multivendor fixture needs a plugin
    describe.each(v3ChannelFixtures)('$name', fixture => {
        it(
            'gives each Store its own rows, offering what its Channel had',
            async () => {
                const loaded = await loadFixture(
                    { ...fixture, name: `${fixture.name}_owners` },
                    testConfig(),
                );
                const connection = loaded.server.app.get(TransactionalConnection).rawConnection;
                const queryRunner = connection.createQueryRunner();
                // Each row with the ids of its Channels in the v3 tables
                const read = async () => {
                    const promotions = await connection.getRepository(Promotion).find();
                    const methods = await connection.getRepository(ShippingMethod).find();
                    return [
                        ...(await Promise.all(
                            promotions.map(async p => ({
                                row: p,
                                name: `promotion ${p.couponCode}`,
                                channelIds: await v3ChannelIdsOf(connection, Promotion, p.id),
                            })),
                        )),
                        ...(await Promise.all(
                            methods.map(async m => ({
                                row: m,
                                name: `method ${m.code}`,
                                channelIds: await v3ChannelIdsOf(connection, ShippingMethod, m.id),
                            })),
                        )),
                    ];
                };
                const offered = async () => {
                    const channels = await connection.getRepository(V3ChannelEntity).find();
                    const codeOfChannel = new Map(channels.map(c => [String(c.id), c.code]));
                    return (await read())
                        .flatMap(({ channelIds, name }) =>
                            channelIds.map(id => `${codeOfChannel.get(id) ?? id}: ${name}`),
                        )
                        .sort((a, b) => a.localeCompare(b));
                };
                try {
                    const before = await offered();

                    const result = await migratePromotionAndShippingOwners(queryRunner);

                    // Each row is offered by its owner only, and each Store offers what it did
                    for (const { row, channelIds } of await read()) {
                        expect(channelIds).toEqual([String(row.ownerStoreId)]);
                    }
                    expect(await offered()).toEqual(before);
                    const rows = await read();
                    const codeOf = (kind: string, id: unknown) =>
                        rows.find(r => r.name.startsWith(kind) && String(r.row.id) === String(id))?.name;
                    for (const copy of result.promotions.copies) {
                        expect(codeOf('promotion', copy.copyId)).toBe(`promotion ${copy.code}`);
                        expect(codeOf('promotion', copy.originalId)).toBe(`promotion ${copy.code}`);
                    }
                    for (const copy of result.shippingMethods.copies) {
                        expect(codeOf('method', copy.copyId)).toBe(`method ${copy.code}`);
                        expect(codeOf('method', copy.originalId)).toBe(`method ${copy.code}`);
                    }
                    expect(await migratePromotionAndShippingOwners(queryRunner)).toEqual({
                        promotions: { migrated: 0, copies: [] },
                        shippingMethods: { migrated: 0, copies: [] },
                    });
                } finally {
                    await queryRunner.release();
                    await loaded.server.destroy();
                }
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });
});

/** The ids of the Channels of a Promotion or ShippingMethod in its v3 table, sorted */
async function v3ChannelIdsOf(
    connection: DataSource,
    entity: typeof Promotion | typeof ShippingMethod,
    id: ID,
): Promise<string[]> {
    const rows =
        entity === Promotion
            ? await connection.getRepository(V3PromotionChannel).findBy({ promotionId: id })
            : await connection.getRepository(V3ShippingMethodChannel).findBy({ shippingMethodId: id });
    return rows.map(r => String(r.channelId)).sort((a, b) => Number(a) - Number(b));
}
