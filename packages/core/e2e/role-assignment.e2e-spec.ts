import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { ROLE_EDITOR_ROLE_CODE, SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import {
    Administrator,
    AdministratorEvent,
    AdministratorService,
    EventBus,
    RequestContextService,
    Role,
    RoleAssignmentEvent,
    RoleAssignmentService,
    RolePermissionResolver,
    RoleService,
    TransactionalConnection,
    User,
    UserService,
    VendureEvent,
} from '@vendure/core';
import {
    CreatedStore,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import path from 'path';
import { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { administratorFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    assignRolesToUserDocument,
    createAdministratorDocument,
    createCustomerDocument,
    createRoleDocument,
    deleteAdministratorDocument,
    getActiveAdministratorDocument,
    removeRolesFromUserDocument,
    updateAdministratorDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, sellerScope, storeScope } from './utils/role-scope';

/**
 * Coverage for the RoleAssignment (user, role, scope) permission model, over the scope kinds
 * global and Store (and Seller rows, which grant nothing yet): the Store-isolation property,
 * the assign / remove mutations and their single grant rule (RoleService.canGrant: the actor
 * holds every permission of the Role at that scope), the filtered assignment reads, global
 * assignments and the SuperAdmin row, and the event contract.
 */
const meScopesDocument = graphql(`
    query RoleAssignmentMeScopes {
        me {
            scopes {
                global
                stores {
                    storeId
                    permissions
                }
                sellers {
                    sellerId
                    permissions
                }
            }
        }
    }
`);

const storesDocument = graphql(`
    query RoleAssignmentStores {
        stores {
            items {
                id
                code
            }
        }
    }
`);

const deleteStoreDocument = graphql(`
    mutation RoleAssignmentDeleteStore($id: ID!) {
        deleteStore(id: $id) {
            message
            result
        }
    }
`);

describe('RoleAssignment', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    const DEFAULT_STORE_ID = 'T_1';
    let secondStore: CreatedStore;
    let adminManagerRole: ResultOf<typeof createRoleDocument>['createRole'];
    let storeAdmin: FragmentOf<typeof administratorFragment>;
    let roleEditorRoleId: string;
    let superAdminRoleId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        secondStore = await createStore(adminClient, {
            code: 'second-store',
            token: 'second-store-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });

        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'store-admin-manager',
                description: '',
                permissions: [
                    Permission.CreateAdministrator,
                    Permission.ReadAdministrator,
                    Permission.UpdateAdministrator,
                    Permission.DeleteAdministrator,
                ],
            },
        });
        adminManagerRole = createRole;

        const { roles } = await adminClient.query(rolesDocument);
        const roleEditorRole = roles.items.find(r => r.code === ROLE_EDITOR_ROLE_CODE);
        const superAdminRole = roles.items.find(r => r.code === SUPER_ADMIN_ROLE_CODE);
        if (!roleEditorRole || !superAdminRole) {
            throw new Error('Expected the RoleEditor and SuperAdmin system roles to exist');
        }
        roleEditorRoleId = roleEditorRole.id;
        superAdminRoleId = superAdminRole.id;

        // RoleEditor is an explicit grant: the Store admin receives it on second-store
        // alongside the admin-manager role.
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Store',
                lastName: 'Admin',
                emailAddress: 'storeadmin@test.com',
                password: 'test',
                roleAssignments: [
                    { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                    { roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) },
                ],
            },
        });
        storeAdmin = createAdministrator;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function asGlobalSuperAdmin() {
        adminClient.setSalesChannelToken(null);
        await adminClient.asSuperAdmin();
    }

    async function asStoreAdminOnSecondStore() {
        adminClient.setSalesChannelToken(secondStore.token);
        await adminClient.asUserWithCredentials(storeAdmin.emailAddress, 'test');
    }

    // The Store-isolation property at the heart of the model: a Store assignment grants a
    // Role's permissions in its Store and nothing else. Probed with createRole: the
    // RoleEditor grant supplies CreateRole in the second Store only.
    it('a Store assignment grants permissions only in its Store', async () => {
        await adminClient.asUserWithCredentials(storeAdmin.emailAddress, 'test');
        // asUserWithCredentials switches to the user's single Store, so the
        // global scope must be set after logging in
        adminClient.setSalesChannelToken(null);

        await assertThrowsWithMessage(async () => {
            await adminClient.query(createRoleDocument, {
                input: { code: 'not-allowed-here', description: '', permissions: [] },
            });
        }, 'You are not currently authorized to perform this action')();
    });

    it('admin can act in the Store of their assignment', async () => {
        await asStoreAdminOnSecondStore();

        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: 'created-on-second-store', description: '', permissions: [] },
        });

        expect(createRole.code).toBe('created-on-second-store');
    });

    it('me.scopes of a Store admin lists their Store only', async () => {
        await asStoreAdminOnSecondStore();
        const { me } = await adminClient.query(meScopesDocument);
        expect(me?.scopes.global).toEqual([]);
        expect(me?.scopes.sellers).toEqual([]);
        expect(me?.scopes.stores.map(entry => entry.storeId)).toEqual([secondStore.storeId]);
        expect(me?.scopes.stores[0].permissions).toEqual(expect.arrayContaining([Permission.CreateRole]));
    });

    // User.roles is derived from the assignment rows: each Role once, however many scopes it
    // is assigned at.
    it('User.roles of an administrator lists each assigned Role once', async () => {
        await asGlobalSuperAdmin();
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Derived',
                lastName: 'Roles',
                emailAddress: 'derived-roles@test.com',
                password: 'test',
                roleAssignments: [
                    { roleId: adminManagerRole.id, scope: globalScope },
                    { roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) },
                    { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                    { roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) },
                ],
            },
        });

        const { administrator } = await adminClient.query(administratorUserRolesDocument, {
            id: createAdministrator.id,
        });
        expect(administrator?.user.roles.map(r => r.code).sort()).toEqual(
            [adminManagerRole.code, ROLE_EDITOR_ROLE_CODE].sort(),
        );

        await adminClient.query(deleteAdministratorDocument, { id: createAdministrator.id });
    });

    // RoleEditor is an ordinary Role granted explicitly: creating an
    // Administrator stores exactly the given assignments and nothing else.
    describe('RoleEditor is an explicit grant', () => {
        beforeAll(async () => {
            await asGlobalSuperAdmin();
        });

        it('createAdministrator stores exactly the given assignments', async () => {
            const assignments = await getUserRoleAssignments(storeAdmin.id);

            expect(assignments.sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: ROLE_EDITOR_ROLE_CODE, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );
        });

        it('an administrator created without roles holds no assignments', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'No',
                    lastName: 'Roles',
                    emailAddress: 'noroles@test.com',
                    password: 'test',
                },
            });

            const assignments = await getUserRoleAssignments(createAdministrator.id);
            expect(assignments).toEqual([]);
        });

        // The deprecated inputs mean the request's Store, as in v3. Without a Store they assign
        // globally, as migrateRoleAssignmentData() moves the v3 grants on the default Store. A
        // global assignment in a Store request needs the explicit scope input.
        it('the deprecated roleIds input grants the given Roles globally without a Store', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Role',
                    lastName: 'Ids',
                    emailAddress: 'roleids@test.com',
                    password: 'test',
                    roleIds: [adminManagerRole.id],
                },
            });

            const assignments = await getUserRoleAssignments(createAdministrator.id);
            expect(assignments).toEqual([{ roleCode: adminManagerRole.code, scope: globalScope }]);
        });

        it("the deprecated roleIds input grants the given Roles in the Store of another Store's context", async () => {
            adminClient.setSalesChannelToken(secondStore.token);
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Role',
                    lastName: 'Ids Store',
                    emailAddress: 'roleids-store@test.com',
                    password: 'test',
                    roleIds: [adminManagerRole.id],
                },
            });
            adminClient.setSalesChannelToken(null);

            const assignments = await getUserRoleAssignments(createAdministrator.id);
            expect(assignments).toEqual([
                { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
            ]);
        });
    });

    // assignRolesToUser / removeRolesFromUser are deltas: each pair is granted or revoked on
    // its own, existing pairs on assign and missing pairs on remove are no-ops, and a
    // revocation takes effect on the User's next request.
    describe('assign and remove', () => {
        beforeAll(async () => {
            await asGlobalSuperAdmin();
        });

        // The active user's resolved permissions are cached for the request. A change to the
        // User's own assignments in that request must be seen by the checks which follow it.
        it("a change to the active user's assignments is seen later in the same request", async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'same-request-role', description: '', permissions: [Permission.ReadTag] },
            });
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Same',
                    lastName: 'Request',
                    emailAddress: 'same-request@test.com',
                    password: 'test',
                    roleAssignments: [],
                },
            });
            const requestContextService = server.app.get(RequestContextService);
            const anonymousCtx = await requestContextService.create({ apiType: 'admin' });
            const userId = createAdministrator.user.id.replace('T_', '');
            const user = await server.app.get(UserService).getUserById(anonymousCtx, userId);
            const ctx = await requestContextService.create({ apiType: 'admin', user });
            const roleService = server.app.get(RoleService);
            const roleAssignmentService = server.app.get(RoleAssignmentService);
            const pair = {
                roleId: createRole.id.replace('T_', ''),
                scope: { kind: 'global' as const },
            };

            expect(
                await roleService.userHasPermissionsFresh(ctx, [Permission.ReadTag], { kind: 'global' }),
            ).toBe(false);
            await roleAssignmentService.createAssignments(ctx, userId, [pair]);
            expect(
                await roleService.userHasPermissionsFresh(ctx, [Permission.ReadTag], { kind: 'global' }),
            ).toBe(true);
            await roleAssignmentService.deleteAssignments(ctx, userId, [pair]);
            expect(
                await roleService.userHasPermissionsFresh(ctx, [Permission.ReadTag], { kind: 'global' }),
            ).toBe(false);

            await adminClient.query(deleteAdministratorDocument, { id: createAdministrator.id });
            await adminClient.query(deleteRoleDocument, { id: createRole.id });
        });

        it('removeRolesFromUser revokes RoleEditor', async () => {
            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) }],
                },
            });

            expect(toRoleCodeAndScope(removeRolesFromUser.roleAssignments)).toEqual([
                { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
            ]);

            // The revocation is effective on the next request
            await asStoreAdminOnSecondStore();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: { code: 'no-longer-allowed', description: '', permissions: [] },
                });
            }, 'You are not currently authorized to perform this action')();
        });

        it('assignRolesToUser grants RoleEditor back', async () => {
            await asGlobalSuperAdmin();
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) }],
                },
            });

            expect(toRoleCodeAndScope(assignRolesToUser.roleAssignments).sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: ROLE_EDITOR_ROLE_CODE, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );

            await asStoreAdminOnSecondStore();
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'allowed-once-again', description: '', permissions: [] },
            });
            expect(createRole.code).toBe('allowed-once-again');
        });

        it('assigning a pair the user already holds is a no-op', async () => {
            await asGlobalSuperAdmin();
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) }],
                },
            });

            expect(toRoleCodeAndScope(assignRolesToUser.roleAssignments).sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: ROLE_EDITOR_ROLE_CODE, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );
        });

        it('removing a pair the user does not hold is a no-op', async () => {
            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });

            expect(toRoleCodeAndScope(removeRolesFromUser.roleAssignments).sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: ROLE_EDITOR_ROLE_CODE, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );
        });

        it(
            'assigning an unknown Role fails',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: storeAdmin.user.id,
                        assignments: [{ roleId: 'T_999', scope: storeScope(secondStore.storeId) }],
                    },
                });
            }, 'No Role with the id "999" could be found'),
        );

        it(
            'assigning in an unknown Store fails',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: storeAdmin.user.id,
                        assignments: [{ roleId: adminManagerRole.id, scope: storeScope('T_999') }],
                    },
                });
            }, 'No Store with the id "999" could be found'),
        );

        // A scope's ids must match its kind: a Store scope names a Store only, a Seller scope a
        // Seller only, and a global scope neither.
        it('a scope whose ids do not match its kind is refused', async () => {
            const invalidScopes = [
                { kind: 'STORE' as const },
                { kind: 'SELLER' as const },
                { kind: 'GLOBAL' as const, storeId: secondStore.storeId },
                { kind: 'STORE' as const, storeId: secondStore.storeId, sellerId: 'T_1' },
                { kind: 'SELLER' as const, storeId: secondStore.storeId },
            ];
            for (const scope of invalidScopes) {
                await assertThrowsWithMessage(async () => {
                    await adminClient.query(assignRolesToUserDocument, {
                        input: {
                            userId: storeAdmin.user.id,
                            assignments: [{ roleId: adminManagerRole.id, scope }],
                        },
                    });
                }, 'A role assignment scope of kind')();
            }
        });

        it('a Role can be granted and removed globally alongside its Store assignments', async () => {
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: globalScope }],
                },
            });
            expect(toRoleCodeAndScope(assignRolesToUser.roleAssignments)).toContainEqual({
                roleCode: ROLE_EDITOR_ROLE_CODE,
                scope: globalScope,
            });

            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: globalScope }],
                },
            });
            expect(toRoleCodeAndScope(removeRolesFromUser.roleAssignments).sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: ROLE_EDITOR_ROLE_CODE, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );
        });

        // The deprecated roleIds input is a replace-set at the context scope, applied as deltas:
        // in another Store's context that is its Store, so a legacy client updating an
        // administrator's roles through it silently strips RoleEditor there.
        it("the deprecated roleIds input replaces the Roles in the Store of another Store's context", async () => {
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.asSuperAdmin();
            await adminClient.query(updateAdministratorDocument, {
                input: {
                    id: storeAdmin.id,
                    roleIds: [adminManagerRole.id],
                },
            });

            const assignments = await getUserRoleAssignments(storeAdmin.id);
            expect(assignments).toEqual([
                { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
            ]);

            // restore RoleEditor for the suites below
            await asGlobalSuperAdmin();
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: storeAdmin.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) }],
                },
            });
        });
    });

    // A global assignment grants its Role's permissions in every Store, including Stores
    // created later, from a single row. The SuperAdmin Role can only be assigned globally, so a
    // SuperAdmin holds exactly one global row and no row per Store.
    describe('global assignments', () => {
        let secondSuperAdmin: FragmentOf<typeof administratorFragment>;

        beforeAll(async () => {
            await asGlobalSuperAdmin();
        });

        it('granting SuperAdmin globally stores one global row', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Second',
                    lastName: 'SuperAdmin',
                    emailAddress: 'superadmin2@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
            secondSuperAdmin = createAdministrator;

            const assignments = await getUserRoleAssignments(secondSuperAdmin.id);
            expect(assignments).toEqual([{ roleCode: SUPER_ADMIN_ROLE_CODE, scope: globalScope }]);
        });

        it('the new SuperAdmin holds every permission in every Store', async () => {
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.asUserWithCredentials(secondSuperAdmin.emailAddress, 'test');
            const { me } = await adminClient.query(meScopesDocument);
            const { stores } = await adminClient.query(storesDocument);

            expect(stores.items.map(store => store.id).sort()).toEqual(
                [DEFAULT_STORE_ID, secondStore.storeId].sort(),
            );
            expect(me?.scopes.global).toContain(Permission.SuperAdmin);
            expect(me?.scopes.global).toContain(Permission.DeleteStore);
        });

        // CurrentUser.scopes lists the assignments' permissions per scope, without expanding a
        // global assignment over the Stores.
        it('me.scopes of the new SuperAdmin is one global entry and no Store entries', async () => {
            const { me } = await adminClient.query(meScopesDocument);
            expect(me?.scopes.global).toEqual(
                expect.arrayContaining([Permission.SuperAdmin, Permission.DeleteStore]),
            );
            expect(me?.scopes.stores).toEqual([]);
            expect(me?.scopes.sellers).toEqual([]);
        });

        // The global row stands for Stores created after the grant too: no row is added, and
        // a session opened before the Store existed can act in it. secondSuperAdmin creates
        // the Store within that session.
        it('a Store created after the grant is administrable with no new row', async () => {
            adminClient.setSalesChannelToken(null);
            await adminClient.asUserWithCredentials(secondSuperAdmin.emailAddress, 'test');
            adminClient.setSalesChannelToken(null);
            const createdStore = await createStore(adminClient, {
                code: 'post-grant-store',
                token: 'post-grant-store-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });

            const assignments = await getUserRoleAssignments(secondSuperAdmin.id);
            expect(assignments).toEqual([{ roleCode: SUPER_ADMIN_ROLE_CODE, scope: globalScope }]);

            adminClient.setSalesChannelToken(createdStore.token);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'created-on-post-grant-store', description: '', permissions: [] },
            });
            expect(createRole.code).toBe('created-on-post-grant-store');
        });

        // A non-SuperAdmin global Role covers later Stores the same way. RoleEditor supplies
        // CreateRole, which the probe needs.
        it('a global non-SuperAdmin Role covers a Store created after the grant', async () => {
            await asGlobalSuperAdmin();
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Global',
                    lastName: 'Editor',
                    emailAddress: 'global-editor@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: roleEditorRoleId, scope: globalScope }],
                },
            });
            const createdStore = await createStore(adminClient, {
                code: 'post-global-grant-store',
                token: 'post-global-grant-store-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            expect(await getUserRoleAssignments(createAdministrator.id)).toEqual([
                { roleCode: ROLE_EDITOR_ROLE_CODE, scope: globalScope },
            ]);

            await adminClient.asUserWithCredentials('global-editor@test.com', 'test');
            adminClient.setSalesChannelToken(createdStore.token);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'created-by-global-editor', description: '', permissions: [] },
            });
            expect(createRole.code).toBe('created-by-global-editor');
            await asGlobalSuperAdmin();
        });

        it('granting SuperAdmin again globally changes nothing', async () => {
            await asGlobalSuperAdmin();
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });

            expect(toRoleCodeAndScope(assignRolesToUser.roleAssignments)).toEqual([
                { roleCode: SUPER_ADMIN_ROLE_CODE, scope: globalScope },
            ]);
        });

        // Through the API the grant guard refuses it, since a Role is grantable only where it
        // is assignable.
        it(
            'the SuperAdmin role cannot be granted in a Store, even by a SuperAdmin',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: secondSuperAdmin.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: storeScope(secondStore.storeId) }],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it('a non-SuperAdmin cannot grant the SuperAdmin role, in their Store or globally', async () => {
            await asStoreAdminOnSecondStore();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: storeAdmin.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: storeScope(secondStore.storeId) }],
                    },
                });
            }, 'Active user does not have sufficient permissions')();
            // A global grant needs UpdateAdministrator globally, which the Store admin lacks
            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: storeAdmin.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                    },
                });
            }, 'You are not currently authorized to perform this action')();
        });

        it('removing SuperAdmin globally removes the row', async () => {
            await asGlobalSuperAdmin();
            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });

            expect(removeRolesFromUser.roleAssignments).toEqual([]);
        });

        // Removing one's own SuperAdmin passes while another SuperAdmin exists, as long as it is
        // not one's last assignment (which would lock the Administrator out).
        it('a SuperAdmin can revoke their own SuperAdmin while another SuperAdmin exists', async () => {
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    // A second assignment, granting nothing in the default Store
                    assignments: [
                        { roleId: superAdminRoleId, scope: globalScope },
                        { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                    ],
                },
            });

            await adminClient.asUserWithCredentials(secondSuperAdmin.emailAddress, 'test');
            adminClient.setSalesChannelToken(null);
            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
            expect(removeRolesFromUser.roleAssignments.map(a => a.roleId)).toEqual([adminManagerRole.id]);

            // The revocation is effective on the next request of the same session
            await assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: { code: 'self-revoked-superadmin', description: '', permissions: [] },
                });
            }, 'You are not currently authorized to perform this action')();

            await asGlobalSuperAdmin();
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) }],
                },
            });
        });

        // An Administrator cannot lock themselves out: removing their own last assignment and
        // deleting themselves are refused, since neither can be undone through the API.
        it('an Administrator cannot remove their own last assignment', async () => {
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
            await adminClient.asUserWithCredentials(secondSuperAdmin.emailAddress, 'test');
            adminClient.setSalesChannelToken(null);

            await assertThrowsWithMessage(async () => {
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: secondSuperAdmin.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                    },
                });
            }, 'Removing your own last role assignment would lock you out')();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateAdministratorDocument, {
                    input: { id: secondSuperAdmin.id, roleIds: [] },
                });
            }, 'Removing your own last role assignment would lock you out')();
        });

        it('an Administrator cannot delete themselves', async () => {
            await assertThrowsWithMessage(async () => {
                await adminClient.query(deleteAdministratorDocument, { id: secondSuperAdmin.id });
            }, 'An Administrator cannot delete themselves')();

            await asGlobalSuperAdmin();
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
        });

        // An authentication strategy grants the Roles it resolved through createAssignments,
        // which performs no authorization. Role ownership still applies there: the SuperAdmin
        // Role is refused at a Store scope, and written as the one global row otherwise.
        it('the unauthorized write primitives write SuperAdmin globally only', async () => {
            const roleAssignmentService = server.app.get(RoleAssignmentService);
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const userId = secondSuperAdmin.user.id.replace('T_', '');
            const superAdminRole = superAdminRoleId.replace('T_', '');
            const otherStore = secondStore.storeId.replace('T_', '');

            await expect(
                roleAssignmentService.createAssignments(ctx, userId, [
                    { roleId: superAdminRole, scope: { kind: 'store', storeId: otherStore } },
                ]),
            ).rejects.toThrow('error.role-not-assignable-at-scope');
            expect(await getUserRoleAssignments(secondSuperAdmin.id)).toEqual([]);

            await roleAssignmentService.createAssignments(ctx, userId, [
                { roleId: superAdminRole, scope: { kind: 'global' } },
            ]);
            expect(await getUserRoleAssignments(secondSuperAdmin.id)).toEqual([
                { roleCode: SUPER_ADMIN_ROLE_CODE, scope: globalScope },
            ]);

            await roleAssignmentService.deleteAssignments(ctx, userId, [
                { roleId: superAdminRole, scope: { kind: 'global' } },
            ]);
            expect(await getUserRoleAssignments(secondSuperAdmin.id)).toEqual([]);
        });

        // A Role owned by a Store is refused by the primitives in any other scope, too.
        it('the unauthorized write primitives refuse a Store-owned Role outside its Store', async () => {
            adminClient.setSalesChannelToken(secondStore.token);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'second-store-role', description: '', permissions: [] },
            });
            adminClient.setSalesChannelToken(null);
            const roleAssignmentService = server.app.get(RoleAssignmentService);
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const userId = secondSuperAdmin.user.id.replace('T_', '');
            const roleId = createRole.id.replace('T_', '');

            for (const scope of [
                { kind: 'global' as const },
                { kind: 'store' as const, storeId: DEFAULT_STORE_ID.replace('T_', '') },
            ]) {
                await expect(
                    roleAssignmentService.createAssignments(ctx, userId, [{ roleId, scope }]),
                ).rejects.toThrow('error.role-not-assignable-at-scope');
            }
            await adminClient.query(deleteRoleDocument, { id: createRole.id });
        });

        it('the sole SuperAdmin cannot lose the SuperAdmin role', async () => {
            const { activeAdministrator } = await adminClient.query(getActiveAdministratorDocument);
            if (!activeAdministrator) {
                throw new Error('Expected the SuperAdmin to be logged in');
            }
            await assertThrowsWithMessage(async () => {
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: activeAdministrator.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                    },
                });
            }, 'Cannot remove the SuperAdmin role from the sole SuperAdmin')();
        });

        // The deprecated roleIds input replaces the Roles at the context scope only: a Store in
        // another Store's context, so the global SuperAdmin row stays in place. In the default
        // (global) context it replaces the global Roles and hits the same guard as
        // removeRolesFromUser.
        it("the deprecated roleIds input keeps SuperAdmin when applied in another Store's context", async () => {
            const { activeAdministrator } = await adminClient.query(getActiveAdministratorDocument);
            if (!activeAdministrator) {
                throw new Error('Expected the SuperAdmin to be logged in');
            }
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.query(updateAdministratorDocument, {
                input: { id: activeAdministrator.id, roleIds: [] },
            });
            adminClient.setSalesChannelToken(null);

            const { me } = await adminClient.query(meScopesDocument);
            const { stores } = await adminClient.query(storesDocument);
            expect(stores.items.map(store => store.id)).toContain(secondStore.storeId);
            expect(me?.scopes.global).toContain(Permission.SuperAdmin);
        });

        it('the deprecated roleIds input cannot take SuperAdmin from the sole SuperAdmin', async () => {
            const { activeAdministrator } = await adminClient.query(getActiveAdministratorDocument);
            if (!activeAdministrator) {
                throw new Error('Expected the SuperAdmin to be logged in');
            }
            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateAdministratorDocument, {
                    input: { id: activeAdministrator.id, roleIds: [] },
                });
            }, 'Cannot remove the SuperAdmin role from the sole SuperAdmin')();
        });

        // A key holding SuperAdmin would be a credential with every permission in every Store,
        // outside the guard which keeps an Administrator a SuperAdmin.
        it('an API key cannot be created with the SuperAdmin role', async () => {
            await assertThrowsWithMessage(async () => {
                await adminClient.query(createApiKeyDocument, {
                    input: {
                        roleAssignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                        translations: [{ languageCode: LanguageCode.en, name: 'SuperAdmin key' }],
                    },
                });
            }, 'The SuperAdmin role cannot be granted to an API key')();
        });

        it('the SuperAdmin role cannot be granted to the User of an existing API key', async () => {
            const { createApiKey } = await adminClient.query(createApiKeyDocument, {
                input: {
                    roleAssignments: [{ roleId: roleEditorRoleId, scope: storeScope(DEFAULT_STORE_ID) }],
                    translations: [{ languageCode: LanguageCode.en, name: 'RoleEditor key' }],
                },
            });
            const { apiKey } = await adminClient.query(apiKeyUserDocument, { id: createApiKey.entityId });
            if (!apiKey) throw new Error('Expected the API key to exist');

            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: apiKey.user.id,
                        assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                    },
                });
            }, 'The SuperAdmin role cannot be granted to an API key')();

            await adminClient.query(deleteApiKeysDocument, { ids: [createApiKey.entityId] });
        });

        // A key belongs to no Store: its scope comes only from its role assignments, so it may be
        // granted a Role in any Store, as well as globally.
        it('an API key can be granted a role in any Store', async () => {
            const { createApiKey } = await adminClient.query(createApiKeyDocument, {
                input: {
                    roleAssignments: [{ roleId: roleEditorRoleId, scope: storeScope(secondStore.storeId) }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Other Store key' }],
                },
            });
            const { apiKey } = await adminClient.query(apiKeyUserDocument, { id: createApiKey.entityId });
            if (!apiKey) throw new Error('Expected the API key to exist');
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: apiKey.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: globalScope }],
                },
            });

            expect(assignRolesToUser.roleAssignments.map(a => a.scope.kind).sort()).toEqual([
                'GLOBAL',
                'STORE',
            ]);
            await adminClient.query(deleteApiKeysDocument, { ids: [createApiKey.entityId] });
        });

        // Soft-deleting an Administrator removes its assignments, so the bootstrap re-seed of
        // a deleted superadmin must write the global SuperAdmin row again.
        it('a deleted superadmin is restored at bootstrap as a SuperAdmin', async () => {
            const { activeAdministrator: superAdmin } = await adminClient.query(
                getActiveAdministratorDocument,
            );
            if (!superAdmin) {
                throw new Error('Expected the SuperAdmin to be logged in');
            }
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
            await adminClient.asUserWithCredentials(secondSuperAdmin.emailAddress, 'test');
            adminClient.setSalesChannelToken(null);
            const { deleteAdministrator } = await adminClient.query(deleteAdministratorDocument, {
                id: superAdmin.id,
            });
            expect(deleteAdministrator.result).toBe(DeletionResult.DELETED);

            await server.app.get(AdministratorService).initAdministrators();

            await asGlobalSuperAdmin();
            expect(await getUserRoleAssignments(superAdmin.id)).toEqual([
                { roleCode: SUPER_ADMIN_ROLE_CODE, scope: globalScope },
            ]);
            const { me } = await adminClient.query(meScopesDocument);
            const { stores } = await adminClient.query(storesDocument);
            expect(stores.items.map(store => store.id)).toEqual(
                expect.arrayContaining([DEFAULT_STORE_ID, secondStore.storeId]),
            );
            expect(me?.scopes.global).toContain(Permission.SuperAdmin);

            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: secondSuperAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });
        });
    });

    // Seller-scope assignments grant their permissions for the Seller only, never in a Store.
    // Deleting a Seller removes its assignments and the Roles it owns.
    describe('seller assignments', () => {
        let sellerId: string;
        let sellerSubject: FragmentOf<typeof administratorFragment>;

        beforeAll(async () => {
            await asGlobalSuperAdmin();
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'Assignment Seller' },
            });
            sellerId = createSeller.id;
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Seller',
                    lastName: 'Subject',
                    emailAddress: 'seller-subject@test.com',
                    password: 'test',
                },
            });
            sellerSubject = createAdministrator;
        });

        it('a global admin can grant a global Role for a Seller', async () => {
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: sellerSubject.user.id,
                    assignments: [{ roleId: roleEditorRoleId, scope: sellerScope(sellerId) }],
                },
            });
            expect(assignRolesToUser.roleAssignments.map(a => a.scope)).toEqual([
                { kind: 'SELLER', storeId: null, sellerId },
            ]);
            expect(await getUserRoleAssignments(sellerSubject.id)).toEqual([
                { roleCode: ROLE_EDITOR_ROLE_CODE, scope: sellerScope(sellerId) },
            ]);
        });

        it('a Seller assignment grants its permissions for the Seller, and nothing in any Store', async () => {
            const resolver = server.app.get(RolePermissionResolver);
            const resolved = await resolver.resolvePermissions(sellerSubject.user.id.replace('T_', ''));
            expect(resolved.globalPermissions).toEqual([]);
            expect(resolved.storePermissions).toEqual([]);
            expect(resolved.sellerPermissions.map(entry => String(entry.sellerId))).toEqual([
                sellerId.replace('T_', ''),
            ]);
            expect(resolved.sellerPermissions[0].permissions).toEqual(
                expect.arrayContaining([Permission.CreateRole, Permission.ReadRole]),
            );

            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.asUserWithCredentials(sellerSubject.emailAddress, 'test');
            await assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: { code: 'seller-subject-role', description: '', permissions: [] },
                });
            }, 'You are not currently authorized to perform this action')();
            await asGlobalSuperAdmin();
        });

        it(
            'assigning for an unknown Seller fails',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: sellerSubject.user.id,
                        assignments: [{ roleId: roleEditorRoleId, scope: sellerScope('T_999') }],
                    },
                });
            }, 'No Seller with the id "999" could be found'),
        );

        it('deleting a Seller removes its assignments and the Roles it owns', async () => {
            // There is no Seller context yet, so the Seller-owned Role is written directly
            const role = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Role)
                .save(
                    new Role({
                        code: 'seller-owned-role',
                        description: '',
                        permissions: [Permission.Authenticated],
                        ownerStoreId: null,
                        ownerSellerId: sellerId.replace('T_', ''),
                    }),
                );
            const roleAssignmentService = server.app.get(RoleAssignmentService);
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            await roleAssignmentService.createAssignments(ctx, sellerSubject.user.id.replace('T_', ''), [
                { roleId: role.id, scope: { kind: 'seller', sellerId: sellerId.replace('T_', '') } },
            ]);
            expect(await getUserRoleAssignments(sellerSubject.id)).toHaveLength(2);

            const { deleteSeller } = await adminClient.query(deleteSellerDocument, { id: sellerId });
            expect(deleteSeller.result).toBe(DeletionResult.DELETED);

            expect(await getUserRoleAssignments(sellerSubject.id)).toEqual([]);
            const remaining = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Role)
                .findOne({ where: { id: role.id } });
            expect(remaining).toBeNull();
        });
    });

    // One rule for reads and writes: an assignment is visible to an actor iff they may grant
    // it, and they may grant it iff they hold every permission of its Role at its scope.
    describe('grant rule', () => {
        let hiddenRole: ResultOf<typeof createRoleDocument>['createRole'];
        let defaultStoreManager: FragmentOf<typeof administratorFragment>;
        let globalManager: FragmentOf<typeof administratorFragment>;
        // The user whose assignments the actors read and write
        let subject: FragmentOf<typeof administratorFragment>;

        beforeAll(async () => {
            await asGlobalSuperAdmin();
            // A Role whose permission list none of the actors holds anywhere
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'order-reader', description: '', permissions: [Permission.ReadOrder] },
            });
            hiddenRole = createRole;
            // An actor holding the admin-manager permissions in the default Store only
            const { createAdministrator: manager } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Default',
                    lastName: 'Manager',
                    emailAddress: 'defaultmanager@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });
            defaultStoreManager = manager;
            // An actor holding the admin-manager permissions globally
            const { createAdministrator: global } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Global',
                    lastName: 'Manager',
                    emailAddress: 'globalmanager@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: adminManagerRole.id, scope: globalScope }],
                },
            });
            globalManager = global;
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Grant',
                    lastName: 'Subject',
                    emailAddress: 'subject@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                        { roleId: hiddenRole.id, scope: storeScope(secondStore.storeId) },
                    ],
                },
            });
            subject = createAdministrator;
        });

        // An Administrator holding one assignment the actor may not grant
        // is outside the actor's authority, so it is not returned at all.
        it('an Administrator holding an assignment the actor may not grant is hidden', async () => {
            await asStoreAdminOnSecondStore();
            const { administrator } = await adminClient.query(administratorRoleAssignmentsDocument, {
                id: subject.id,
            });

            expect(administrator).toBeNull();
        });

        // The subject is outside the actor's authority, so none of its assignments is listed,
        // not even the one the actor could grant: the actor could not change it either.
        it('the roleAssignments list is filtered and counts only visible assignments', async () => {
            const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: subject.user.id,
            });

            expect(roleAssignments.totalItems).toBe(0);
            expect(roleAssignments.items).toEqual([]);

            const { roleAssignments: all } = await adminClient.query(allRoleAssignmentsDocument);
            const visibleRoleCodes = all.items.map(a => a.role.code);
            expect(visibleRoleCodes).not.toContain(SUPER_ADMIN_ROLE_CODE);
            expect(visibleRoleCodes).not.toContain(hiddenRole.code);
            expect(all.items.every(a => a.scope.storeId === secondStore.storeId)).toBe(true);
            expect(all.totalItems).toBe(all.items.length);
        });

        it('the SuperAdmin sees every assignment', async () => {
            await asGlobalSuperAdmin();
            const assignments = await getUserRoleAssignments(subject.id);

            expect(assignments.sort(byRoleCodeAndScope)).toEqual(
                [
                    { roleCode: adminManagerRole.code, scope: storeScope(secondStore.storeId) },
                    { roleCode: hiddenRole.code, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleCodeAndScope),
            );
        });

        it('a hidden assignment cannot be removed', async () => {
            await asStoreAdminOnSecondStore();
            await assertThrowsWithMessage(
                async () => {
                    await adminClient.query(removeRolesFromUserDocument, {
                        input: {
                            userId: subject.user.id,
                            assignments: [{ roleId: hiddenRole.id, scope: storeScope(secondStore.storeId) }],
                        },
                    });
                },
                `No User with the id "${subject.user.id.replace('T_', '')}" could be found`,
            )();
        });

        // Removing the pair the actor could grant is refused too: the subject is outside the
        // actor's authority, as for every other change to it.
        it('a visible-looking assignment of an Administrator outside the actor authority cannot be removed', async () => {
            await assertThrowsWithMessage(
                async () => {
                    await adminClient.query(removeRolesFromUserDocument, {
                        input: {
                            userId: subject.user.id,
                            assignments: [
                                { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                            ],
                        },
                    });
                },
                `No User with the id "${subject.user.id.replace('T_', '')}" could be found`,
            )();
        });

        // The deprecated roleIds replace-set fails closed: omitting a pair the actor cannot
        // see would revoke it. The subject holds that pair, so it is outside the actor's
        // authority and the update is refused before any pair is looked at.
        it('the deprecated roleIds input fails when it omits a pair the actor cannot see', async () => {
            await assertThrowsWithMessage(
                async () => {
                    await adminClient.query(updateAdministratorDocument, {
                        input: { id: subject.id, roleIds: [adminManagerRole.id] },
                    });
                },
                `No Administrator with the id "${subject.id.replace('T_', '')}" could be found`,
            )();

            await asGlobalSuperAdmin();
            const assignments = await getUserRoleAssignments(subject.id);
            expect(assignments).toHaveLength(2);
        });

        // The invariant behind the whole design, checked over a matrix of actors × roles ×
        // scopes rather than per scenario: a pair is in the actor's filtered read iff the
        // actor's assignRolesToUser of that pair is accepted. Each pair is held by its own
        // subject, so that the actor's authority over the subject is decided by that pair
        // alone. An accepted assign is then a no-op and the matrix stays put. The SuperAdmin
        // Role can only be assigned globally, so it has no Store pairs.
        it('a pair is visible to an actor iff the actor may assign it', async () => {
            await asGlobalSuperAdmin();
            const roleIds = [adminManagerRole.id, roleEditorRoleId, hiddenRole.id, superAdminRoleId];
            const scopes: Scope[] = [
                globalScope,
                storeScope(DEFAULT_STORE_ID),
                storeScope(secondStore.storeId),
            ];
            const matrix: Array<{ roleId: string; scope: Scope; userId: string }> = [];
            for (const roleId of roleIds) {
                for (const scope of scopes) {
                    if (roleId === superAdminRoleId && scope.kind !== 'GLOBAL') {
                        continue;
                    }
                    const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                        input: {
                            firstName: 'Matrix',
                            lastName: 'Subject',
                            emailAddress: `matrix-${roleId}-${scopeLabel(scope).replace(':', '-')}@test.com`,
                            password: 'test',
                            roleAssignments: [{ roleId, scope }],
                        },
                    });
                    matrix.push({ roleId, scope, userId: createAdministrator.user.id });
                }
            }

            const actors = [
                { emailAddress: storeAdmin.emailAddress, storeToken: secondStore.token },
                {
                    emailAddress: defaultStoreManager.emailAddress,
                    storeToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                },
                { emailAddress: globalManager.emailAddress, storeToken: secondStore.token },
            ];
            const outcomes: Array<{ actor: string; pair: string; visible: boolean; accepted: boolean }> = [];
            for (const actor of actors) {
                await adminClient.asUserWithCredentials(actor.emailAddress, 'test');
                adminClient.setSalesChannelToken(actor.storeToken);
                for (const { roleId, scope, userId } of matrix) {
                    const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {
                        userId,
                    });
                    const visible = roleAssignments.items.some(
                        a => a.roleId === roleId && scopeLabel(fromOwner(a.scope)) === scopeLabel(scope),
                    );
                    const accepted = await adminClient
                        .query(assignRolesToUserDocument, {
                            input: { userId, assignments: [{ roleId, scope }] },
                        })
                        .then(
                            () => true,
                            () => false,
                        );
                    outcomes.push({
                        actor: actor.emailAddress,
                        pair: `${roleId}|${scopeLabel(scope)}`,
                        visible,
                        accepted,
                    });
                }
            }

            const drift = outcomes.filter(o => o.visible !== o.accepted);
            expect(drift).toEqual([]);
            // Sanity: the matrix exercises both outcomes for every actor, and the global actor
            // may assign the admin-manager Role at every scope
            expect(outcomes.filter(o => o.accepted).map(o => o.actor)).toEqual(
                expect.arrayContaining([
                    storeAdmin.emailAddress,
                    defaultStoreManager.emailAddress,
                    globalManager.emailAddress,
                ]),
            );
            expect(
                outcomes
                    .filter(o => o.actor === globalManager.emailAddress && o.accepted)
                    .map(o => o.pair)
                    .sort(),
            ).toEqual(scopes.map(scope => `${adminManagerRole.id}|${scopeLabel(scope)}`).sort());
            expect(outcomes.some(o => !o.accepted)).toBe(true);
            await asGlobalSuperAdmin();
        });
    });

    // assignRolesToUser and removeRolesFromUser accept only an
    // Administrator, or the User of an ApiKey on the active Store under UpdateApiKey. A
    // Customer's User, or another Store's API-key User, is reported as not found.
    describe('assignment targets', () => {
        let customerUserId: string;
        let defaultStoreKeyUserId: string;
        let secondStoreKeyUserId: string;

        async function createApiKeyUser(storeToken: string, storeId: string, name: string) {
            adminClient.setSalesChannelToken(storeToken);
            const { createApiKey } = await adminClient.query(createApiKeyDocument, {
                input: {
                    roleAssignments: [{ roleId: adminManagerRole.id, scope: storeScope(storeId) }],
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            });
            const { apiKey } = await adminClient.query(apiKeyUserDocument, { id: createApiKey.entityId });
            if (!apiKey) throw new Error(`Expected API key ${name} to exist`);
            return apiKey.user.id;
        }

        beforeAll(async () => {
            await asGlobalSuperAdmin();
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Target', lastName: 'Customer', emailAddress: 'target@customer.test' },
                password: 'test',
            });
            if (!('id' in createCustomer) || !createCustomer.user) {
                throw new Error('Expected the customer to be created with a User');
            }
            customerUserId = createCustomer.user.id;
            defaultStoreKeyUserId = await createApiKeyUser(
                E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                DEFAULT_STORE_ID,
                'Default Store key',
            );
            secondStoreKeyUserId = await createApiKeyUser(
                secondStore.token,
                secondStore.storeId,
                'Second Store key',
            );
        });

        it('a Customer User cannot be granted a Role', async () => {
            await asGlobalSuperAdmin();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: customerUserId,
                        assignments: [{ roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                    },
                });
            }, 'No User with the id')();

            const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: customerUserId,
            });
            expect(roleAssignments.totalItems).toBe(0);
        });

        it('a Customer User cannot be the target of removeRolesFromUser', async () => {
            await assertThrowsWithMessage(async () => {
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: customerUserId,
                        assignments: [{ roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                    },
                });
            }, 'No User with the id')();
        });

        it('a soft-deleted Administrator cannot be granted a Role', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Deleted',
                    lastName: 'Target',
                    emailAddress: 'deleted-target@test.com',
                    password: 'test',
                    roleAssignments: [],
                },
            });
            await adminClient.query(deleteAdministratorDocument, { id: createAdministrator.id });

            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: createAdministrator.user.id,
                        assignments: [{ roleId: adminManagerRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                    },
                });
            }, 'No User with the id')();
        });

        it('an API-key User can be granted a Role while another Store is active', async () => {
            // A key belongs to no Store, so it is managed from any of them
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(secondStore.token);
            const scope = storeScope(secondStore.storeId);
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: defaultStoreKeyUserId,
                    assignments: [{ roleId: adminManagerRole.id, scope }],
                },
            });
            expect(
                assignRolesToUser.roleAssignments.some(
                    a => a.roleId === adminManagerRole.id && a.scope.storeId === secondStore.storeId,
                ),
            ).toBe(true);

            const { removeRolesFromUser } = await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: defaultStoreKeyUserId,
                    assignments: [{ roleId: adminManagerRole.id, scope }],
                },
            });
            expect(
                removeRolesFromUser.roleAssignments.some(
                    a => a.roleId === adminManagerRole.id && a.scope.storeId === secondStore.storeId,
                ),
            ).toBe(false);
        });

        it('an API-key User on the active Store needs UpdateApiKey', async () => {
            // storeAdmin holds UpdateAdministrator and the admin-manager Role's permissions on
            // second-store, but no ApiKey permission.
            await asStoreAdminOnSecondStore();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: secondStoreKeyUserId,
                        assignments: [
                            { roleId: adminManagerRole.id, scope: storeScope(secondStore.storeId) },
                        ],
                    },
                });
            }, 'You are not currently authorized to perform this action')();
        });

        it('an API-key User on the active Store can be granted a Role with UpdateApiKey', async () => {
            await asGlobalSuperAdmin();
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: defaultStoreKeyUserId,
                    assignments: [{ roleId: roleEditorRoleId, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });

            const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: defaultStoreKeyUserId,
            });
            expect(
                roleAssignments.items
                    .map(item => `${item.role.code}@${scopeLabel(fromOwner(item.scope))}`)
                    .sort(),
            ).toEqual(
                [
                    `${adminManagerRole.code}@STORE:${DEFAULT_STORE_ID}`,
                    `${ROLE_EDITOR_ROLE_CODE}@STORE:${DEFAULT_STORE_ID}`,
                ].sort(),
            );
        });
    });

    // The role-change event contract of the assignment model. RoleAssignmentEvent
    // (keyed on the User, listing each created or deleted RoleAssignment row) is emitted by every actor-made assignment write and
    // is the only role-change event: the legacy RoleChangeEvent was removed in v4.0.0.
    // AdministratorEvent also fires for the administrator mutations. Store creation writes
    // no assignment rows and so reports nothing.
    describe('event contract', () => {
        interface RecordedEvent {
            kind: 'RoleAssignmentEvent' | 'AdministratorEvent';
            type: string;
            userId: string;
            assignments?: Array<{ roleId: string; scope: Scope }>;
            input?: Array<{ roleId: string; scope: Scope }>;
        }
        const recorded: RecordedEvent[] = [];
        let subscription: Subscription;
        let roleA: ResultOf<typeof createRoleDocument>['createRole'];
        let roleB: ResultOf<typeof createRoleDocument>['createRole'];
        let eventAdmin: FragmentOf<typeof administratorFragment>;
        let legacyAdmin: FragmentOf<typeof administratorFragment>;
        let eventApiKeyId: string;
        let eventApiKeyUserId: string;

        const toApiId = (id: ID) => `T_${id}`;
        const fromServiceScope = (scope: { storeId: ID | null; sellerId: ID | null }): Scope =>
            scope.storeId != null
                ? storeScope(toApiId(scope.storeId))
                : scope.sellerId != null
                  ? sellerScope(toApiId(scope.sellerId))
                  : globalScope;
        const kindsOf = (events: RecordedEvent[]) => events.map(e => `${e.kind}:${e.type}`);
        const byRoleAndScope = (a: { roleId: string; scope: Scope }, b: { roleId: string; scope: Scope }) =>
            a.roleId.localeCompare(b.roleId) || scopeLabel(a.scope).localeCompare(scopeLabel(b.scope));

        beforeAll(async () => {
            await asGlobalSuperAdmin();
            subscription = server.app
                .get(EventBus)
                .filter<VendureEvent>(
                    e => e instanceof RoleAssignmentEvent || e instanceof AdministratorEvent,
                )
                .subscribe(event => {
                    if (event instanceof RoleAssignmentEvent) {
                        recorded.push({
                            kind: 'RoleAssignmentEvent',
                            type: event.type,
                            userId: toApiId(event.user.id),
                            assignments: event.entity.map(a => ({
                                roleId: toApiId(a.roleId),
                                scope: fromServiceScope(a),
                            })),
                            input: event.input?.map(pair => ({
                                roleId: toApiId(pair.roleId),
                                scope: fromServiceScope({
                                    storeId: pair.scope.kind === 'store' ? pair.scope.storeId : null,
                                    sellerId: pair.scope.kind === 'seller' ? pair.scope.sellerId : null,
                                }),
                            })),
                        });
                    } else if (event instanceof AdministratorEvent) {
                        recorded.push({
                            kind: 'AdministratorEvent',
                            type: event.type,
                            userId: toApiId(event.entity.user.id),
                        });
                    }
                });
            const { createRole: createdA } = await adminClient.query(createRoleDocument, {
                input: { code: 'event-role-a', description: '', permissions: [] },
            });
            roleA = createdA;
            const { createRole: createdB } = await adminClient.query(createRoleDocument, {
                input: { code: 'event-role-b', description: '', permissions: [] },
            });
            roleB = createdB;
            recorded.length = 0;
        });

        afterAll(() => {
            subscription.unsubscribe();
        });

        // Subscribers are notified once the mutation's transaction has committed, which can be
        // after the HTTP response has arrived, so wait until the stream has gone quiet.
        async function collectEvents(): Promise<RecordedEvent[]> {
            let previousLength: number;
            do {
                previousLength = recorded.length;
                await new Promise(resolve => setTimeout(resolve, 100));
            } while (recorded.length !== previousLength);
            const events = recorded.slice();
            recorded.length = 0;
            return events;
        }

        it('createAdministrator with roleAssignments emits RoleAssignmentEvent, then AdministratorEvent created', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Event',
                    lastName: 'Admin',
                    emailAddress: 'event-admin@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) },
                        { roleId: roleA.id, scope: storeScope(secondStore.storeId) },
                    ],
                },
            });
            eventAdmin = createAdministrator;

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:created', 'AdministratorEvent:created']);
            const [assigned] = events;
            expect(assigned.userId).toBe(eventAdmin.user.id);
            expect(assigned.assignments?.sort(byRoleAndScope)).toEqual(
                [
                    { roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) },
                    { roleId: roleA.id, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleAndScope),
            );
        });

        it('createAdministrator with the deprecated roleIds input without a Store emits a global RoleAssignmentEvent', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Legacy',
                    lastName: 'Admin',
                    emailAddress: 'legacy-event-admin@test.com',
                    password: 'test',
                    roleIds: [roleA.id],
                },
            });
            legacyAdmin = createAdministrator;

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:created', 'AdministratorEvent:created']);
            expect(events[0].assignments).toEqual([{ roleId: roleA.id, scope: globalScope }]);
        });

        it('assignRolesToUser emits RoleAssignmentEvent created but no AdministratorEvent', async () => {
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: roleA.id, scope: storeScope(secondStore.storeId) }],
                },
            });

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:created']);
            expect(events[0].userId).toBe(legacyAdmin.user.id);
            expect(events[0].assignments).toEqual([
                { roleId: roleA.id, scope: storeScope(secondStore.storeId) },
            ]);
            // The input is the pairs the write asked for
            expect(events[0].input).toEqual([{ roleId: roleA.id, scope: storeScope(secondStore.storeId) }]);
        });

        it('removeRolesFromUser emits RoleAssignmentEvent deleted but no AdministratorEvent', async () => {
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: roleA.id, scope: globalScope }],
                },
            });

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:deleted']);
            expect(events[0].assignments).toEqual([{ roleId: roleA.id, scope: globalScope }]);
            expect(events[0].input).toEqual([{ roleId: roleA.id, scope: globalScope }]);
        });

        // The role_assignment foreign key would cascade the rows away silently, so the delete
        // removes them first, reporting each holder's revocation like any other.
        it('deleteRole emits RoleAssignmentEvent deleted for each holder of the Role', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'event-role-deleted', description: '', permissions: [] },
            });
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [
                        { roleId: createRole.id, scope: storeScope(DEFAULT_STORE_ID) },
                        { roleId: createRole.id, scope: storeScope(secondStore.storeId) },
                    ],
                },
            });
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: eventAdmin.user.id,
                    assignments: [{ roleId: createRole.id, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });
            await collectEvents();

            await adminClient.query(deleteRoleDocument, { id: createRole.id });

            const events = (await collectEvents()).filter(e => e.kind === 'RoleAssignmentEvent');
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:deleted', 'RoleAssignmentEvent:deleted']);
            const legacyEvent = events.find(e => e.userId === legacyAdmin.user.id);
            expect(legacyEvent?.assignments?.sort(byRoleAndScope)).toEqual(
                [
                    { roleId: createRole.id, scope: storeScope(DEFAULT_STORE_ID) },
                    { roleId: createRole.id, scope: storeScope(secondStore.storeId) },
                ].sort(byRoleAndScope),
            );
            expect(events.find(e => e.userId === eventAdmin.user.id)?.assignments).toEqual([
                { roleId: createRole.id, scope: storeScope(DEFAULT_STORE_ID) },
            ]);
        });

        it('assigning a pair already held emits nothing', async () => {
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: roleA.id, scope: storeScope(secondStore.storeId) }],
                },
            });

            expect(await collectEvents()).toEqual([]);
        });

        it('removing a pair not held emits nothing', async () => {
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) }],
                },
            });

            expect(await collectEvents()).toEqual([]);
        });

        it("the deprecated roleIds input reports only the pairs changed in the request's Store", async () => {
            // eventAdmin holds role-a in the default Store and in the second Store. In
            // the second Store, replacing the Roles with role-b revokes role-a in its Store;
            // the default Store row is untouched and must not be reported.
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.query(updateAdministratorDocument, {
                input: { id: eventAdmin.id, roleIds: [roleB.id] },
            });
            adminClient.setSalesChannelToken(null);

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual([
                'RoleAssignmentEvent:created',
                'RoleAssignmentEvent:deleted',
                'AdministratorEvent:updated',
            ]);
            expect(events[0].assignments).toEqual([
                { roleId: roleB.id, scope: storeScope(secondStore.storeId) },
            ]);
            expect(events[1].assignments).toEqual([
                { roleId: roleA.id, scope: storeScope(secondStore.storeId) },
            ]);
            expect(events[0].userId).toBe(eventAdmin.user.id);

            const assignments = await getUserRoleAssignments(eventAdmin.id);
            expect(assignments).toContainEqual({
                roleCode: roleA.code,
                scope: storeScope(DEFAULT_STORE_ID),
            });
        });

        it('a no-op roleIds update emits only AdministratorEvent updated', async () => {
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.query(updateAdministratorDocument, {
                input: { id: eventAdmin.id, roleIds: [roleB.id] },
            });
            adminClient.setSalesChannelToken(null);

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['AdministratorEvent:updated']);
        });

        // Without a Store, roleIds replaces the global assignments, as the v3 grants on
        // the default Store are migrated to global assignments by default
        it('the deprecated roleIds input without a Store replaces the global assignments only', async () => {
            await adminClient.query(updateAdministratorDocument, {
                input: { id: eventAdmin.id, roleIds: [roleB.id] },
            });
            await adminClient.query(updateAdministratorDocument, {
                input: { id: eventAdmin.id, roleIds: [] },
            });

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual([
                'RoleAssignmentEvent:created',
                'AdministratorEvent:updated',
                'RoleAssignmentEvent:deleted',
                'AdministratorEvent:updated',
            ]);
            expect(events[0].assignments).toEqual([{ roleId: roleB.id, scope: globalScope }]);
            expect(events[2].assignments).toEqual([{ roleId: roleB.id, scope: globalScope }]);
            const assignments = await getUserRoleAssignments(eventAdmin.id);
            expect(assignments).toEqual(
                expect.arrayContaining([
                    { roleCode: roleA.code, scope: storeScope(DEFAULT_STORE_ID) },
                    { roleCode: roleB.code, scope: storeScope(secondStore.storeId) },
                ]),
            );
            expect(assignments).toHaveLength(2);
        });

        it('createApiKey emits RoleAssignmentEvent keyed on the API-key user', async () => {
            const { createApiKey } = await adminClient.query(createApiKeyDocument, {
                input: {
                    roleAssignments: [{ roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) }],
                    translations: [{ languageCode: LanguageCode.en, name: 'Event API Key' }],
                },
            });
            eventApiKeyId = createApiKey.entityId;

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:created']);
            expect(events[0].userId).not.toBe(eventAdmin.user.id);
            expect(events[0].userId).not.toBe(legacyAdmin.user.id);
            expect(events[0].assignments).toEqual([
                { roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) },
            ]);
            eventApiKeyUserId = events[0].userId;
        });

        it('deleteApiKeys removes the API-key user assignments and emits RoleAssignmentEvent deleted', async () => {
            const { roleAssignments: before } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: eventApiKeyUserId,
            });
            expect(before.totalItems).toBe(1);

            const { deleteApiKeys } = await adminClient.query(deleteApiKeysDocument, {
                ids: [eventApiKeyId],
            });
            expect(deleteApiKeys[0].result).toBe(DeletionResult.DELETED);

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:deleted']);
            expect(events[0].userId).toBe(eventApiKeyUserId);
            expect(events[0].assignments).toEqual([
                { roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) },
            ]);

            const { roleAssignments: after } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: eventApiKeyUserId,
            });
            expect(after.totalItems).toBe(0);
        });

        it('creating a Store writes no assignments and emits no RoleAssignmentEvent', async () => {
            const createdStore = await createStore(adminClient, {
                code: 'event-store',
                token: 'event-store-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });

            const events = await collectEvents();
            expect(events).toEqual([]);
            const { roleAssignments } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: legacyAdmin.user.id,
            });
            expect(roleAssignments.items.some(a => a.scope.storeId === createdStore.storeId)).toBe(false);
        });

        it('a SuperAdmin grant and removal each report the single global pair', async () => {
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });

            const assigned = await collectEvents();
            expect(kindsOf(assigned)).toEqual(['RoleAssignmentEvent:created']);
            expect(assigned[0].assignments).toEqual([{ roleId: superAdminRoleId, scope: globalScope }]);

            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [{ roleId: superAdminRoleId, scope: globalScope }],
                },
            });

            const removed = await collectEvents();
            expect(kindsOf(removed)).toEqual(['RoleAssignmentEvent:deleted']);
            expect(removed[0].assignments).toEqual([{ roleId: superAdminRoleId, scope: globalScope }]);
        });

        // Deleting a Store removes the assignments in it with an event per holder, and
        // deletes the Roles it owns.
        it('deleteStore emits RoleAssignmentEvent deleted for the assignments in the Store', async () => {
            const createdStore = await createStore(adminClient, {
                code: 'event-deleted-store',
                token: 'event-deleted-store-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            adminClient.setSalesChannelToken(createdStore.token);
            const { createRole: storeRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'event-store-role', description: '', permissions: [] },
            });
            adminClient.setSalesChannelToken(null);
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: legacyAdmin.user.id,
                    assignments: [
                        { roleId: roleA.id, scope: storeScope(createdStore.storeId) },
                        { roleId: storeRole.id, scope: storeScope(createdStore.storeId) },
                    ],
                },
            });
            await collectEvents();

            const { deleteStore } = await adminClient.query(deleteStoreDocument, {
                id: createdStore.storeId,
            });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);

            const events = (await collectEvents()).filter(e => e.kind === 'RoleAssignmentEvent');
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:deleted']);
            expect(events[0].userId).toBe(legacyAdmin.user.id);
            expect(events[0].assignments?.sort(byRoleAndScope)).toEqual(
                [
                    { roleId: roleA.id, scope: storeScope(createdStore.storeId) },
                    { roleId: storeRole.id, scope: storeScope(createdStore.storeId) },
                ].sort(byRoleAndScope),
            );
            // Removing every assignment in a Store names no pairs
            expect(events[0].input).toBeUndefined();
            const { roles } = await adminClient.query(rolesDocument);
            expect(roles.items.map(r => r.code)).not.toContain('event-store-role');
        });

        it('deleteAdministrator removes the assignments and emits RoleAssignmentEvent deleted, then AdministratorEvent deleted', async () => {
            // drop role-b, so that eventAdmin holds role-a in the default Store only
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: eventAdmin.user.id,
                    assignments: [{ roleId: roleB.id, scope: storeScope(secondStore.storeId) }],
                },
            });
            await collectEvents();
            const { roleAssignments: before } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: eventAdmin.user.id,
            });
            expect(before.totalItems).toBe(1);

            const { deleteAdministrator } = await adminClient.query(deleteAdministratorDocument, {
                id: eventAdmin.id,
            });
            expect(deleteAdministrator.result).toBe(DeletionResult.DELETED);

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['RoleAssignmentEvent:deleted', 'AdministratorEvent:deleted']);
            expect(events[0].userId).toBe(eventAdmin.user.id);
            expect(events[0].assignments).toEqual([
                { roleId: roleA.id, scope: storeScope(DEFAULT_STORE_ID) },
            ]);

            const { roleAssignments: after } = await adminClient.query(roleAssignmentsOfUserDocument, {
                userId: eventAdmin.user.id,
            });
            expect(after.totalItems).toBe(0);
        });

        it('deleteAdministrator of an administrator holding no assignments emits AdministratorEvent deleted only', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Roleless',
                    lastName: 'Admin',
                    emailAddress: 'roleless-admin@test.com',
                    password: 'test',
                    roleAssignments: [],
                },
            });
            await collectEvents();

            const { deleteAdministrator } = await adminClient.query(deleteAdministratorDocument, {
                id: createAdministrator.id,
            });
            expect(deleteAdministrator.result).toBe(DeletionResult.DELETED);

            const events = await collectEvents();
            expect(kindsOf(events)).toEqual(['AdministratorEvent:deleted']);
        });
    });

    describe('deprecated assignRoleToAdministrator and updateAdministrator(roleIds) scope checks', () => {
        it('requires UpdateAdministrator at the target scope for assignRoleToAdministrator and updateAdministrator(roleIds)', async () => {
            await asGlobalSuperAdmin();
            const { createRole: catalogRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'scope-check-catalog-role',
                    description: '',
                    permissions: [Permission.ReadProduct],
                },
            });
            const { createRole: adminUpdaterRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'scope-check-admin-updater',
                    description: '',
                    permissions: [Permission.ReadAdministrator, Permission.UpdateAdministrator],
                },
            });
            const { createRole: readAdminRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'scope-check-admin-reader',
                    description: '',
                    permissions: [Permission.ReadAdministrator],
                },
            });
            // Actor holds UpdateAdministrator in secondStore ONLY, plus ReadProduct and
            // ReadAdministrator globally (so they can manage a target holding catalogRole in
            // secondStore and reach global/default context, but lack global UpdateAdministrator).
            const actorEmail = 'partial-admin-updater@test.com';
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Partial',
                    lastName: 'Updater',
                    emailAddress: actorEmail,
                    password: 'test',
                    roleAssignments: [
                        { roleId: adminUpdaterRole.id, scope: storeScope(secondStore.storeId) },
                        { roleId: catalogRole.id, scope: globalScope },
                        { roleId: readAdminRole.id, scope: globalScope },
                    ],
                },
            });
            const { createAdministrator: targetAdmin } = await adminClient.query(
                createAdministratorDocument,
                {
                    input: {
                        firstName: 'Target',
                        lastName: 'Admin',
                        emailAddress: 'scope-check-target@test.com',
                        password: 'test',
                        roleAssignments: [{ roleId: catalogRole.id, scope: storeScope(secondStore.storeId) }],
                    },
                },
            );

            // In secondStore (where actor holds UpdateAdministrator), assigning a Store-2 role works,
            // but trying to grant SuperAdmin (which resolves to global scope) is forbidden before grant checks.
            adminClient.setSalesChannelToken(secondStore.token);
            await adminClient.asUserWithCredentials(actorEmail, 'test');
            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRoleToAdministratorDocument, {
                    administratorId: targetAdmin.id,
                    roleId: superAdminRoleId,
                });
            }, 'You are not currently authorized to perform this action')();

            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateAdministratorDocument, {
                    input: {
                        id: targetAdmin.id,
                        roleIds: [catalogRole.id, superAdminRoleId],
                    },
                });
            }, 'You are not currently authorized to perform this action')();

            // Service-level check: even with a global ctx (e.g. direct service invocation or a
            // global context without global UpdateAdministrator), both assignRole and
            // replaceRolesFromRoleIds enforce UpdateAdministrator at the global scope.
            const connection = server.app.get(TransactionalConnection);
            const actorUser = await connection.rawConnection
                .getRepository(User)
                .findOneOrFail({ where: { identifier: actorEmail } });
            const globalCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', user: actorUser, isGlobal: true });
            const adminService = server.app.get(AdministratorService);
            const targetId = targetAdmin.id.replace('T_', '');
            const catalogRoleId = catalogRole.id.replace('T_', '');
            await assertThrowsWithMessage(async () => {
                await adminService.assignRole(globalCtx, targetId, catalogRoleId);
            }, 'error.forbidden')();
            await assertThrowsWithMessage(async () => {
                await adminService.update(globalCtx, {
                    id: targetId,
                    firstName: 'ShouldNotPersist',
                    roleIds: [catalogRoleId],
                });
            }, 'error.forbidden')();
            // Verify upfront scope check prevented partial writes outside a transaction (NGL-1)
            const persisted = await connection.rawConnection
                .getRepository(Administrator)
                .findOneOrFail({ where: { id: targetId } });
            expect(persisted.firstName).toBe('Target');
        });
    });

    function byRoleCodeAndScope(
        a: { roleCode: string; scope: Scope },
        b: { roleCode: string; scope: Scope },
    ) {
        return a.roleCode.localeCompare(b.roleCode) || scopeLabel(a.scope).localeCompare(scopeLabel(b.scope));
    }

    function toRoleCodeAndScope(assignments: Array<{ role: { code: string }; scope: OwnerResult }>) {
        return assignments.map(assignment => ({
            roleCode: assignment.role.code,
            scope: fromOwner(assignment.scope),
        }));
    }

    const rolesDocument = graphql(`
        query RoleAssignmentSpecRoles {
            roles {
                items {
                    id
                    code
                }
            }
        }
    `);

    async function getUserRoleAssignments(
        administratorId: string,
    ): Promise<Array<{ roleCode: string; scope: Scope }>> {
        const { administrator } = await adminClient.query(administratorRoleAssignmentsDocument, {
            id: administratorId,
        });
        return toRoleCodeAndScope(administrator?.user.roleAssignments ?? []);
    }
});

type Scope = typeof globalScope | ReturnType<typeof storeScope> | ReturnType<typeof sellerScope>;
interface OwnerResult {
    kind: string;
    storeId?: string | null;
    sellerId?: string | null;
}

/** The scope of an Admin API Owner result, in the OwnerInput shape the tests write. */
function fromOwner(owner: OwnerResult): Scope {
    if (owner.kind === 'STORE' && owner.storeId) {
        return storeScope(owner.storeId);
    }
    if (owner.kind === 'SELLER' && owner.sellerId) {
        return sellerScope(owner.sellerId);
    }
    return globalScope;
}

function scopeLabel(scope: Scope): string {
    if (scope.kind === 'GLOBAL') {
        return 'GLOBAL';
    }
    return scope.kind === 'STORE' ? `STORE:${scope.storeId}` : `SELLER:${scope.sellerId}`;
}

const administratorRoleAssignmentsDocument = graphql(`
    query AdministratorRoleAssignments($id: ID!) {
        administrator(id: $id) {
            id
            user {
                id
                roleAssignments {
                    role {
                        code
                    }
                    scope {
                        kind
                        storeId
                        sellerId
                    }
                }
            }
        }
    }
`);

const administratorUserRolesDocument = graphql(`
    query AdministratorUserRoles($id: ID!) {
        administrator(id: $id) {
            id
            user {
                id
                roles {
                    code
                }
            }
        }
    }
`);

const roleAssignmentsOfUserDocument = graphql(`
    query RoleAssignmentsOfUser($userId: String!) {
        roleAssignments(options: { filter: { userId: { eq: $userId } } }) {
            items {
                roleId
                scope {
                    kind
                    storeId
                    sellerId
                }
                role {
                    code
                }
            }
            totalItems
        }
    }
`);

const allRoleAssignmentsDocument = graphql(`
    query AllRoleAssignments {
        roleAssignments {
            items {
                roleId
                scope {
                    kind
                    storeId
                    sellerId
                }
                role {
                    code
                }
            }
            totalItems
        }
    }
`);

const createApiKeyDocument = graphql(`
    mutation CreateApiKeyForEventContract($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

const apiKeyUserDocument = graphql(`
    query ApiKeyUserForAssignmentTargets($id: ID!) {
        apiKey(id: $id) {
            id
            user {
                id
            }
        }
    }
`);

const deleteApiKeysDocument = graphql(`
    mutation DeleteApiKeysForEventContract($ids: [ID!]!) {
        deleteApiKeys(ids: $ids) {
            result
        }
    }
`);

const deleteRoleDocument = graphql(`
    mutation DeleteRoleForEvents($id: ID!) {
        deleteRole(id: $id) {
            result
        }
    }
`);

const createSellerDocument = graphql(`
    mutation CreateSellerForRoleAssignments($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const deleteSellerDocument = graphql(`
    mutation DeleteSellerForRoleAssignments($id: ID!) {
        deleteSeller(id: $id) {
            result
            message
        }
    }
`);

const assignRoleToAdministratorDocument = graphql(`
    mutation AssignRoleToAdministratorScopeCheck($administratorId: ID!, $roleId: ID!) {
        assignRoleToAdministrator(administratorId: $administratorId, roleId: $roleId) {
            id
        }
    }
`);
