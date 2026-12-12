/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    mergeConfig,
    migratePromotionAndShippingOwners,
    Order,
    Promotion,
    ShippingMethod,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadFixture, v3ChannelFixtures } from './fixtures/v3-channels';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { storeScope } from './utils/role-scope';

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
const DELETE_PROMOTION = gql`
    mutation ($id: ID!) {
        deletePromotion(id: $id) {
            result
        }
    }
`;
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
        mergeConfig(testConfig(), { customFields: { Promotion: [noteField], ShippingMethod: [noteField] } }),
    );
    let defaultStoreId: string;
    let storeBId: string;
    let sellerId: string;
    let defaultPromotionId: string;
    let defaultMethodId: string;

    async function addStore(code: string, token: string): Promise<string> {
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
    }

    async function channelIdsOf(entity: typeof Promotion | typeof ShippingMethod, id: string) {
        const row = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(entity)
            .findOneOrFail({ where: { id: id.replace('T_', '') }, relations: { channels: true } });
        return (row.channels as Array<{ id: unknown }>)
            .map(c => `T_${String(c.id)}`)
            .sort((a, b) => a.localeCompare(b));
    }

    function asSuperAdminIn(token: string) {
        adminClient.setChannelToken(token);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('gives a new row to the context Store, assigned to its Channel only', async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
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
        expect(await channelIdsOf(Promotion, ofB.id)).toEqual([storeBId]);

        // A global context reads every Store's rows
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const { promotions } = await adminClient.query(PROMOTIONS);
        expect(promotions.items.map((p: any) => p.name as string).sort((a, b) => a.localeCompare(b))).toEqual(
            ['bee', 'home'],
        );
    });

    it('refuses a global owner', async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const input = { owner: { kind: 'GLOBAL' } };
        await expect(
            adminClient.query(CREATE_PROMOTION, { input: promotionInput('global', input) }),
        ).rejects.toThrow('This entity cannot be owned globally');
        await expect(
            adminClient.query(CREATE_METHOD, { input: methodInput('global', input) }),
        ).rejects.toThrow('This entity cannot be owned globally');
    });

    it('lets a global admin create rows which a Seller owns, assigned to no Channel', async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const owner = { kind: 'SELLER', sellerId };
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('acme', { owner }),
        });
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('acme', { owner }),
        });
        expect(createPromotion.owner).toEqual({ kind: 'SELLER', storeId: null, sellerId });
        expect(createShippingMethod.owner.sellerId).toBe(sellerId);
        expect(await channelIdsOf(Promotion, createPromotion.id)).toEqual([]);
        expect(await channelIdsOf(ShippingMethod, createShippingMethod.id)).toEqual([]);

        const { updateShippingMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id: createShippingMethod.id, code: 'acme-2', translations: [] },
        });
        expect(updateShippingMethod.code).toBe('acme-2');
    });

    it("does not let a Store admin edit another Store's rows", async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(gql`
            mutation {
                assignPromotionsToChannel(
                    input: { channelId: "${storeBId}", promotionIds: ["${defaultPromotionId}"] }
                ) {
                    id
                }
                assignShippingMethodsToChannel(
                    input: { channelId: "${storeBId}", shippingMethodIds: ["${defaultMethodId}"] }
                ) {
                    id
                }
            }
        `);
        await adminClient.asUserWithCredentials('bee@test.com', 'test');
        asSuperAdminIn(STORE_B_TOKEN);
        // The assignments give Store B no access: it reads the rows of its own Store only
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

    it('moves the Channel assignment with the owner', async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createShippingMethod } = await adminClient.query(CREATE_METHOD, {
            input: methodInput('moving', { availableToSellers: true }),
        });
        expect(createShippingMethod.availableToSellers).toBe(true);
        const id = createShippingMethod.id;
        const { updateShippingMethod } = await adminClient.query(UPDATE_METHOD, {
            input: { id, owner: { kind: 'STORE', storeId: storeBId }, translations: [] },
        });
        expect(updateShippingMethod.owner.storeId).toBe(storeBId);
        expect(await channelIdsOf(ShippingMethod, id)).toEqual([storeBId]);
        const toSeller = { id, owner: { kind: 'SELLER', sellerId }, translations: [] };
        const refused = 'A Seller-owned ShippingMethod cannot be available to Sellers';
        await expect(adminClient.query(UPDATE_METHOD, { input: toSeller })).rejects.toThrow(refused);
        await expect(
            adminClient.query(CREATE_METHOD, {
                input: methodInput('refused', { owner: toSeller.owner, availableToSellers: true }),
            }),
        ).rejects.toThrow(refused);
        await adminClient.query(UPDATE_METHOD, { input: { ...toSeller, availableToSellers: false } });
        expect(await channelIdsOf(ShippingMethod, id)).toEqual([]);
        await expect(
            adminClient.query(gql`
                mutation {
                    assignShippingMethodsToChannel(
                        input: { channelId: "${storeBId}", shippingMethodIds: ["${id}"] }
                    ) {
                        id
                    }
                }
            `),
        ).rejects.toThrow('A Seller-owned entity cannot be assigned to a Channel');
        const { shippingMethods } = await adminClient.query(METHODS);
        expect(shippingMethods.items.map((m: any) => m.code)).toContain('moving');
    });

    it('deletes a Channel whose Store owns only deleted rows', async () => {
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const channelId = await addStore('owner-c', STORE_C_TOKEN);
        asSuperAdminIn(STORE_C_TOKEN);
        const { createPromotion } = await adminClient.query(CREATE_PROMOTION, {
            input: promotionInput('gone'),
        });
        await adminClient.query(DELETE_PROMOTION, { id: createPromotion.id });
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const { deleteChannel } = await adminClient.query(gql`
            mutation {
                deleteChannel(id: "${channelId}") {
                    result
                    message
                }
            }
        `);
        expect(deleteChannel).toEqual({ result: 'DELETED', message: null });
        const deleted = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Promotion)
            .findOneByOrFail({ id: createPromotion.id.replace('T_', '') });
        expect(`T_${String(deleted.ownerStoreId)}`).toBe(defaultStoreId);
    });

    it('migrates rows outside the default Channel or in none, and moves the carts of a copy', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const raw = (id: string) => id.replace('T_', '');
        const defaultId = raw(defaultStoreId);
        const bId = raw(storeBId);
        asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(gql`
            mutation {
                assignProductsToChannel(input: { channelId: "${storeBId}", productIds: ["T_1"] }) {
                    id
                }
            }
        `);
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
            const repository = connection.getRepository<Promotion | ShippingMethod>(entity);
            await repository.update(id, { ownerStoreId: null });
            const current = await repository.findOneOrFail({ where: { id }, relations: { channels: true } });
            await repository
                .createQueryBuilder()
                .relation('channels')
                .of(id)
                .addAndRemove(
                    ids,
                    current.channels.map(c => c.id),
                );
        };
        await setV3(Promotion, onlyB, [bId]);
        await setV3(Promotion, orphan, []);
        await setV3(Promotion, shared, [defaultId, bId]);
        // A cart uses a ShippingMethod of its own Store only, so Store B owns the method while
        // its cart picks it, and the method takes its v3 shape after that
        await connection.getRepository(ShippingMethod).update(methodId, { ownerStoreId: bId });

        shopClient.setChannelToken(STORE_B_TOKEN);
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
                setOrderShippingMethod(shippingMethodId: ["T_${methodId}"]) {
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
                relations: { channels: true },
            });
            return {
                owner: String(row.ownerStoreId),
                channels: row.channels.map(c => String(c.id)),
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
                const read = async () => {
                    const promotions = await connection
                        .getRepository(Promotion)
                        .find({ relations: { channels: true } });
                    const methods = await connection
                        .getRepository(ShippingMethod)
                        .find({ relations: { channels: true } });
                    return [
                        ...promotions.map(p => ({ row: p, name: `promotion ${p.couponCode}` })),
                        ...methods.map(m => ({ row: m, name: `method ${m.code}` })),
                    ];
                };
                const offered = async () =>
                    (await read())
                        .flatMap(({ row, name }) => row.channels.map(c => `${c.code}: ${name}`))
                        .sort((a, b) => a.localeCompare(b));
                try {
                    const before = await offered();

                    const result = await migratePromotionAndShippingOwners(queryRunner);

                    // Each row is offered by its owner only, and each Store offers what it did
                    for (const { row } of await read()) {
                        expect(row.channels.map(c => c.id)).toEqual([row.ownerStoreId]);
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
