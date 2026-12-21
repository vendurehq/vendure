import { OnModuleInit } from '@nestjs/common';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { DeletionResult, ErrorCode, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import { SUPER_ADMIN_ROLE_CODE, SUPER_ADMIN_USER_IDENTIFIER } from '@vendure/common/lib/shared-constants';
import {
    AdministratorPasswordResetEvent,
    AdministratorService,
    EventBus,
    EventBusModule,
    mergeConfig,
    PasswordResetEvent,
    RoleAssignment,
    TransactionalConnection,
    User,
    VendurePlugin,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import { fail } from 'assert';
import path from 'path';
import { In, IsNull } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, Mock, vi } from 'vitest';

import { administratorFragment, currentUserFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    attemptLoginDocument,
    createAdministratorDocument,
    createRoleDocument,
    deleteAdministratorDocument,
    getActiveAdministratorAvatarDocument,
    getActiveAdministratorDocument,
    getAdministratorDocument,
    getAdministratorEnabledDocument,
    getAdministratorsDocument,
    getAssetDocument,
    getAssetListDocument,
    getCustomerListDocument,
    removeRolesFromUserDocument,
    requestAdminPasswordResetDocument,
    resetAdminPasswordDocument,
    setActiveAdministratorAvatarDocument,
    setAdministratorEnabledDocument,
    updateActiveAdministratorDocument,
    updateAdministratorDocument,
} from './graphql/shared-definitions';
import {
    requestPasswordResetDocument,
    resetPasswordDocument,
    currentUserFragment as shopCurrentUserFragment,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const activeAdministratorRoleChannelsDocument = graphql(`
    query ActiveAdministratorRoleChannels {
        activeAdministrator {
            id
            user {
                id
                roleAssignments {
                    scope {
                        kind
                        storeId
                    }
                    role {
                        id
                        code
                    }
                }
            }
        }
    }
`);

let sendEmailFn: Mock;

/**
 * This mock plugin simulates an EmailPlugin which would send emails
 * on the password reset events.
 */
@VendurePlugin({
    imports: [EventBusModule],
})
class TestEmailPlugin implements OnModuleInit {
    constructor(private eventBus: EventBus) {}

    onModuleInit() {
        this.eventBus.ofType(AdministratorPasswordResetEvent).subscribe(event => {
            sendEmailFn?.(event);
        });
        this.eventBus.ofType(PasswordResetEvent).subscribe(event => {
            sendEmailFn?.(event);
        });
    }
}

describe('Administrator resolver', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TestEmailPlugin as any],
        }),
    );
    let createdAdmin: FragmentOf<typeof administratorFragment>;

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

    it('administrators', async () => {
        const result = await adminClient.query(getAdministratorsDocument);
        expect(result.administrators.items.length).toBe(1);
        expect(result.administrators.totalItems).toBe(1);
    });

    it('createAdministrator', async () => {
        const result = await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: 'test@test.com',
                firstName: 'First',
                lastName: 'Last',
                password: 'password',
                roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
            },
        });

        createdAdmin = result.createAdministrator;
        expect(createdAdmin).toMatchSnapshot();
    });

    it('administrator', async () => {
        const result = await adminClient.query(getAdministratorDocument, {
            id: createdAdmin.id,
        });
        expect(result.administrator).toEqual(createdAdmin);
    });

    it('updateAdministrator', async () => {
        const result = await adminClient.query(updateAdministratorDocument, {
            input: {
                id: createdAdmin.id,
                emailAddress: 'new-email',
                firstName: 'new first',
                lastName: 'new last',
                password: 'new password',
            },
        });
        expect(result.updateAdministrator).toMatchSnapshot();
    });

    it('updateAdministrator works with partial input', async () => {
        const result = await adminClient.query(updateAdministratorDocument, {
            input: {
                id: createdAdmin.id,
                emailAddress: 'newest-email',
            },
        });
        expect(result.updateAdministrator.emailAddress).toBe('newest-email');
        expect(result.updateAdministrator.firstName).toBe('new first');
        expect(result.updateAdministrator.lastName).toBe('new last');
    });

    it('deleteAdministrator', async () => {
        const { administrators: before } = await adminClient.query(getAdministratorsDocument);
        expect(before.totalItems).toBe(2);

        const { deleteAdministrator } = await adminClient.query(deleteAdministratorDocument, {
            id: createdAdmin.id,
        });

        expect(deleteAdministrator.result).toBe(DeletionResult.DELETED);

        const { administrators: after } = await adminClient.query(getAdministratorsDocument);
        expect(after.totalItems).toBe(1);
    });

    it('cannot delete sole SuperAdmin', async () => {
        const { administrators: before } = await adminClient.query(getAdministratorsDocument);
        expect(before.totalItems).toBe(1);
        expect(before.items[0].emailAddress).toBe('superadmin');

        try {
            await adminClient.query(deleteAdministratorDocument, {
                id: before.items[0].id,
            });
            fail('Should have thrown');
        } catch (e: any) {
            expect(e.message).toBe('The sole SuperAdmin cannot be deleted');
        }

        const { administrators: after } = await adminClient.query(getAdministratorsDocument);
        expect(after.totalItems).toBe(1);
    });

    it(
        'cannot remove SuperAdmin role from sole SuperAdmin',
        assertThrowsWithMessage(async () => {
            const { administrator } = await adminClient.query(getAdministratorDocument, { id: 'T_1' });
            await adminClient.query(removeRolesFromUserDocument, {
                input: {
                    userId: requireItem(administrator).user.id,
                    assignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
        }, 'Cannot remove the SuperAdmin role from the sole SuperAdmin'),
    );

    describe('while another SuperAdmin has a pending invite', () => {
        let invitedSuperAdminId: string;

        beforeAll(async () => {
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'invited-superadmin@test.com',
                    firstName: 'Invited',
                    lastName: 'SuperAdmin',
                    roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
            invitedSuperAdminId = createAdministrator.id;
        });

        afterAll(async () => {
            await adminClient.query(deleteAdministratorDocument, { id: invitedSuperAdminId });
        });

        it(
            'cannot delete the sole SuperAdmin who can sign in',
            assertThrowsWithMessage(async () => {
                await adminClient.query(deleteAdministratorDocument, { id: 'T_1' });
            }, 'The sole SuperAdmin cannot be deleted'),
        );

        it(
            'cannot remove the SuperAdmin role from the sole SuperAdmin who can sign in',
            assertThrowsWithMessage(async () => {
                const { administrator } = await adminClient.query(getAdministratorDocument, { id: 'T_1' });
                await adminClient.query(removeRolesFromUserDocument, {
                    input: {
                        userId: requireItem(administrator).user.id,
                        assignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                    },
                });
            }, 'Cannot remove the SuperAdmin role from the sole SuperAdmin'),
        );
    });

    it('cannot query a deleted Administrator', async () => {
        const { administrator } = await adminClient.query(getAdministratorDocument, {
            id: createdAdmin.id,
        });

        expect(administrator).toBeNull();
    });

    // EE-82 — deleted admin cannot log in
    it('deleted admin cannot log in', async () => {
        await adminClient.asAnonymousUser();
        try {
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'newest-email',
                password: 'new password',
            });
            expect((login as { errorCode: ErrorCode }).errorCode).toBe('INVALID_CREDENTIALS_ERROR');
        } finally {
            await adminClient.asSuperAdmin();
        }
    });

    // EE-82 — re-creating admin with same email as a soft-deleted admin should succeed
    it('can create a new admin with same email as a deleted admin', async () => {
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: 'newest-email',
                firstName: 'Recreated',
                lastName: 'Admin',
                password: 'recreated-password',
                roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
            },
        });

        expect(createAdministrator.emailAddress).toBe('newest-email');
        expect(createAdministrator.firstName).toBe('Recreated');
    });

    // EE-82 — the new admin with the re-used email can log in
    it('new admin with re-used email can log in', async () => {
        const loginResultGuard: ErrorResultGuard<FragmentOf<typeof currentUserFragment>> =
            createErrorResultGuard(input => !!input.identifier);
        await adminClient.asAnonymousUser();
        try {
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'newest-email',
                password: 'recreated-password',
            });
            loginResultGuard.assertSuccess(login);
            expect(login.identifier).toBe('newest-email');
        } finally {
            await adminClient.asSuperAdmin();
        }
    });

    // EE-82 — creating admin with same email as an active admin should throw
    it('cannot create admin with same email as an active admin', async () => {
        try {
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'newest-email',
                    firstName: 'Duplicate',
                    lastName: 'Admin',
                    password: 'password3',
                    roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
            fail('Should have thrown');
        } catch (e: any) {
            expect(e.message).toContain('email');
        }
    });

    describe('enabling and disabling', () => {
        const managerEmail = 'admin-manager@test.com';
        const targetEmail = 'disable-target@test.com';
        const secondSuperAdminEmail = 'second-superadmin@test.com';
        let superAdminId: string;
        let secondSuperAdminId: string;
        // Every SuperAdmin except the built-in superadmin, including any left by earlier tests
        let otherSuperAdmins: Array<{ id: string; emailAddress: string }>;
        let targetId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            const { administrators } = await adminClient.query(getAdministratorsDocument);
            const idOf = (emailAddress: string) => {
                const match = administrators.items.find(a => a.emailAddress === emailAddress);
                if (!match) {
                    throw new Error(`Expected an Administrator ${emailAddress}`);
                }
                return match.id;
            };
            superAdminId = idOf(SUPER_ADMIN_USER_IDENTIFIER);
            const { createAdministrator: secondSuperAdmin } = await adminClient.query(
                createAdministratorDocument,
                {
                    input: {
                        emailAddress: secondSuperAdminEmail,
                        firstName: 'Second',
                        lastName: 'SuperAdmin',
                        password: 'test',
                        // The SuperAdmin Role
                        roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                    },
                },
            );
            secondSuperAdminId = secondSuperAdmin.id;
            const { administrators: withSecond } = await adminClient.query(getAdministratorsDocument);
            otherSuperAdmins = withSecond.items
                .filter(
                    a =>
                        a.id !== superAdminId &&
                        a.user.roles.some(role => role.code === SUPER_ADMIN_ROLE_CODE),
                )
                .map(({ id, emailAddress }) => ({ id, emailAddress }));
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'administrator-manager',
                    description: 'Manages Administrators',
                    permissions: [Permission.ReadAdministrator, Permission.UpdateAdministrator],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: managerEmail,
                    firstName: 'Admin',
                    lastName: 'Manager',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: targetEmail,
                    firstName: 'Disable',
                    lastName: 'Target',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
            targetId = createAdministrator.id;
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        // A new Administrator is enabled
        it('a new Administrator is enabled', async () => {
            const { administrator } = await adminClient.query(getAdministratorEnabledDocument, {
                id: targetId,
            });
            expect(administrator?.user.enabled).toBe(true);
        });

        // An Administrator who may manage another can disable and re-enable them
        it('an administrator manager can disable and re-enable an Administrator', async () => {
            await adminClient.asUserWithCredentials(managerEmail, 'test');

            const { updateAdministrator: disabled } = await adminClient.query(
                setAdministratorEnabledDocument,
                { id: targetId, enabled: false },
            );
            expect(disabled.user.enabled).toBe(false);

            const { updateAdministrator: enabled } = await adminClient.query(
                setAdministratorEnabledDocument,
                { id: targetId, enabled: true },
            );
            expect(enabled.user.enabled).toBe(true);
        });

        // Only a SuperAdmin may disable a SuperAdmin
        it('a non-SuperAdmin cannot disable a SuperAdmin', async () => {
            await adminClient.asUserWithCredentials(managerEmail, 'test');

            await assertThrowsWithMessage(
                () =>
                    adminClient.query(setAdministratorEnabledDocument, {
                        id: superAdminId,
                        enabled: false,
                    }),
                `No Administrator with the id "${superAdminId.replace('T_', '')}" could be found`,
            )();

            await adminClient.asSuperAdmin();
            const { administrator } = await adminClient.query(getAdministratorEnabledDocument, {
                id: superAdminId,
            });
            expect(administrator?.user.enabled).toBe(true);
        });

        // Nobody may disable themselves
        it('an Administrator cannot disable themselves', async () => {
            await adminClient.asSuperAdmin();

            await assertThrowsWithMessage(
                () =>
                    adminClient.query(setAdministratorEnabledDocument, {
                        id: superAdminId,
                        enabled: false,
                    }),
                'An Administrator cannot disable themselves',
            )();
        });

        // UpdateActiveAdministratorInput has no enabled field
        it('updateActiveAdministrator cannot change enabled', async () => {
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(
                        graphql(`
                            mutation DisableActiveAdministrator {
                                updateActiveAdministrator(input: { enabled: false }) {
                                    id
                                }
                            }
                        `),
                    ),
                'Field "enabled" is not defined by type "UpdateActiveAdministratorInput".',
            )();
        });

        // A disabled SuperAdmin does not count towards keeping one SuperAdmin
        describe('while the other SuperAdmin is disabled', () => {
            beforeAll(async () => {
                await adminClient.asSuperAdmin();
                for (const { id } of otherSuperAdmins) {
                    await adminClient.query(setAdministratorEnabledDocument, { id, enabled: false });
                }
            });

            afterAll(async () => {
                await adminClient.asSuperAdmin();
                for (const { id } of otherSuperAdmins) {
                    await adminClient.query(setAdministratorEnabledDocument, { id, enabled: true });
                }
            });

            // The last enabled SuperAdmin cannot be disabled
            it(
                'the last enabled SuperAdmin cannot be disabled',
                assertThrowsWithMessage(
                    () =>
                        adminClient.query(setAdministratorEnabledDocument, {
                            id: superAdminId,
                            enabled: false,
                        }),
                    'The last enabled SuperAdmin cannot be disabled',
                ),
            );

            // The last enabled SuperAdmin cannot be deleted
            it(
                'the last enabled SuperAdmin cannot be deleted',
                assertThrowsWithMessage(
                    () => adminClient.query(deleteAdministratorDocument, { id: superAdminId }),
                    'The sole SuperAdmin cannot be deleted',
                ),
            );

            // The last enabled SuperAdmin keeps the SuperAdmin Role
            it(
                'the SuperAdmin Role cannot be removed from the last enabled SuperAdmin',
                assertThrowsWithMessage(async () => {
                    const { administrator } = await adminClient.query(getAdministratorDocument, {
                        id: superAdminId,
                    });
                    await adminClient.query(removeRolesFromUserDocument, {
                        input: {
                            userId: requireItem(administrator).user.id,
                            assignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                        },
                    });
                }, 'Cannot remove the SuperAdmin role from the sole SuperAdmin'),
            );
        });

        // A disabled Administrator gets no password reset token
        it('requestPasswordReset does nothing for a disabled Administrator', async () => {
            await adminClient.asSuperAdmin();
            await adminClient.query(setAdministratorEnabledDocument, { id: targetId, enabled: false });
            sendEmailFn = vi.fn();
            try {
                const { requestPasswordReset } = await adminClient.query(requestAdminPasswordResetDocument, {
                    emailAddress: targetEmail,
                });

                expect(requestPasswordReset).toEqual({ success: true });
                await new Promise(resolve => setTimeout(resolve, 10));
                expect(sendEmailFn).not.toHaveBeenCalled();
            } finally {
                await adminClient.query(setAdministratorEnabledDocument, { id: targetId, enabled: true });
            }
        });

        // A reset token issued before disabling cannot change the password
        it('resetPassword refuses a token issued before the Administrator was disabled', async () => {
            await adminClient.asSuperAdmin();
            sendEmailFn = vi.fn();
            const tokenPromise = new Promise<string | null>(resolve => {
                sendEmailFn.mockImplementation((event: AdministratorPasswordResetEvent) => {
                    resolve(event.user.getNativeAuthenticationMethod().passwordResetToken);
                });
            });
            await adminClient.query(requestAdminPasswordResetDocument, { emailAddress: targetEmail });
            const token = await tokenPromise;
            if (!token) {
                throw new Error('Expected a password reset token');
            }
            await adminClient.query(setAdministratorEnabledDocument, { id: targetId, enabled: false });
            try {
                const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                    token,
                    password: 'changed-while-disabled',
                });

                expect((resetPassword as { errorCode: ErrorCode }).errorCode).toBe(
                    ErrorCode.PASSWORD_RESET_TOKEN_INVALID_ERROR,
                );
            } finally {
                await adminClient.query(setAdministratorEnabledDocument, { id: targetId, enabled: true });
            }
        });

        // A disabled Customer gets no password reset token through the Shop API. No API
        // disables a Customer, so the User is disabled in the database.
        it('the Shop API requestPasswordReset does nothing for a disabled User', async () => {
            await adminClient.asSuperAdmin();
            const { customers } = await adminClient.query(getCustomerListDocument);
            const customer = customers.items[0];
            const userRepository = server.app.get(TransactionalConnection).rawConnection.getRepository(User);
            const customerUser = await userRepository.findOneOrFail({
                where: { identifier: customer.emailAddress },
            });
            await userRepository.update({ id: customerUser.id }, { enabled: false });
            sendEmailFn = vi.fn();
            try {
                const { requestPasswordReset } = await shopClient.query(requestPasswordResetDocument, {
                    identifier: customer.emailAddress,
                });

                expect(requestPasswordReset).toEqual({ success: true });
                await new Promise(resolve => setTimeout(resolve, 10));
                expect(sendEmailFn).not.toHaveBeenCalled();
            } finally {
                await userRepository.update({ id: customerUser.id }, { enabled: true });
            }
        });

        // The built-in superadmin can be disabled once another Administrator is a
        // SuperAdmin, and the bootstrap check which restores a deleted superadmin leaves it disabled
        it('the built-in superadmin stays disabled across initAdministrators', async () => {
            await adminClient.asUserWithCredentials(secondSuperAdminEmail, 'test');
            const { updateAdministrator } = await adminClient.query(setAdministratorEnabledDocument, {
                id: superAdminId,
                enabled: false,
            });
            expect(updateAdministrator.user.enabled).toBe(false);

            try {
                // What bootstrap runs. The test server cannot be restarted without reloading its
                // seeded database, which would discard the change.
                await server.app.get(AdministratorService).initAdministrators();

                const { administrator } = await adminClient.query(getAdministratorEnabledDocument, {
                    id: superAdminId,
                });
                expect(administrator?.user.enabled).toBe(false);

                await adminClient.asAnonymousUser();
                const { login } = await adminClient.query(attemptLoginDocument, {
                    username: SUPER_ADMIN_USER_IDENTIFIER,
                    password: 'superadmin',
                });
                expect((login as { errorCode: ErrorCode }).errorCode).toBe(
                    ErrorCode.INVALID_CREDENTIALS_ERROR,
                );
            } finally {
                await adminClient.asUserWithCredentials(secondSuperAdminEmail, 'test');
                await adminClient.query(setAdministratorEnabledDocument, {
                    id: superAdminId,
                    enabled: true,
                });
            }
        });

        // When no enabled SuperAdmin is left, bootstrap enables the built-in superadmin
        // again. The guard in updateAdministrator prevents this, so both are disabled in the database.
        it('initAdministrators enables the built-in superadmin when no enabled SuperAdmin is left', async () => {
            const userRepository = server.app.get(TransactionalConnection).rawConnection.getRepository(User);
            const superAdminUser = await userRepository.findOneOrFail({
                where: { identifier: SUPER_ADMIN_USER_IDENTIFIER },
            });
            const otherSuperAdminUsers = await userRepository.find({
                where: {
                    identifier: In(otherSuperAdmins.map(a => a.emailAddress)),
                    deletedAt: IsNull(),
                },
            });
            const otherSuperAdminUserIds = otherSuperAdminUsers.map(u => u.id);
            await userRepository.update({ id: superAdminUser.id }, { enabled: false });
            await userRepository.update({ id: In(otherSuperAdminUserIds) }, { enabled: false });
            // The superadmin's SuperAdmin Role was revoked before it was disabled
            const assignmentRepository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(RoleAssignment);
            await assignmentRepository.delete({ userId: superAdminUser.id });

            try {
                await server.app.get(AdministratorService).initAdministrators();

                await adminClient.asAnonymousUser();
                const { login } = await adminClient.query(attemptLoginDocument, {
                    username: SUPER_ADMIN_USER_IDENTIFIER,
                    password: 'superadmin',
                });
                expect(login).toEqual(expect.objectContaining({ identifier: SUPER_ADMIN_USER_IDENTIFIER }));
                const { updateAdministrator } = await adminClient.query(setAdministratorEnabledDocument, {
                    id: secondSuperAdminId,
                    enabled: false,
                });
                expect(updateAdministrator.user.enabled).toBe(false);
                const stillDisabled = await userRepository.countBy({
                    id: In(otherSuperAdminUserIds),
                    enabled: false,
                });
                expect(stillDisabled).toBe(otherSuperAdminUserIds.length);
            } finally {
                await userRepository.update({ id: superAdminUser.id }, { enabled: true });
                await userRepository.update({ id: In(otherSuperAdminUserIds) }, { enabled: true });
                await adminClient.asSuperAdmin();
            }
        });
    });

    it('activeAdministrator', async () => {
        await adminClient.asAnonymousUser();

        const { activeAdministrator: result1 } = await adminClient.query(getActiveAdministratorDocument);
        expect(result1).toBeNull();

        await adminClient.asSuperAdmin();

        const { activeAdministrator: result2 } = await adminClient.query(getActiveAdministratorDocument);
        expect(result2?.emailAddress).toBe(SUPER_ADMIN_USER_IDENTIFIER);
    });

    // The dashboard selects user -> roleAssignments -> role, the full depth the @Relations
    // decorator resolves by default (DEFAULT_DEPTH = 3), so assert the deepest level explicitly.
    it('activeAdministrator resolves nested role assignments', async () => {
        await adminClient.asSuperAdmin();

        const { activeAdministrator } = await adminClient.query(activeAdministratorRoleChannelsDocument);

        expect(activeAdministrator?.user.roleAssignments.length).toBeGreaterThan(0);
        expect(activeAdministrator?.user.roleAssignments[0].role.code).toBeTruthy();
    });

    it('updateActiveAdministrator', async () => {
        const { updateActiveAdministrator } = await adminClient.query(updateActiveAdministratorDocument, {
            input: {
                firstName: 'Thomas',
                lastName: 'Anderson',
                emailAddress: 'neo@metacortex.com',
            },
        });

        expect(updateActiveAdministrator.firstName).toBe('Thomas');
        expect(updateActiveAdministrator.lastName).toBe('Anderson');

        const { activeAdministrator } = await adminClient.query(getActiveAdministratorDocument);

        expect(activeAdministrator?.firstName).toBe('Thomas');
        expect(activeAdministrator?.user.identifier).toBe('neo@metacortex.com');
    });

    it('supports case-sensitive admin identifiers', async () => {
        const loginResultGuard: ErrorResultGuard<FragmentOf<typeof currentUserFragment>> =
            createErrorResultGuard(input => !!input.identifier);
        await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress: 'NewAdmin',
                firstName: 'New',
                lastName: 'Admin',
                password: 'password',
                roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
            },
        });

        const { login } = await adminClient.query(attemptLoginDocument, {
            username: 'NewAdmin',
            password: 'password',
        });

        loginResultGuard.assertSuccess(login);
        expect(login.identifier).toBe('NewAdmin');
    });

    // https://github.com/vendurehq/vendure/issues/1116
    describe('password reset', () => {
        const testAdminEmail = 'password-reset-test@test.com';
        const newPassword = 'new-password-123';
        let customerEmail: string;
        let passwordResetToken: string;

        const successGuard: ErrorResultGuard<{ success: boolean }> = createErrorResultGuard(
            input => input.success != null,
        );
        const currentUserGuard: ErrorResultGuard<
            Exclude<ResultOf<typeof resetAdminPasswordDocument>['resetPassword'], { errorCode: unknown }>
        > = createErrorResultGuard(input => !!input.identifier);
        const shopCurrentUserGuard: ErrorResultGuard<FragmentOf<typeof shopCurrentUserFragment>> =
            createErrorResultGuard(input => !!input.identifier);

        beforeAll(async () => {
            // The `updateActiveAdministrator` test above changed the superadmin's email address
            await adminClient.asUserWithCredentials('neo@metacortex.com', 'superadmin');
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: testAdminEmail,
                    firstName: 'Password',
                    lastName: 'Reset',
                    password: 'initial-password',
                    roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
                },
            });
            const { customers } = await adminClient.query(getCustomerListDocument);
            customerEmail = customers.items[0].emailAddress;
        });

        beforeEach(() => {
            sendEmailFn = vi.fn();
        });

        it('requestPasswordReset silently succeeds with unknown email address', async () => {
            const { requestPasswordReset } = await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: 'unknown-email@test.com',
            });
            successGuard.assertSuccess(requestPasswordReset);

            await waitForSendEmailFn();
            expect(requestPasswordReset.success).toBe(true);
            expect(sendEmailFn).not.toHaveBeenCalled();
        });

        it('requestPasswordReset silently succeeds with a Customer email address', async () => {
            // Create a pending shop-side reset token for the Customer, so that we can
            // assert that the admin-side request does not overwrite it
            const customerTokenPromise = getPasswordResetTokenPromise();
            await shopClient.query(requestPasswordResetDocument, {
                identifier: customerEmail,
            });
            const customerToken = await customerTokenPromise;
            sendEmailFn = vi.fn();

            const { requestPasswordReset } = await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: customerEmail,
            });
            successGuard.assertSuccess(requestPasswordReset);

            await waitForSendEmailFn();
            expect(requestPasswordReset.success).toBe(true);
            expect(sendEmailFn).not.toHaveBeenCalled();

            // The Customer's pending shop-side token is still valid, i.e. the admin-side
            // request did not write a new token onto the Customer's User
            const { resetPassword } = await shopClient.query(resetPasswordDocument, {
                token: customerToken,
                password: 'test',
            });
            shopCurrentUserGuard.assertSuccess(resetPassword);
            expect(resetPassword.identifier).toBe(customerEmail);
        });

        it('requestPasswordReset publishes event with token for an Administrator email address', async () => {
            const passwordResetTokenPromise = getPasswordResetTokenPromise();
            const { requestPasswordReset } = await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: testAdminEmail,
            });
            successGuard.assertSuccess(requestPasswordReset);

            passwordResetToken = await passwordResetTokenPromise;

            expect(requestPasswordReset.success).toBe(true);
            expect(sendEmailFn).toHaveBeenCalled();
            expect(sendEmailFn.mock.calls[0][0] instanceof AdministratorPasswordResetEvent).toBe(true);
            expect(passwordResetToken).toBeDefined();
        });

        it('resetPassword returns error result with invalid token', async () => {
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: 'bad-token',
                password: newPassword,
            });
            currentUserGuard.assertErrorResult(resetPassword);

            expect(resetPassword.errorCode).toBe(ErrorCode.PASSWORD_RESET_TOKEN_INVALID_ERROR);
        });

        it('resetPassword returns error result with a Customer token', async () => {
            const customerTokenPromise = getPasswordResetTokenPromise();
            await shopClient.query(requestPasswordResetDocument, {
                identifier: customerEmail,
            });
            const customerToken = await customerTokenPromise;
            expect(customerToken).toBeDefined();

            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: customerToken,
                password: newPassword,
            });
            currentUserGuard.assertErrorResult(resetPassword);

            expect(resetPassword.errorCode).toBe(ErrorCode.PASSWORD_RESET_TOKEN_INVALID_ERROR);

            // The Customer's password has not been changed
            const customerLogin = await shopClient.asUserWithCredentials(customerEmail, 'test');
            expect(customerLogin.identifier).toBe(customerEmail);
        });

        it('resetPassword returns error result with invalid password', async () => {
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: passwordResetToken,
                password: 'ab',
            });
            currentUserGuard.assertErrorResult(resetPassword);

            expect(resetPassword.errorCode).toBe(ErrorCode.PASSWORD_VALIDATION_ERROR);
        });

        it('resetPassword works with valid token and signs the Administrator in', async () => {
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: passwordResetToken,
                password: newPassword,
            });
            currentUserGuard.assertSuccess(resetPassword);

            expect(resetPassword.identifier).toBe(testAdminEmail);

            await adminClient.asAnonymousUser();
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: testAdminEmail,
                password: newPassword,
            });
            currentUserGuard.assertSuccess(login);
            expect(login.identifier).toBe(testAdminEmail);
        });

        it('used token cannot be used again', async () => {
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: passwordResetToken,
                password: 'another-password',
            });
            currentUserGuard.assertErrorResult(resetPassword);

            expect(resetPassword.errorCode).toBe(ErrorCode.PASSWORD_RESET_TOKEN_INVALID_ERROR);
        });

        function getPasswordResetTokenPromise(): Promise<string> {
            return new Promise<any>(resolve => {
                sendEmailFn.mockImplementation(
                    (event: AdministratorPasswordResetEvent | PasswordResetEvent) => {
                        resolve(event.user.getNativeAuthenticationMethod().passwordResetToken);
                    },
                );
            });
        }

        function waitForSendEmailFn() {
            return new Promise(resolve => setTimeout(resolve, 10));
        }
    });

    describe('active administrator avatar', () => {
        async function loginAsCurrentSuperAdmin() {
            await adminClient.asAnonymousUser();
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'neo@metacortex.com',
                password: 'superadmin',
            });
            if (!('identifier' in login)) {
                await adminClient.query(attemptLoginDocument, {
                    username: SUPER_ADMIN_USER_IDENTIFIER,
                    password: 'superadmin',
                });
            }
        }

        it('allows the owner to upload, replace and remove system profile media', async () => {
            await loginAsCurrentSuperAdmin();
            const assetsBefore = await adminClient.query(getAssetListDocument, {});
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'profile-owner',
                    description: 'No asset management permissions',
                    permissions: [],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'profile-owner@example.com',
                    firstName: 'Profile',
                    lastName: 'Owner',
                    password: 'profile-owner-password',
                    roleAssignments: [{ roleId: createRole.id, scope: { kind: OwnerKind.GLOBAL } }],
                },
            });

            await adminClient.asAnonymousUser();
            await adminClient.query(attemptLoginDocument, {
                username: 'profile-owner@example.com',
                password: 'profile-owner-password',
            });

            const firstUpload = await adminClient.fileUploadMutation({
                mutation: setActiveAdministratorAvatarDocument,
                filePaths: [path.join(__dirname, 'fixtures/assets/pps1.jpg')],
                mapVariables: () => ({ file: null }),
            });
            expect(firstUpload.setActiveAdministratorAvatar.avatar).toMatchObject({
                id: expect.any(String),
                mimeType: 'image/jpeg',
                width: expect.any(Number),
                height: expect.any(Number),
            });
            expect(firstUpload.setActiveAdministratorAvatar.avatar.source).toMatch(/^test-url\//);
            expect(firstUpload.setActiveAdministratorAvatar.avatar.preview).toMatch(/^test-url\//);

            const secondUpload = await adminClient.fileUploadMutation({
                mutation: setActiveAdministratorAvatarDocument,
                filePaths: [path.join(__dirname, 'fixtures/assets/pps2.jpg')],
                mapVariables: () => ({ file: null }),
            });
            expect(secondUpload.setActiveAdministratorAvatar.avatar.source).toContain('pps2.jpg');
            expect(secondUpload.setActiveAdministratorAvatar.avatar.id).not.toBe(
                firstUpload.setActiveAdministratorAvatar.avatar.id,
            );

            const queried = await adminClient.query(getActiveAdministratorAvatarDocument);
            expect(queried.activeAdministrator?.avatar?.source).toContain('pps2.jpg');

            await loginAsCurrentSuperAdmin();
            const assetsWhileAvatarExists = await adminClient.query(getAssetListDocument, {});
            expect(assetsWhileAvatarExists.assets.totalItems).toBe(assetsBefore.assets.totalItems);
            const systemAssetLookup = await adminClient.query(getAssetDocument, {
                id: secondUpload.setActiveAdministratorAvatar.avatar.id,
            });
            expect(systemAssetLookup.asset).toBeNull();

            await adminClient.asAnonymousUser();
            await adminClient.query(attemptLoginDocument, {
                username: 'profile-owner@example.com',
                password: 'profile-owner-password',
            });
            const removed = await adminClient.query(setActiveAdministratorAvatarDocument, { file: null });
            expect(removed.setActiveAdministratorAvatar.avatar).toBeNull();

            await loginAsCurrentSuperAdmin();
            const assetsAfter = await adminClient.query(getAssetListDocument, {});
            expect(assetsAfter.assets.totalItems).toBe(assetsBefore.assets.totalItems);
        });
    });
});

function requireItem<T>(item: T | null | undefined): T {
    if (item == null) {
        throw new Error('Expected an item');
    }
    return item;
}
