import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    ChannelService,
    ConfigService,
    ID,
    idsAreEqual,
    RequestContextService,
    Role,
    RoleService,
    Seller,
    SellerService,
    Store,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createRoleDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';
import { globalScope, sellerScope, storeScope } from './utils/role-scope';

/**
 * What an Administrator sees of the Channels and Sellers depends on the scopes they hold a
 * permission at, and the grantable scopes of a Role are found without a check per Store.
 */
describe('Scope visibility', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    let storeA: { id: string; token: string };
    let storeB: { id: string; token: string };
    let storeC: { id: string; token: string };
    let sellerOne: string;
    let sellerTwo: string;
    const credentials = { password: 'test' };
    const storeAdmin = { emailAddress: 'visibility-a@test.com', ...credentials };
    const sellerAdmin = { emailAddress: 'visibility-seller@test.com', ...credentials };
    const mixedAdmin = { emailAddress: 'visibility-mixed@test.com', ...credentials };

    async function createTestStore(code: string, sellerId?: string) {
        const { storeId, token } = await createStore(adminClient, {
            code,
            token: `${code}-token`,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
            sellerId,
        });
        return { id: storeId, token };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        sellerOne = (await adminClient.query(CREATE_SELLER, { input: { name: 'Seller one' } })).createSeller
            .id;
        sellerTwo = (await adminClient.query(CREATE_SELLER, { input: { name: 'Seller two' } })).createSeller
            .id;
        storeA = await createTestStore('visibility-a', sellerOne);
        storeB = await createTestStore('visibility-b', sellerTwo);
        storeC = await createTestStore('visibility-c');

        const readerPermissions = [
            Permission.ReadChannel,
            Permission.ReadSeller,
            Permission.ReadOrder,
            Permission.ReadAdministrator,
        ];
        const { createRole: reader } = await adminClient.query(createRoleDocument, {
            input: { code: 'visibility-reader', description: '', permissions: readerPermissions },
        });
        const { createRole: orders } = await adminClient.query(createRoleDocument, {
            input: { code: 'visibility-orders', description: '', permissions: [Permission.ReadOrder] },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...storeAdmin,
                firstName: 'A',
                lastName: 'Admin',
                roleAssignments: [{ roleId: reader.id, scope: storeScope(storeA.id) }],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...sellerAdmin,
                firstName: 'Seller',
                lastName: 'Admin',
                roleAssignments: [{ roleId: reader.id, scope: sellerScope(sellerTwo) }],
            },
        });
        // Holds ReadOrder globally and the reader permissions in Store B only
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...mixedAdmin,
                firstName: 'Mixed',
                lastName: 'Admin',
                roleAssignments: [
                    { roleId: orders.id, scope: globalScope },
                    { roleId: orders.id, scope: storeScope(storeC.id) },
                    { roleId: reader.id, scope: storeScope(storeB.id) },
                ],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function codesOf(query: typeof CHANNELS | typeof MY_CHANNELS) {
        const result: any = await adminClient.query(query as any);
        const list: { items: Array<{ code: string }>; totalItems: number } =
            result.channels ?? result.myChannels;
        return { codes: list.items.map(c => c.code).sort(), totalItems: list.totalItems };
    }

    it('a global Administrator sees every Channel and Seller', async () => {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();

        const { codes } = await codesOf(CHANNELS);
        expect(codes).toEqual(
            expect.arrayContaining(['__default_channel__', 'visibility-a', 'visibility-b', 'visibility-c']),
        );
        const { sellers } = await adminClient.query(SELLERS);
        expect(sellers.items.map(s => s.id)).toEqual(expect.arrayContaining([sellerOne, sellerTwo]));
    });

    it('a Store Administrator sees their Store and its Seller only', async () => {
        adminClient.setChannelToken(storeA.token);
        await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);

        expect(await codesOf(CHANNELS)).toEqual({ codes: ['visibility-a'], totalItems: 1 });
        expect(await codesOf(MY_CHANNELS)).toEqual({ codes: ['visibility-a'], totalItems: 1 });
        // Single-entity channel(id) and seller(id) enforce the same visibility rules
        const { channel: ownChannel } = await adminClient.query(CHANNEL_BY_ID, { id: storeA.id });
        expect(ownChannel?.code).toBe('visibility-a');
        const { channel: otherChannel } = await adminClient.query(CHANNEL_BY_ID, { id: storeB.id });
        expect(otherChannel).toBeNull();
        const { sellers } = await adminClient.query(SELLERS);
        expect(sellers.items.map(s => s.id)).toEqual([sellerOne]);
        expect(sellers.totalItems).toBe(1);
        const { seller: ownSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerOne });
        expect(ownSeller?.id).toBe(sellerOne);
        const { seller: otherSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerTwo });
        expect(otherSeller).toBeNull();
    });

    // A Seller assignment does not authorize a request in a Store yet, so the services are asked
    // with a context of the Administrator, as a plugin would
    it('the services show a Seller Administrator the Seller they hold ReadSeller for, and no Channel', async () => {
        const user = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(User)
            .findOneOrFail({ where: { identifier: sellerAdmin.emailAddress } });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });

        const channels = await server.app
            .get(ChannelService)
            .findAllVisible(ctx, undefined, [Permission.ReadChannel]);
        // ReadChannel does not apply for a Seller, so the Channels of the Seller are not listed
        expect(channels.items).toEqual([]);
        const sellers = await server.app
            .get(SellerService)
            .findAllVisible(ctx, undefined, [Permission.ReadSeller]);
        expect(sellers.items).toHaveLength(1);
        const { entityIdStrategy } = server.app.get(ConfigService).entityOptions;
        expect(idsAreEqual(sellers.items[0].id, entityIdStrategy.decodeId(sellerTwo))).toBe(true);
    });

    // The Channels an Administrator sees in `channels` are those where they hold the permission
    // the query asks for, not every Channel where they hold some permission
    it('holding another permission globally or in a Store does not list its Channels', async () => {
        adminClient.setChannelToken(storeB.token);
        await adminClient.asUserWithCredentials(mixedAdmin.emailAddress, mixedAdmin.password);

        // ReadOrder is held globally and in Store C, ReadChannel and ReadSeller in Store B only
        expect(await codesOf(CHANNELS)).toEqual({ codes: ['visibility-b'], totalItems: 1 });
        const { channel: forbiddenChannel } = await adminClient.query(CHANNEL_BY_ID, { id: storeA.id });
        expect(forbiddenChannel).toBeNull();
        const { sellers } = await adminClient.query(SELLERS);
        expect(sellers.items.map(s => s.id)).toEqual([sellerTwo]);
        const { seller: forbiddenSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerOne });
        expect(forbiddenSeller).toBeNull();
        // The switcher lists every Channel where the Administrator holds any permission, which a
        // global ReadOrder gives them everywhere
        const { codes } = await codesOf(MY_CHANNELS);
        expect(codes).toEqual(expect.arrayContaining(['visibility-b', 'visibility-c']));
    });

    it('myChannels needs no permission on Channels, only a session', async () => {
        const { createRole } = await asSuperAdmin(() =>
            adminClient.query(createRoleDocument, {
                input: { code: 'visibility-bare', description: '', permissions: [Permission.ReadOrder] },
            }),
        );
        await asSuperAdmin(() =>
            adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'visibility-bare@test.com',
                    password: 'test',
                    firstName: 'Bare',
                    lastName: 'Admin',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeC.id) }],
                },
            }),
        );
        adminClient.setChannelToken(storeC.token);
        await adminClient.asUserWithCredentials('visibility-bare@test.com', 'test');

        expect(await codesOf(MY_CHANNELS)).toEqual({ codes: ['visibility-c'], totalItems: 1 });
    });

    it('refuses cross-Store and cross-Seller Seller updates upfront', async () => {
        const { createRole: sellerUpdaterRole } = await asSuperAdmin(() =>
            adminClient.query(createRoleDocument, {
                input: {
                    code: 'visibility-seller-updater',
                    description: '',
                    permissions: [Permission.ReadSeller, Permission.UpdateSeller],
                },
            }),
        );
        await asSuperAdmin(() =>
            adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'seller-updater-a@test.com',
                    password: 'test',
                    firstName: 'Updater',
                    lastName: 'StoreA',
                    roleAssignments: [{ roleId: sellerUpdaterRole.id, scope: storeScope(storeA.id) }],
                },
            }),
        );
        await asSuperAdmin(() =>
            adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'seller-updater-s1@test.com',
                    password: 'test',
                    firstName: 'Updater',
                    lastName: 'Seller1',
                    roleAssignments: [{ roleId: sellerUpdaterRole.id, scope: sellerScope(sellerOne) }],
                },
            }),
        );

        // Store A admin can update Store A's Seller, but cannot overwrite Store B's Seller
        adminClient.setChannelToken(storeA.token);
        await adminClient.asUserWithCredentials('seller-updater-a@test.com', 'test');
        const { updateSeller: updatedOwn } = await adminClient.query(UPDATE_SELLER, {
            input: { id: sellerOne, name: 'Seller one renamed' },
        });
        expect(updatedOwn.name).toBe('Seller one renamed');
        await expect(
            adminClient.query(UPDATE_SELLER, {
                input: { id: sellerTwo, name: 'Hijacked by Store A' },
            }),
        ).rejects.toThrow('You are not currently authorized to perform this action');

        // Seller One admin cannot overwrite Seller Two
        adminClient.setChannelToken(null);
        await adminClient.asUserWithCredentials('seller-updater-s1@test.com', 'test');
        await expect(
            adminClient.query(UPDATE_SELLER, {
                input: { id: sellerTwo, name: 'Hijacked by Seller One' },
            }),
        ).rejects.toThrow('You are not currently authorized to perform this action');

        // Verify Seller Two is untouched and restore Seller One's name
        await asSuperAdmin(async () => {
            const { seller } = await adminClient.query(SELLER_BY_ID, { id: sellerTwo });
            expect(seller?.name).toBe('Seller two');
            await adminClient.query(UPDATE_SELLER, { input: { id: sellerOne, name: 'Seller one' } });
        });
    });

    async function asSuperAdmin<T>(fn: () => Promise<T>): Promise<T> {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();
        return fn();
    }

    describe('grantable scopes', () => {
        /** The grantable scopes of the actor, found by asking about every Role at every scope. */
        async function bruteForce(
            roleService: RoleService,
            ctx: any,
            roles: Role[],
            stores: ID[],
            sellers: ID[],
        ) {
            const expected = new Map<string, { global: boolean; stores: string[]; sellers: string[] }>();
            for (const role of roles) {
                const entry = { global: false, stores: [] as string[], sellers: [] as string[] };
                entry.global = await roleService.canGrant(ctx, role.id, { storeId: null, sellerId: null });
                for (const storeId of stores) {
                    if (await roleService.canGrant(ctx, role.id, { storeId, sellerId: null })) {
                        entry.stores.push(String(storeId));
                    }
                }
                for (const sellerId of sellers) {
                    if (await roleService.canGrant(ctx, role.id, { storeId: null, sellerId })) {
                        entry.sellers.push(String(sellerId));
                    }
                }
                if (entry.global || entry.stores.length || entry.sellers.length) {
                    expected.set(String(role.id), entry);
                }
            }
            return expected;
        }

        for (const identifier of [
            'superadmin',
            storeAdmin.emailAddress,
            sellerAdmin.emailAddress,
            mixedAdmin.emailAddress,
        ]) {
            it(`finds the same scopes as a check per scope for ${identifier}`, async () => {
                const connection = server.app.get(TransactionalConnection);
                const roleService = server.app.get(RoleService);
                const user = await connection.rawConnection
                    .getRepository(User)
                    .findOneOrFail({ where: { identifier } });
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });
                const roles = await connection.rawConnection.getRepository(Role).find();
                const stores = (await connection.rawConnection.getRepository(Store).find()).map(s => s.id);
                const sellers = (await connection.rawConnection.getRepository(Seller).find()).map(s => s.id);

                const expected = await bruteForce(roleService, ctx, roles, stores, sellers);
                const grantable = await roleService.getGrantableScopesByRole(ctx);

                expect(grantable.map(g => String(g.roleId)).sort()).toEqual([...expected.keys()].sort());
                for (const g of grantable) {
                    const want = expected.get(String(g.roleId));
                    const gotStores = (g.allStores ? stores : g.storeIds).map(String).sort();
                    const gotSellers = (g.allSellers ? sellers : g.sellerIds).map(String).sort();
                    const role = roles.find(r => idsAreEqual(r.id, g.roleId));
                    // A Role owned by a Store lists only that Store, whatever the actor holds elsewhere
                    expect({
                        role: role?.code,
                        global: g.global,
                        stores: gotStores,
                        sellers: gotSellers,
                    }).toEqual({
                        role: role?.code,
                        global: want?.global,
                        stores: [...(want?.stores ?? [])].sort(),
                        sellers: [...(want?.sellers ?? [])].sort(),
                    });
                }
            });
        }
    });

    describe('the session cache', () => {
        it('is not cleared when a Channel is created, but is when one is updated', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();
            const strategy = server.app.get(ConfigService).authOptions.sessionCacheStrategy;
            const clear = vi.spyOn(strategy, 'clear');

            const created = await createTestStore('visibility-cache');
            expect(clear).not.toHaveBeenCalled();

            await adminClient.query(updateChannelDocument, {
                input: { id: created.id, pricesIncludeTax: false },
            });
            expect(clear).toHaveBeenCalled();
            clear.mockRestore();
        });
    });
});

const CHANNELS = graphql(`
    query VisibilityChannels {
        channels {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

const MY_CHANNELS = graphql(`
    query VisibilityMyChannels {
        myChannels {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

const SELLERS = graphql(`
    query VisibilitySellers {
        sellers {
            items {
                id
            }
            totalItems
        }
    }
`);

const CREATE_SELLER = graphql(`
    mutation VisibilityCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const CHANNEL_BY_ID = graphql(`
    query VisibilityChannel($id: ID!) {
        channel(id: $id) {
            id
            code
            token
        }
    }
`);

const SELLER_BY_ID = graphql(`
    query VisibilitySeller($id: ID!) {
        seller(id: $id) {
            id
            name
        }
    }
`);

const UPDATE_SELLER = graphql(`
    mutation VisibilityUpdateSeller($input: UpdateSellerInput!) {
        updateSeller(input: $input) {
            id
            name
        }
    }
`);
