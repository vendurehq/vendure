import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    ID,
    idsAreEqual,
    RequestContextService,
    Role,
    RoleService,
    Seller,
    SellerService,
    Store,
    StoreService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
import { globalScope, sellerScope, storeScope } from './utils/role-scope';

/**
 * What an Administrator sees of the Stores and Sellers depends on the scopes they hold a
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

    async function createTestStore(code: string) {
        const { storeId, token } = await createStore(adminClient, {
            code,
            token: `${code}-token`,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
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
        storeA = await createTestStore('visibility-a');
        storeB = await createTestStore('visibility-b');
        storeC = await createTestStore('visibility-c');

        const readerPermissions = [Permission.ReadSeller, Permission.ReadOrder, Permission.ReadAdministrator];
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

    async function codesOfStores() {
        const { stores } = await adminClient.query(STORES);
        return { codes: stores.items.map(c => c.code).sort(), totalItems: stores.totalItems };
    }

    it('a global Administrator sees every Store and Seller', async () => {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await adminClient.asSuperAdmin();

        const { codes } = await codesOfStores();
        expect(codes).toEqual(
            expect.arrayContaining(['default-store', 'visibility-a', 'visibility-b', 'visibility-c']),
        );
        const { sellers } = await adminClient.query(SELLERS);
        expect(sellers.items.map(s => s.id)).toEqual(expect.arrayContaining([sellerOne, sellerTwo]));
    });

    it('a Store Administrator sees their Store, and no Seller, as a Store has no Seller of its own', async () => {
        adminClient.setSalesChannelToken(storeA.token);
        await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);

        expect(await codesOfStores()).toEqual({ codes: ['visibility-a'], totalItems: 1 });
        // Single-entity store(id) and seller(id) enforce the same visibility rules
        const { store: ownStore } = await adminClient.query(STORE_BY_ID, { id: storeA.id });
        expect(ownStore?.code).toBe('visibility-a');
        const { store: otherStore } = await adminClient.query(STORE_BY_ID, { id: storeB.id });
        expect(otherStore).toBeNull();
        // A Seller is linked to a Store only through its Listings, so a Store Administrator holds
        // ReadSeller for no Seller
        const { sellers } = await adminClient.query(SELLERS);
        expect(sellers.items).toEqual([]);
        expect(sellers.totalItems).toBe(0);
        const { seller: ownSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerOne });
        expect(ownSeller).toBeNull();
        const { seller: otherSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerTwo });
        expect(otherSeller).toBeNull();
    });

    // A Seller assignment does not authorize a request in a Store yet, so the services are asked
    // with a context of the Administrator, as a plugin would
    it('the services show a Seller Administrator the Seller they hold ReadSeller for, and no Store', async () => {
        const user = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(User)
            .findOneOrFail({ where: { identifier: sellerAdmin.emailAddress } });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });

        const stores = await server.app
            .get(StoreService)
            .findCovered(ctx, undefined, { permissions: [Permission.ReadSeller] });
        // A Seller assignment covers no Store
        expect(stores.items).toEqual([]);
        const sellers = await server.app
            .get(SellerService)
            .findAllVisible(ctx, undefined, [Permission.ReadSeller]);
        expect(sellers.items).toHaveLength(1);
        const { entityIdStrategy } = server.app.get(ConfigService).entityOptions;
        expect(idsAreEqual(sellers.items[0].id, entityIdStrategy.decodeId(sellerTwo))).toBe(true);
    });

    // The Stores found for a permission are those where the Administrator holds that permission,
    // not every Store where they hold some permission
    it('holding another permission globally or in a Store does not list its Stores', async () => {
        adminClient.setSalesChannelToken(storeB.token);
        await adminClient.asUserWithCredentials(mixedAdmin.emailAddress, mixedAdmin.password);

        // ReadOrder is held globally and in Store C, ReadSeller in Store B only
        const user = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(User)
            .findOneOrFail({ where: { identifier: mixedAdmin.emailAddress } });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });
        const sellerStores = await server.app
            .get(StoreService)
            .findCovered(ctx, undefined, { permissions: [Permission.ReadSeller] });
        expect(sellerStores.items.map(store => store.code)).toEqual(['visibility-b']);
        const { sellers } = await adminClient.query(SELLERS);
        // A Seller is not linked to the Store, so ReadSeller in Store B shows no Seller
        expect(sellers.items).toEqual([]);
        const { seller: forbiddenSeller } = await adminClient.query(SELLER_BY_ID, { id: sellerOne });
        expect(forbiddenSeller).toBeNull();
        // The switcher lists every Store where the Administrator holds any permission, which a
        // global ReadOrder gives them everywhere
        const { codes } = await codesOfStores();
        expect(codes).toEqual(expect.arrayContaining(['visibility-b', 'visibility-c']));
    });

    it('stores needs no permission on Stores, only a session', async () => {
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
        adminClient.setSalesChannelToken(storeC.token);
        await adminClient.asUserWithCredentials('visibility-bare@test.com', 'test');

        expect(await codesOfStores()).toEqual({ codes: ['visibility-c'], totalItems: 1 });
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

        // A Store Administrator cannot change a Seller: its base fields need UpdateSeller globally
        // or for the Seller
        adminClient.setSalesChannelToken(storeA.token);
        await adminClient.asUserWithCredentials('seller-updater-a@test.com', 'test');
        for (const id of [sellerOne, sellerTwo]) {
            await expect(
                adminClient.query(UPDATE_SELLER, { input: { id, name: 'Hijacked by Store A' } }),
            ).rejects.toThrow('You are not currently authorized to perform this action');
        }

        // Seller One admin cannot overwrite Seller Two
        adminClient.setSalesChannelToken(null);
        await adminClient.asUserWithCredentials('seller-updater-s1@test.com', 'test');
        await expect(
            adminClient.query(UPDATE_SELLER, {
                input: { id: sellerTwo, name: 'Hijacked by Seller One' },
            }),
        ).rejects.toThrow('You are not currently authorized to perform this action');

        // Seller One admin can update Seller One
        const { updateSeller: updatedOwn } = await adminClient.query(UPDATE_SELLER, {
            input: { id: sellerOne, name: 'Seller one renamed' },
        });
        expect(updatedOwn.name).toBe('Seller one renamed');

        // Verify both Sellers are as they should be, and restore Seller One's name
        await asSuperAdmin(async () => {
            const { seller } = await adminClient.query(SELLER_BY_ID, { id: sellerTwo });
            expect(seller?.name).toBe('Seller two');
            await adminClient.query(UPDATE_SELLER, { input: { id: sellerOne, name: 'Seller one' } });
        });
    });

    // A SuperAdmin request in a global context, where Roles are global and may be assigned in any Store
    async function asSuperAdmin<T>(fn: () => Promise<T>): Promise<T> {
        adminClient.setSalesChannelToken(null);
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
        it('is not cleared when a Store is created, but is when one is updated', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();
            const strategy = server.app.get(ConfigService).authOptions.sessionCacheStrategy;
            const clear = vi.spyOn(strategy, 'clear');

            const created = await createTestStore('visibility-cache');
            expect(clear).not.toHaveBeenCalled();

            await adminClient.query(UPDATE_STORE, {
                input: { id: created.id, trackInventory: false },
            });
            expect(clear).toHaveBeenCalled();
            clear.mockRestore();
        });
    });
});

const STORES = graphql(`
    query VisibilityStores {
        stores {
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

const STORE_BY_ID = graphql(`
    query VisibilityStore($id: ID!) {
        store(id: $id) {
            id
            code
        }
    }
`);

const UPDATE_STORE = graphql(`
    mutation VisibilityUpdateStore($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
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
