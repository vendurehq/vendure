/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { ROLE_EDITOR_ROLE_CODE, SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { Role, TransactionalConnection } from '@vendure/core';
import {
    CreatedStore,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import { fail } from 'assert';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { administratorFragment, roleFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    assignRolesToUserDocument,
    createAdministratorDocument,
    createRoleDocument,
    deleteAdministratorDocument,
    getAdministratorsDocument,
    removeRolesFromUserDocument,
    updateRoleDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { globalScope, storeScope } from './utils/role-scope';

const deleteStoreDocument = graphql(`
    mutation DeleteStoreForRoleSpec($id: ID!) {
        deleteStore(id: $id) {
            result
        }
    }
`);

const getStoresDocument = graphql(`
    query GetStoresForRoleSpec {
        stores {
            items {
                id
                code
            }
        }
    }
`);

/** The token of a request in a global context: no Store, no SalesChannel. */
const GLOBAL_CONTEXT = null;

describe('Role resolver', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    let createdRole: FragmentOf<typeof roleFragment>;
    let defaultRoles: Array<FragmentOf<typeof roleFragment>>;
    let secondChannel: CreatedStore;
    let limitedAdmin: FragmentOf<typeof administratorFragment>;
    let adminManagerRole: ResultOf<typeof createRoleDocument>['createRole'];
    let orderReaderRole: ResultOf<typeof createRoleDocument>['createRole'];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /** The Administrator's assignments as `roleCode@GLOBAL` or `roleCode@STORE:id`. */
    async function getAssignmentScopes(administratorId: string): Promise<string[]> {
        const { administrator } = await adminClient.query(administratorAssignmentScopesDocument, {
            id: administratorId,
        });
        return (administrator?.user.roleAssignments ?? []).map(({ role, scope }) =>
            scope.kind === 'GLOBAL'
                ? `${role.code}@GLOBAL`
                : `${role.code}@${scope.kind}:${String(scope.storeId ?? scope.sellerId)}`,
        );
    }

    it('roles', async () => {
        const result = await adminClient.query(getRolesDocument);

        defaultRoles = result.roles.items;
        // The two system roles: SuperAdmin, RoleEditor. There is no Customer role: customer
        // permissions are membership-derived (Authenticated on every member channel).
        expect(result.roles.items.length).toBe(2);
        expect(result.roles.totalItems).toBe(2);
        expect(result.roles.items.map(r => r.code).sort()).toEqual(
            [SUPER_ADMIN_ROLE_CODE, ROLE_EDITOR_ROLE_CODE].sort(),
        );
    });

    it('createRole with invalid permission', async () => {
        try {
            await adminClient.query(createRoleDocument, {
                input: {
                    code: 'test',
                    description: 'test role',
                    permissions: ['ReadCatalogx' as any],
                },
            });
            fail('Should have thrown');
        } catch (e: any) {
            expect(e.response.errors[0]?.extensions.code).toBe('BAD_USER_INPUT');
        }
    });

    it('createRole with no permissions includes Authenticated', async () => {
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'test',
                description: 'test role',
                permissions: [],
            },
        });

        expect(createRole).toEqual({
            code: 'test',
            description: 'test role',
            id: 'T_3',
            permissions: [Permission.Authenticated],
        });
    });

    it('createRole deduplicates permissions', async () => {
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'test2',
                description: 'test role2',
                permissions: [Permission.ReadSettings, Permission.ReadSettings],
            },
        });

        expect(createRole).toEqual({
            code: 'test2',
            description: 'test role2',
            id: 'T_4',
            permissions: [Permission.Authenticated, Permission.ReadSettings],
        });
    });

    it('createRole with permissions', async () => {
        const result = await adminClient.query(createRoleDocument, {
            input: {
                code: 'test',
                description: 'test role',
                permissions: [Permission.ReadCustomer, Permission.UpdateCustomer],
            },
        });

        createdRole = result.createRole;
        expect(createdRole).toEqual({
            code: 'test',
            description: 'test role',
            id: 'T_5',
            permissions: [Permission.Authenticated, Permission.ReadCustomer, Permission.UpdateCustomer],
        });
    });

    it('role', async () => {
        const result = await adminClient.query(getRoleDocument, {
            id: createdRole.id,
        });
        expect(result.role).toEqual(createdRole);
    });

    describe('updateRole', () => {
        it('updates role', async () => {
            const result = await adminClient.query(updateRoleDocument, {
                input: {
                    id: createdRole.id,
                    code: 'test-modified',
                    description: 'test role modified',
                    permissions: [
                        Permission.ReadCustomer,
                        Permission.UpdateCustomer,
                        Permission.DeleteCustomer,
                    ],
                },
            });

            expect(result.updateRole).toEqual({
                code: 'test-modified',
                description: 'test role modified',
                id: 'T_5',
                permissions: [
                    Permission.Authenticated,
                    Permission.ReadCustomer,
                    Permission.UpdateCustomer,
                    Permission.DeleteCustomer,
                ],
            });
        });

        it('works with partial input', async () => {
            const result = await adminClient.query(updateRoleDocument, {
                input: {
                    id: createdRole.id,
                    code: 'test-modified-again',
                },
            });

            expect(result.updateRole.code).toBe('test-modified-again');
            expect(result.updateRole.description).toBe('test role modified');
            expect(result.updateRole.permissions).toEqual([
                Permission.Authenticated,
                Permission.ReadCustomer,
                Permission.UpdateCustomer,
                Permission.DeleteCustomer,
            ]);
        });

        it('deduplicates permissions', async () => {
            const result = await adminClient.query(updateRoleDocument, {
                input: {
                    id: createdRole.id,
                    permissions: [
                        Permission.Authenticated,
                        Permission.Authenticated,
                        Permission.ReadCustomer,
                        Permission.ReadCustomer,
                    ],
                },
            });

            expect(result.updateRole.permissions).toEqual([
                Permission.Authenticated,
                Permission.ReadCustomer,
            ]);
        });

        it(
            'does not allow setting non-assignable permissions - Owner',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: createdRole.id,
                        permissions: [Permission.Owner],
                    },
                });
            }, 'The permission "Owner" may not be assigned'),
        );

        it(
            'does not allow setting non-assignable permissions - Public',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: createdRole.id,
                        permissions: [Permission.Public],
                    },
                });
            }, 'The permission "Public" may not be assigned'),
        );

        it(
            'does not allow setting SuperAdmin permission',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: createdRole.id,
                        permissions: [Permission.SuperAdmin],
                    },
                });
            }, 'The permission "SuperAdmin" may not be assigned'),
        );

        it(
            'is not allowed for SuperAdmin role',
            assertThrowsWithMessage(async () => {
                const superAdminRole = defaultRoles.find(r => r.code === SUPER_ADMIN_ROLE_CODE);
                if (!superAdminRole) {
                    fail('Could not find SuperAdmin role');
                    return;
                }
                return adminClient.query(updateRoleDocument, {
                    input: {
                        id: superAdminRole.id,
                        code: 'superadmin-modified',
                        description: 'superadmin modified',
                        permissions: [Permission.Authenticated],
                    },
                });
            }, `The role "${SUPER_ADMIN_ROLE_CODE}" cannot be modified`),
        );

        it(
            'is not allowed for RoleEditor role',
            assertThrowsWithMessage(async () => {
                const roleEditorRole = defaultRoles.find(r => r.code === ROLE_EDITOR_ROLE_CODE);
                if (!roleEditorRole) {
                    fail('Could not find RoleEditor role');
                    return;
                }
                return adminClient.query(updateRoleDocument, {
                    input: {
                        id: roleEditorRole.id,
                        code: 'role-editor-modified',
                        description: 'role editor modified',
                        permissions: [Permission.Authenticated],
                    },
                });
            }, `The role "${ROLE_EDITOR_ROLE_CODE}" cannot be modified`),
        );
    });

    it(
        'deleteRole is not allowed for SuperAdmin role',
        assertThrowsWithMessage(async () => {
            const superAdminRole = defaultRoles.find(r => r.code === SUPER_ADMIN_ROLE_CODE);
            if (!superAdminRole) {
                fail('Could not find Customer role');
                return;
            }
            return adminClient.query(deleteRoleDocument, {
                id: superAdminRole.id,
            });
        }, `The role "${SUPER_ADMIN_ROLE_CODE}" cannot be deleted`),
    );

    it(
        'deleteRole is not allowed for RoleEditor role',
        assertThrowsWithMessage(async () => {
            const roleEditorRole = defaultRoles.find(r => r.code === ROLE_EDITOR_ROLE_CODE);
            if (!roleEditorRole) {
                fail('Could not find RoleEditor role');
                return;
            }
            return adminClient.query(deleteRoleDocument, {
                id: roleEditorRole.id,
            });
        }, `The role "${ROLE_EDITOR_ROLE_CODE}" cannot be deleted`),
    );

    it('deleteRole deletes a role', async () => {
        const { deleteRole } = await adminClient.query(deleteRoleDocument, {
            id: createdRole.id,
        });

        expect(deleteRole.result).toBe(DeletionResult.DELETED);

        const { role } = await adminClient.query(getRoleDocument, {
            id: createdRole.id,
        });
        expect(role).toBeNull();
    });

    // https://github.com/vendurehq/vendure/issues/1874
    describe('role escalation', () => {
        let adminCreatorRole: ResultOf<typeof createRoleDocument>['createRole'];
        let adminCreatorAdministrator: FragmentOf<typeof administratorFragment>;
        let unheldRole: ResultOf<typeof createRoleDocument>['createRole'];

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();

            secondChannel = await createStore(adminClient, {
                code: 'second-channel',
                token: 'second-channel-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });

            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'second-channel-admin-manager',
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

            // RoleEditor is an explicit grant: the limited admin receives it on second-channel
            // alongside the admin-manager role.
            const roleEditorRole = defaultRoles.find(r => r.code === ROLE_EDITOR_ROLE_CODE)!;
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'channel2',
                    lastName: 'admin manager',
                    emailAddress: 'channel2@test.com',
                    roleAssignments: [
                        { roleId: createRole.id, scope: storeScope(secondChannel.storeId) },
                        { roleId: roleEditorRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                    password: 'test',
                },
            });
            limitedAdmin = createAdministrator;

            const { createRole: createRole2 } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'second-channel-order-manager',
                    description: '',
                    permissions: [Permission.ReadOrder],
                },
            });

            orderReaderRole = createRole2;

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials(limitedAdmin.emailAddress, 'test');
        });

        // A Role is visible iff the actor holds ReadRole at its owner scope, or may grant it
        // somewhere. All Roles so far were created in the default (global) context, so they are
        // global Roles, and the limited admin holds RoleEditor in the second Store only.
        it('limited admin sees the Roles it owns or may grant', async () => {
            const result = await adminClient.query(getRolesDocument);

            // - second-channel-admin-manager: grantable on second-channel -> visible
            // - test: carries only Authenticated, grantable anywhere -> visible
            // - second-channel-order-manager, test2: permissions not held -> hidden, although
            //   they have no assignments
            // - system roles (SuperAdmin, RoleEditor): bypass the gate since they
            //   cannot be modified or deleted anyway -> always visible
            const roleCodes = result.roles.items.map(r => r.code).sort();
            expect(roleCodes).toEqual(
                [ROLE_EDITOR_ROLE_CODE, SUPER_ADMIN_ROLE_CODE, 'second-channel-admin-manager', 'test'].sort(),
            );
        });

        // System roles are not editable through the API, so the gate does not apply to
        // reading them: they are visible in every Store.
        it('limited admin can view system roles regardless of channel assignments', async () => {
            const superAdminRole = defaultRoles.find(r => r.code === SUPER_ADMIN_ROLE_CODE)!;
            const result = await adminClient.query(getRoleDocument, { id: superAdminRole.id });

            expect(result.role?.code).toBe(SUPER_ADMIN_ROLE_CODE);
        });

        // A global Role is not readable through RoleEditor in one Store, whether or not it has
        // assignments.
        it('limited admin cannot view a global Role with zero assignments it may not grant', async () => {
            const result = await adminClient.query(getRoleDocument, { id: orderReaderRole.id });

            expect(result.role).toBeNull();
        });

        it(
            'limited admin cannot create Role with SuperAdmin permission',
            assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'evil-superadmin',
                        description: '',
                        permissions: [Permission.SuperAdmin],
                    },
                });
            }, 'The permission "SuperAdmin" may not be assigned'),
        );

        it(
            'limited admin cannot create Administrator with SuperAdmin role',
            assertThrowsWithMessage(async () => {
                const superAdminRole = defaultRoles.find(r => r.code === SUPER_ADMIN_ROLE_CODE)!;
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Dr',
                        lastName: 'Evil',
                        emailAddress: 'drevil@test.com',
                        roleAssignments: [{ roleId: superAdminRole.id, scope: globalScope }],
                        password: 'test',
                    },
                });
                // SuperAdmin is assigned globally, where the limited admin lacks CreateAdministrator
            }, 'You are not currently authorized to perform this action'),
        );

        // The permission-envelope rule: a Role may only carry permissions the actor holds.
        // Without it a RoleEditor holder could write any permission into a Role they hold
        // themselves and receive it on their next request.
        it(
            'limited admin cannot create a Role with permissions it does not itself hold',
            assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'escalated-order-manager',
                        description: '',
                        permissions: [Permission.ReadOrder],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it(
            'limited admin cannot create Administrator with a Role with greater permissions than they themselves have',
            assertThrowsWithMessage(async () => {
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Dr',
                        lastName: 'Evil',
                        emailAddress: 'drevil@test.com',
                        roleAssignments: [
                            { roleId: orderReaderRole.id, scope: storeScope(secondChannel.storeId) },
                        ],
                        password: 'test',
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it('limited admin can create Role with permissions it itself has', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'good-admin-creator',
                    description: '',
                    permissions: [Permission.CreateAdministrator],
                },
            });

            expect(createRole.code).toBe('good-admin-creator');
            adminCreatorRole = createRole;
        });

        it('limited admin can create Administrator with permissions it itself has', async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Admin',
                    lastName: 'Creator',
                    emailAddress: 'admincreator@test.com',
                    roleAssignments: [
                        { roleId: adminCreatorRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                    password: 'test',
                },
            });

            expect(createAdministrator.emailAddress).toBe('admincreator@test.com');
            adminCreatorAdministrator = createAdministrator;
        });

        // second-channel-admin-manager is a global Role, so RoleEditor in the second Store does
        // not let the limited admin edit it, although they hold it themselves: that needs
        // UpdateRole globally.
        it(
            'limited admin cannot edit a global Role it holds itself',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: adminManagerRole.id,
                        permissions: [
                            Permission.CreateAdministrator,
                            Permission.ReadAdministrator,
                            Permission.UpdateAdministrator,
                            Permission.DeleteAdministrator,
                            Permission.ReadOrder,
                        ],
                    },
                });
            }, 'Active user does not have permission to manage the role "second-channel-admin-manager"'),
        );

        // A global Role with no assignments is out of reach too: it is not even readable.
        it(
            'limited admin cannot update a global Role with no assignments',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: orderReaderRole.id,
                        permissions: [Permission.ReadOrder, Permission.ReadCustomer],
                    },
                });
            }, 'No Role with the id'),
        );

        // The envelope rule on updateRole, for a Role the actor's Store owns: good-admin-creator
        // was created in the second Channel's context, so its Store owns it. Adding a permission
        // the actor does not hold there is refused.
        it(
            'limited admin cannot add permissions it does not hold to a Role its Store owns',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: adminCreatorRole.id,
                        permissions: [Permission.CreateAdministrator, Permission.ReadOrder],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it('limited admin can update a Role it manages with permissions it holds', async () => {
            const result = await adminClient.query(updateRoleDocument, {
                input: {
                    id: adminCreatorRole.id,
                    description: 'creates administrators',
                    permissions: [Permission.CreateAdministrator, Permission.ReadAdministrator],
                },
            });

            expect(result.updateRole.description).toBe('creates administrators');
            expect(result.updateRole.permissions).toEqual([
                Permission.Authenticated,
                Permission.CreateAdministrator,
                Permission.ReadAdministrator,
            ]);
        });

        // A Role the actor could not grant is refused even when it has no assignments and is
        // therefore readable.
        it('limited admin cannot grant a Role it does not hold via assignRolesToUser', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'unheld-role', description: '', permissions: [Permission.ReadOrder] },
            });
            unheldRole = createRole;

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials(limitedAdmin.emailAddress, 'test');
            await assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: limitedAdmin.user.id,
                        assignments: [{ roleId: unheldRole.id, scope: storeScope(secondChannel.storeId) }],
                    },
                });
            }, 'Active user does not have sufficient permissions')();
        });

        it(
            'limited admin cannot update Administrator with Role containing permissions it itself lacks',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: adminCreatorAdministrator.user.id,
                        assignments: [
                            { roleId: orderReaderRole.id, scope: storeScope(secondChannel.storeId) },
                        ],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );
    });

    // The Role CRUD gate: an actor may read, update or delete a Role iff they hold the
    // corresponding Role CRUD permission at the Role's owner scope. A global Role is gated
    // globally, so RoleEditor in a Store is not enough, wherever the Role is assigned.
    describe('role CRUD gate', () => {
        const DEFAULT_CHANNEL_ID = 'T_1';
        let globalCustomerRole: ResultOf<typeof createRoleDocument>['createRole'];
        let roleEditorRole: FragmentOf<typeof roleFragment>;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            roleEditorRole = defaultRoles.find(r => r.code === ROLE_EDITOR_ROLE_CODE)!;

            // A global Role, assigned in two Stores
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'global-customer-reader',
                    description: '',
                    permissions: [Permission.ReadCustomer],
                },
            });
            globalCustomerRole = createRole;
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Cross',
                    lastName: 'Store',
                    emailAddress: 'cross@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: globalCustomerRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) },
                        { roleId: globalCustomerRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                },
            });
        });

        // A Store-1-only admin in the default Store acts in Store 1 (isGlobal === false), so
        // creating a Role creates a Store 1-owned Role rather than a global Role, and global-only
        // permissions or global Role edits remain denied.
        it('a Store-only admin in the default Store creates a Store 1 Role, not a global Role', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Default',
                    lastName: 'Store Editor',
                    emailAddress: 'default-store-editor@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: roleEditorRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) },
                        { roleId: globalCustomerRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) },
                    ],
                },
            });

            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await adminClient.asUserWithCredentials('default-store-editor@test.com', 'test');
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'store-1-owned-role',
                    description: '',
                    permissions: [Permission.ReadCustomer],
                },
            });
            // Owned by Store 1 (the default Store), NOT global
            const stored = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Role)
                .findOneOrFail({ where: { code: 'store-1-owned-role' } });
            expect(stored.ownerStoreId).toBe(1);
            expect(stored.ownerSellerId).toBeNull();

            // Still cannot edit a global Role
            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: { id: globalCustomerRole.id, description: 'hijacked' },
                });
            }, 'Active user does not have permission to manage the role')();

            // Clean up so later exact list assertions remain unaffected
            await adminClient.query(deleteRoleDocument, { id: createRole.id });
        });

        it('an administrator without RoleEditor is denied role CRUD but can list the Roles it could grant', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'No',
                    lastName: 'RoleEditor',
                    emailAddress: 'no-role-editor@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: adminManagerRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                },
            });

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials('no-role-editor@test.com', 'test');
            // The roles query is open to ReadAdministrator holders so that an administrator
            // who manages other administrators can pick the Roles to grant. Visible are the
            // system roles and the Roles whose permission list the actor holds in at least
            // one Store.
            const { roles } = await adminClient.query(getRolesDocument);
            expect(roles.items.map(r => r.code).sort()).toEqual(
                [
                    ROLE_EDITOR_ROLE_CODE,
                    SUPER_ADMIN_ROLE_CODE,
                    'good-admin-creator',
                    'second-channel-admin-manager',
                    'test',
                ].sort(),
            );
            await assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: { code: 'no-create-role', description: '', permissions: [] },
                });
            }, 'You are not currently authorized to perform this action')();
        });

        it('RoleEditor in a Store cannot see a global Role it may not grant', async () => {
            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials(limitedAdmin.emailAddress, 'test');

            const { role } = await adminClient.query(getRoleDocument, { id: globalCustomerRole.id });
            expect(role).toBeNull();
        });

        it('update and delete of such a Role are denied as not found', async () => {
            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: { id: globalCustomerRole.id, description: 'hijacked' },
                });
            }, 'No Role with the id')();
            await assertThrowsWithMessage(async () => {
                await adminClient.query(deleteRoleDocument, { id: globalCustomerRole.id });
            }, 'No Role with the id')();
        });

        // The denial surface of the gate itself (as opposed to the read gate hiding the
        // Role, or the grant guard on assignment writes): an actor who holds ReadRole
        // globally, but UpdateRole only in a Store.
        it('gate denial is distinguishable from a grant-guard denial', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'role-reader', description: '', permissions: [Permission.ReadRole] },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Role',
                    lastName: 'Reader',
                    emailAddress: 'reader@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: createRole.id, scope: globalScope },
                        { roleId: roleEditorRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                },
            });

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials('reader@test.com', 'test');
            // Visible: ReadRole is held globally
            const { role } = await adminClient.query(getRoleDocument, { id: globalCustomerRole.id });
            expect(role?.code).toBe('global-customer-reader');
            // ...but UpdateRole is held in the second Store only
            await assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: { id: globalCustomerRole.id, description: 'hijacked' },
                });
            }, 'Active user does not have permission to manage the role "global-customer-reader"')();
        });

        it('can update and delete the global Role once granted RoleEditor globally', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: limitedAdmin.user.id,
                    assignments: [{ roleId: roleEditorRole.id, scope: globalScope }],
                },
            });
            const assignments = await getAssignmentScopes(limitedAdmin.id);
            expect(assignments).toContain(`${ROLE_EDITOR_ROLE_CODE}@GLOBAL`);

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials(limitedAdmin.emailAddress, 'test');
            const { updateRole } = await adminClient.query(updateRoleDocument, {
                input: { id: globalCustomerRole.id, description: 'now manageable' },
            });
            expect(updateRole.description).toBe('now manageable');

            const { deleteRole } = await adminClient.query(deleteRoleDocument, {
                id: globalCustomerRole.id,
            });
            expect(deleteRole.result).toBe(DeletionResult.DELETED);
        });
    });

    // The grant clause of the read gate: a global Role is visible to an actor who holds its
    // full permission list in at least one Store, wherever it is assigned, because that actor
    // may grant it in their own Store. The envelope check itself is per scope, so the same
    // actor cannot grant it in another Store, nor globally.
    describe('roles visible under the grant rule', () => {
        const DEFAULT_CHANNEL_ID = 'T_1';
        let spanningRole: ResultOf<typeof createRoleDocument>['createRole'];
        let unheldSpanningRole: ResultOf<typeof createRoleDocument>['createRole'];
        let holder: FragmentOf<typeof administratorFragment>;
        let grantee: FragmentOf<typeof administratorFragment>;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            // Held by the actor (no-role-editor@test.com holds the admin-manager role in the
            // second Store), assigned in both Stores
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'spanning-admin-reader',
                    description: '',
                    permissions: [Permission.ReadAdministrator, Permission.UpdateAdministrator],
                },
            });
            spanningRole = createRole;
            // Held by the actor nowhere, assigned in both Stores
            const { createRole: createRole2 } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'spanning-order-reader',
                    description: '',
                    permissions: [Permission.ReadOrder],
                },
            });
            unheldSpanningRole = createRole2;
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Spanning',
                    lastName: 'Holder',
                    emailAddress: 'spanning@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: spanningRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) },
                        { roleId: spanningRole.id, scope: storeScope(secondChannel.storeId) },
                        { roleId: unheldSpanningRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) },
                        { roleId: unheldSpanningRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                },
            });
            holder = createAdministrator;
            // The actor has no authority over holder, who holds Roles it may not grant, so
            // grants go to an Administrator holding only a Role the actor may grant. One holding
            // nothing would be outside the actor's authority, which lacks UpdateAdministrator
            // globally.
            const { createAdministrator: createGrantee } = await adminClient.query(
                createAdministratorDocument,
                {
                    input: {
                        firstName: 'Spanning',
                        lastName: 'Grantee',
                        emailAddress: 'spanning-grantee@test.com',
                        password: 'test',
                        roleAssignments: [
                            { roleId: adminManagerRole.id, scope: storeScope(secondChannel.storeId) },
                        ],
                    },
                },
            );
            grantee = createGrantee;

            adminClient.setSalesChannelToken(secondChannel.token);
            await adminClient.asUserWithCredentials('no-role-editor@test.com', 'test');
        });

        it('a Role assigned in another Store too is visible to an actor who may grant it in theirs', async () => {
            const { roles } = await adminClient.query(getRolesDocument);
            expect(roles.items.map(r => r.code)).toContain(spanningRole.code);

            const { role } = await adminClient.query(getRoleDocument, { id: spanningRole.id });
            expect(role?.code).toBe(spanningRole.code);
        });

        it('and the actor may grant it in their Store', async () => {
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: grantee.user.id,
                    assignments: [{ roleId: spanningRole.id, scope: storeScope(secondChannel.storeId) }],
                },
            });
            expect(
                assignRolesToUser.roleAssignments.some(
                    a => a.roleId === spanningRole.id && a.scope.storeId === secondChannel.storeId,
                ),
            ).toBe(true);
        });

        it(
            'but not in a Store where they lack its permissions',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: grantee.user.id,
                        assignments: [{ roleId: spanningRole.id, scope: storeScope(DEFAULT_CHANNEL_ID) }],
                    },
                });
                // The actor lacks UpdateAdministrator in the default Store
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'nor globally',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: grantee.user.id,
                        assignments: [{ roleId: spanningRole.id, scope: globalScope }],
                    },
                });
                // The actor lacks UpdateAdministrator globally
            }, 'You are not currently authorized to perform this action'),
        );

        it('a Role whose permissions the actor holds nowhere stays hidden', async () => {
            const { roles } = await adminClient.query(getRolesDocument);
            expect(roles.items.map(r => r.code)).not.toContain(unheldSpanningRole.code);

            const { role } = await adminClient.query(getRoleDocument, { id: unheldSpanningRole.id });
            expect(role).toBeNull();
        });
    });

    // Every Role has an owner: a Role created in a global context is global and may be
    // assigned at every scope; one created in the context of a Store is owned by that Store and
    // may be assigned there only.
    describe('role ownership', () => {
        let ownedChannel: CreatedStore;
        let ownedRole: ResultOf<typeof createRoleDocument>['createRole'];

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            ownedChannel = await createStore(adminClient, {
                code: 'owned-channel',
                token: 'owned-channel-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
        });

        it('a Role created in a global context is global', async () => {
            const { role } = await adminClient.query(getRoleOwnerDocument, { id: adminManagerRole.id });
            expect(role?.owner).toEqual({ kind: 'GLOBAL', storeId: null, sellerId: null });
        });

        it('the system roles are global', async () => {
            for (const code of [SUPER_ADMIN_ROLE_CODE, ROLE_EDITOR_ROLE_CODE]) {
                const systemRole = defaultRoles.find(r => r.code === code)!;
                const { role } = await adminClient.query(getRoleOwnerDocument, { id: systemRole.id });
                expect(role?.owner).toEqual({ kind: 'GLOBAL', storeId: null, sellerId: null });
            }
        });

        it("a Role created in a Store's context is owned by its Store", async () => {
            adminClient.setSalesChannelToken(ownedChannel.token);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'owned-role', description: '', permissions: [Permission.ReadOrder] },
            });
            ownedRole = createRole;
            const { role } = await adminClient.query(getRoleOwnerDocument, { id: ownedRole.id });
            expect(role?.owner).toEqual({ kind: 'STORE', storeId: ownedChannel.storeId, sellerId: null });
        });

        it(
            'a Role owned by a Store cannot be assigned in another Store, even by a SuperAdmin',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: limitedAdmin.user.id,
                        assignments: [{ roleId: ownedRole.id, scope: storeScope(secondChannel.storeId) }],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it(
            'a Role owned by a Store cannot be assigned globally, even by a SuperAdmin',
            assertThrowsWithMessage(async () => {
                await adminClient.query(assignRolesToUserDocument, {
                    input: {
                        userId: limitedAdmin.user.id,
                        assignments: [{ roleId: ownedRole.id, scope: globalScope }],
                    },
                });
            }, 'Active user does not have sufficient permissions'),
        );

        it('a Role owned by a Store can be assigned in that Store', async () => {
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: limitedAdmin.user.id,
                    assignments: [{ roleId: ownedRole.id, scope: storeScope(ownedChannel.storeId) }],
                },
            });
            expect(
                assignRolesToUser.roleAssignments.filter(a => a.roleId === ownedRole.id).map(a => a.scope),
            ).toEqual([{ kind: 'STORE', storeId: ownedChannel.storeId, sellerId: null }]);
        });

        it('a global Role can be assigned in any Store and globally', async () => {
            const { assignRolesToUser } = await adminClient.query(assignRolesToUserDocument, {
                input: {
                    userId: limitedAdmin.user.id,
                    assignments: [
                        { roleId: orderReaderRole.id, scope: storeScope(ownedChannel.storeId) },
                        { roleId: orderReaderRole.id, scope: globalScope },
                    ],
                },
            });
            expect(
                assignRolesToUser.roleAssignments
                    .filter(a => a.roleId === orderReaderRole.id)
                    .map(a => a.scope.kind)
                    .sort(),
            ).toEqual(['GLOBAL', 'STORE']);
        });

        it('deleting a Store deletes the Roles its Store owns and the assignments in its Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { deleteStore } = await adminClient.query(deleteStoreDocument, {
                id: ownedChannel.storeId,
            });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);

            const { role } = await adminClient.query(getRoleOwnerDocument, { id: ownedRole.id });
            expect(role).toBeNull();
            // the global Roles are untouched
            const { role: global } = await adminClient.query(getRoleOwnerDocument, {
                id: adminManagerRole.id,
            });
            expect(global?.id).toBe(adminManagerRole.id);
            // the assignments in the deleted Store are gone, the global one stays
            const assignments = await getAssignmentScopes(limitedAdmin.id);
            expect(assignments.filter(a => a.endsWith(`@STORE:${ownedChannel.storeId}`))).toEqual([]);
            expect(assignments).toContain('second-channel-order-manager@GLOBAL');

            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: limitedAdmin.user.id,
                    assignments: [{ roleId: orderReaderRole.id, scope: globalScope }],
                },
            });
        });
    });

    // A permission tagged global only grants nothing in a Store, so a Role owned by a Store may
    // not hold it. A global Role may, and an assignment of it in a Store grants the rest.
    describe('permission scope tags', () => {
        let tagChannel: CreatedStore;
        let storeRole: ResultOf<typeof createRoleDocument>['createRole'];

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            tagChannel = await createStore(adminClient, {
                code: 'tag-channel',
                token: 'tag-channel-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            adminClient.setSalesChannelToken(tagChannel.token);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'tag-store-role', description: '', permissions: [Permission.ReadOrder] },
            });
            storeRole = createRole;
        });

        afterAll(async () => {
            // The Roles query below lists every Role, so leave none of these behind
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();
            const { administrators } = await adminClient.query(getAdministratorsDocument);
            for (const admin of administrators.items.filter(
                a =>
                    a.emailAddress === 'store-creator@test.com' ||
                    a.emailAddress.startsWith('store-permission-'),
            )) {
                await adminClient.query(deleteAdministratorDocument, { id: admin.id });
            }
            const { roles } = await adminClient.query(getRolesDocument);
            for (const role of roles.items.filter(
                r => r.code === 'global-store-creator' || /^global-(creator|updater|deleter)/.test(r.code),
            )) {
                await adminClient.query(deleteRoleDocument, { id: role.id });
            }
            await adminClient.query(deleteStoreDocument, { id: tagChannel.storeId });
        });

        it(
            'a Role owned by a Store cannot be created with a global-only permission',
            assertThrowsWithMessage(async () => {
                await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'store-create-store',
                        description: '',
                        permissions: [Permission.ReadOrder, Permission.CreateStore],
                    },
                });
            }, 'These permissions do not apply to a role owned by a Store, so it cannot hold them: CreateStore'),
        );

        it(
            'a Role owned by a Store cannot be updated to add a global-only permission',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateRoleDocument, {
                    input: {
                        id: storeRole.id,
                        permissions: [Permission.ReadOrder, Permission.UpdateGlobalSettings],
                    },
                });
            }, 'These permissions do not apply to a role owned by a Store, so it cannot hold them: UpdateGlobalSettings'),
        );

        // A Role saved before the permission tags may still hold a global-only permission. The
        // Dashboard sends the stored permissions back on every save, so that must keep working.
        it('a Role owned by a Store keeps a global-only permission it already holds', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'tag-legacy-role', description: '', permissions: [Permission.ReadOrder] },
            });
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Role)
                .update(
                    { id: createRole.id.replace(/^T_/, '') },
                    { permissions: [Permission.Authenticated, Permission.ReadOrder, Permission.CreateStore] },
                );

            const stored = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Role)
                .findOneByOrFail({ id: createRole.id.replace(/^T_/, '') });
            expect(stored.permissions).toContain(Permission.CreateStore);

            const { updateRole: descriptionOnly } = await adminClient.query(updateRoleDocument, {
                input: { id: createRole.id, description: 'legacy' },
            });
            expect(descriptionOnly.description).toBe('legacy');

            const { updateRole: resent } = await adminClient.query(updateRoleDocument, {
                input: {
                    id: createRole.id,
                    description: 'resent',
                    permissions: [Permission.ReadOrder, Permission.CreateStore],
                },
            });
            expect(resent.permissions).toContain(Permission.CreateStore);
        });

        it('updating a Role owned by a Store without its permissions is allowed', async () => {
            const { updateRole } = await adminClient.query(updateRoleDocument, {
                input: { id: storeRole.id, description: 'renamed' },
            });
            expect(updateRole.description).toBe('renamed');
        });

        it('a global Role may hold a global-only permission', async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'global-store-creator',
                    description: '',
                    permissions: [Permission.CreateStore, Permission.ReadOrder],
                },
            });
            expect(createRole.permissions).toContain(Permission.CreateStore);
        });

        it('a Store admin holding CreateStore at their Store cannot create a Store', async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { roles } = await adminClient.query(getRolesDocument);
            const storeCreator = roles.items.find(r => r.code === 'global-store-creator')!;
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Store',
                    lastName: 'Creator',
                    emailAddress: 'store-creator@test.com',
                    password: 'test',
                    roleAssignments: [{ roleId: storeCreator.id, scope: storeScope(tagChannel.storeId) }],
                },
            });
            adminClient.setSalesChannelToken(tagChannel.token);
            await adminClient.asUserWithCredentials('store-creator@test.com', 'test');

            await assertThrowsWithMessage(async () => {
                await createStore(adminClient, {
                    code: 'created-by-store-admin',
                    token: 'created-by-store-admin-token',
                    defaultLanguageCode: LanguageCode.en,
                    currencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
            }, 'You are not currently authorized to perform this action')();

            await adminClient.asSuperAdmin();
            const { stores } = await adminClient.query(getStoresDocument);
            expect(stores.items.map(c => c.code)).not.toContain('created-by-store-admin');
        });

        describe('Store permissions on the Store mutations', () => {
            let createdChannelId: string;

            async function loginAsGlobalHolder(permission: Permission, name: string) {
                adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
                await adminClient.asSuperAdmin();
                const { createRole } = await adminClient.query(createRoleDocument, {
                    input: { code: `global-${name}`, description: '', permissions: [permission] },
                });
                const emailAddress = `store-permission-${name}@test.com`;
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: name,
                        lastName: 'Holder',
                        emailAddress,
                        password: 'test',
                        roleAssignments: [{ roleId: createRole.id, scope: globalScope }],
                    },
                });
                await adminClient.asUserWithCredentials(emailAddress, 'test');
            }

            const createStoreMutationDocument = graphql(`
                mutation CreateStoreForRolePermissionTest($input: CreateStoreInput!) {
                    createStore(input: $input) {
                        id
                        code
                    }
                }
            `);

            it('a global CreateStore holder can create a Store', async () => {
                await loginAsGlobalHolder(Permission.CreateStore, 'creator');
                const { createStore: created } = await adminClient.query(createStoreMutationDocument, {
                    input: {
                        code: 'created-by-create-store',
                        token: 'created-by-create-store-token',
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.GBP,
                        pricesIncludeTax: true,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    },
                });
                expect(created.code).toBe('created-by-create-store');
                createdChannelId = created.id;
            });

            const updateStoreMutationDocument = graphql(`
                mutation UpdateStoreForRolePermissionTest($input: UpdateStoreInput!) {
                    updateStore(input: $input) {
                        id
                        outOfStockThreshold
                    }
                }
            `);

            const deleteStoreMutationDocument = graphql(`
                mutation DeleteStoreForRolePermissionTest($id: ID!) {
                    deleteStore(id: $id) {
                        result
                    }
                }
            `);

            it('a global UpdateStore holder can update a Store', async () => {
                await loginAsGlobalHolder(Permission.UpdateStore, 'updater');
                const { updateStore } = await adminClient.query(updateStoreMutationDocument, {
                    input: { id: createdChannelId, outOfStockThreshold: 5 },
                });
                expect(updateStore.outOfStockThreshold).toBe(5);
            });

            it('a global DeleteStore holder can delete a Store', async () => {
                await loginAsGlobalHolder(Permission.DeleteStore, 'deleter');
                const { deleteStore } = await adminClient.query(deleteStoreMutationDocument, {
                    id: createdChannelId,
                });
                expect(deleteStore.result).toBe(DeletionResult.DELETED);
            });

            it(
                'a CreateStore holder cannot update a Store',
                assertThrowsWithMessage(async () => {
                    await loginAsGlobalHolder(Permission.CreateStore, 'creator-two');
                    await adminClient.query(updateStoreMutationDocument, {
                        input: { id: tagChannel.storeId, outOfStockThreshold: 5 },
                    });
                }, 'You are not currently authorized to perform this action'),
            );
        });
    });

    // The roles query lists only the Roles the active user may read, with pagination and totals
    // over that set: a global ReadRole reads every Role, ReadRole in one Store reads the Roles
    // that Store owns and the global Roles the actor may grant there.
    describe('roles query', () => {
        let storeRoleReader: FragmentOf<typeof administratorFragment>;
        let globalRoleReader: FragmentOf<typeof administratorFragment>;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(GLOBAL_CONTEXT);
            await adminClient.asSuperAdmin();

            const hiddenRole = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'hidden-role',
                    description: 'Hidden role',
                    permissions: [Permission.ReadOrder],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Hidden',
                    lastName: 'Holder',
                    emailAddress: 'hiddenholder@test.com',
                    password: 'test',
                    roleAssignments: [
                        { roleId: hiddenRole.createRole.id, scope: storeScope(secondChannel.storeId) },
                    ],
                },
            });

            const visibleRole = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'visible-role',
                    description: 'Visible role',
                    permissions: [Permission.ReadAdministrator],
                },
            });

            const roleEditorRole = defaultRoles.find(r => r.code === ROLE_EDITOR_ROLE_CODE)!;
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Limited',
                    lastName: 'Admin',
                    emailAddress: 'limited@test.com',
                    roleAssignments: [
                        { roleId: visibleRole.createRole.id, scope: storeScope('T_1') },
                        { roleId: roleEditorRole.id, scope: storeScope('T_1') },
                    ],
                    password: 'test',
                },
            });
            storeRoleReader = createAdministrator;
            const { createAdministrator: globalReader } = await adminClient.query(
                createAdministratorDocument,
                {
                    input: {
                        firstName: 'Global',
                        lastName: 'Reader',
                        emailAddress: 'global-reader@test.com',
                        roleAssignments: [{ roleId: roleEditorRole.id, scope: globalScope }],
                        password: 'test',
                    },
                },
            );
            globalRoleReader = globalReader;
        });

        it('ReadRole in one Store lists the system Roles and the global Roles grantable there', async () => {
            await adminClient.asUserWithCredentials(storeRoleReader.emailAddress, 'test');
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            // limited@test.com holds ReadRole (via RoleEditor) and ReadAdministrator in the
            // default Channel's Store only. A global Role is gated globally, so it is visible
            // only where its permissions are held: test (Authenticated), role-reader (ReadRole)
            // and visible-role (ReadAdministrator). good-admin-creator is owned by another Store.
            const expectedCodes = [
                ROLE_EDITOR_ROLE_CODE,
                SUPER_ADMIN_ROLE_CODE,
                'role-reader',
                'test',
                'visible-role',
            ].sort();
            const allVisible = await adminClient.query(getRolesDocument);
            expect(allVisible.roles.items.map(r => r.code).sort()).toEqual(expectedCodes);

            // Pagination and totals operate over the visible set only
            const result = await adminClient.query(getRolesDocument, {
                options: {
                    take: 2,
                },
            });
            expect(result.roles.items).toHaveLength(2);
            expect(result.roles.totalItems).toBe(expectedCodes.length);
        });

        it('a global ReadRole lists every Role, including those a Store owns', async () => {
            await adminClient.asUserWithCredentials(globalRoleReader.emailAddress, 'test');
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            const expectedCodes = [
                ROLE_EDITOR_ROLE_CODE,
                SUPER_ADMIN_ROLE_CODE,
                'good-admin-creator',
                'hidden-role',
                'role-reader',
                'second-channel-admin-manager',
                'second-channel-order-manager',
                'spanning-admin-reader',
                'spanning-order-reader',
                'test',
                'test2',
                'unheld-role',
                'visible-role',
            ].sort();
            const allVisible = await adminClient.query(getRolesDocument);
            expect(allVisible.roles.items.map(r => r.code).sort()).toEqual(expectedCodes);
            expect(allVisible.roles.totalItems).toBe(expectedCodes.length);
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });
    });
});

const getRoleOwnerDocument = graphql(`
    query GetRoleOwner($id: ID!) {
        role(id: $id) {
            id
            code
            owner {
                kind
                storeId
                sellerId
            }
        }
    }
`);

const administratorAssignmentScopesDocument = graphql(`
    query RoleSpecAdministratorAssignmentScopes($id: ID!) {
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

export const getRolesDocument = graphql(
    `
        query GetRoles($options: RoleListOptions) {
            roles(options: $options) {
                items {
                    ...Role
                }
                totalItems
            }
        }
    `,
    [roleFragment],
);

export const getRoleDocument = graphql(
    `
        query GetRole($id: ID!) {
            role(id: $id) {
                ...Role
            }
        }
    `,
    [roleFragment],
);

export const deleteRoleDocument = graphql(`
    mutation DeleteRole($id: ID!) {
        deleteRole(id: $id) {
            result
            message
        }
    }
`);
