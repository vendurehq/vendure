/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { OnModuleInit } from '@nestjs/common';
import { AdministratorInviteStatus, DeletionResult, ErrorCode } from '@vendure/common/lib/generated-types';
import {
    AccountRegistrationEvent,
    AdministratorInviteAcceptedEvent,
    AdministratorInvitedEvent,
    AdministratorPasswordResetEvent,
    ConfigService,
    EventBus,
    EventBusModule,
    mergeConfig,
    VendurePlugin,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, Mock, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { currentUserFragment } from './graphql/fragments-admin';
import { FragmentOf, graphql, ResultOf } from './graphql/graphql-admin';
import {
    attemptLoginDocument,
    requestAdminPasswordResetDocument,
    resetAdminPasswordDocument,
    updateAdministratorDocument,
} from './graphql/shared-definitions';
import { registerAccountDocument, verifyEmailDocument } from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const invitedAdministratorFragment = graphql(`
    fragment InvitedAdministratorDetail on Administrator {
        id
        emailAddress
        firstName
        lastName
        user {
            id
            verified
        }
        invite {
            status
            invitedAt
            expiresAt
            invitedBy {
                id
                emailAddress
            }
        }
    }
`);

const createAdministratorDocument = graphql(
    `
        mutation CreateInvitedAdministrator($input: CreateAdministratorInput!) {
            createAdministrator(input: $input) {
                ...InvitedAdministratorDetail
            }
        }
    `,
    [invitedAdministratorFragment],
);

const getAdministratorDocument = graphql(
    `
        query GetInvitedAdministrator($id: ID!) {
            administrator(id: $id) {
                ...InvitedAdministratorDetail
            }
        }
    `,
    [invitedAdministratorFragment],
);

const resendInviteDocument = graphql(
    `
        mutation ResendAdministratorInvite($administratorId: ID!) {
            resendAdministratorInvite(administratorId: $administratorId) {
                ...InvitedAdministratorDetail
            }
        }
    `,
    [invitedAdministratorFragment],
);

const revokeInviteDocument = graphql(`
    mutation RevokeAdministratorInvite($administratorId: ID!) {
        revokeAdministratorInvite(administratorId: $administratorId) {
            result
            message
        }
    }
`);

const administratorInviteDocument = graphql(`
    query AdministratorInvite($token: String!) {
        administratorInvite(token: $token) {
            ... on InvitedAdministrator {
                emailAddress
                firstName
                lastName
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const acceptInviteDocument = graphql(
    `
        mutation AcceptAdministratorInvite($token: String!, $password: String!) {
            acceptAdministratorInvite(token: $token, password: $password) {
                ...CurrentUser
                ... on ErrorResult {
                    errorCode
                    message
                }
                ... on PasswordValidationError {
                    validationErrorMessage
                }
            }
        }
    `,
    [currentUserFragment],
);

const serverConfigDocument = graphql(`
    query AdminAuthenticationStrategies {
        globalSettings {
            serverConfig {
                adminAuthenticationStrategies {
                    name
                    canInviteAdministrators
                }
            }
        }
    }
`);

type InvitedAdministrator = ResultOf<typeof invitedAdministratorFragment>;

let onEvent: Mock;

/**
 * Stands in for the EmailPlugin, which would send the invite and verification emails.
 */
@VendurePlugin({
    imports: [EventBusModule],
})
class TestEmailPlugin implements OnModuleInit {
    constructor(private eventBus: EventBus) {}

    onModuleInit() {
        this.eventBus.ofType(AdministratorInvitedEvent).subscribe(event => onEvent?.(event));
        this.eventBus.ofType(AdministratorInviteAcceptedEvent).subscribe(event => onEvent?.(event));
        this.eventBus.ofType(AdministratorPasswordResetEvent).subscribe(event => onEvent?.(event));
        this.eventBus.ofType(AccountRegistrationEvent).subscribe(event => onEvent?.(event));
    }
}

describe('Administrator invites', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TestEmailPlugin as any],
        }),
    );

    const currentUserGuard: ErrorResultGuard<FragmentOf<typeof currentUserFragment>> = createErrorResultGuard(
        input => !!input.identifier,
    );
    const invitedAdministratorGuard: ErrorResultGuard<{ emailAddress: string }> = createErrorResultGuard(
        input => !!input.emailAddress,
    );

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

    beforeEach(() => {
        onEvent = vi.fn();
    });

    /**
     * Resolves with the next event of the given type which the TestEmailPlugin receives.
     */
    function nextEvent<T>(type: new (...args: any[]) => T): Promise<T> {
        return new Promise(resolve => {
            onEvent.mockImplementation(event => {
                if (event instanceof type) {
                    resolve(event);
                }
            });
        });
    }

    function inviteToken(event: AdministratorInvitedEvent): string {
        const token = event.user.getNativeAuthenticationMethod().verificationToken;
        if (!token) {
            throw new Error('The AdministratorInvitedEvent carries no token');
        }
        return token;
    }

    async function invite(emailAddress: string) {
        const eventPromise = nextEvent(AdministratorInvitedEvent);
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: { emailAddress, firstName: 'Ana', lastName: 'Novak', roleIds: ['1'] },
        });
        const event = await eventPromise;
        return { administrator: createAdministrator, event, token: inviteToken(event) };
    }

    it('exposes the configured admin authentication strategies', async () => {
        const { globalSettings } = await adminClient.query(serverConfigDocument);

        expect(globalSettings.serverConfig.adminAuthenticationStrategies).toEqual([
            { name: 'native', canInviteAdministrators: true },
        ]);
    });

    describe('createAdministrator without a password', () => {
        let administrator: InvitedAdministrator;
        let event: AdministratorInvitedEvent;
        let token: string;

        beforeAll(async () => {
            onEvent = vi.fn();
            ({ administrator, event, token } = await invite('ana@shop.example'));
        });

        it('creates an invited administrator with an unverified user', () => {
            expect(administrator.emailAddress).toBe('ana@shop.example');
            expect(administrator.user.verified).toBe(false);
            expect(administrator.invite?.status).toBe(AdministratorInviteStatus.PENDING);
            expect(administrator.invite?.invitedBy?.emailAddress).toBe('superadmin');
        });

        it('sets the invite expiry from verificationTokenDuration', () => {
            const invitedAt = new Date(administrator.invite!.invitedAt).getTime();
            const expiresAt = new Date(administrator.invite!.expiresAt).getTime();
            // testConfig() leaves verificationTokenDuration at its default of 7 days
            expect(expiresAt - invitedAt).toBe(7 * 24 * 60 * 60 * 1000);
        });

        it('publishes an AdministratorInvitedEvent with the token, inviter and expiry', () => {
            expect(event.administrator.emailAddress).toBe(administrator.emailAddress);
            expect(event.invitedBy?.emailAddress).toBe('superadmin');
            expect(event.expiresAt.toISOString()).toBe(
                new Date(administrator.invite!.expiresAt).toISOString(),
            );
        });

        it('the invited administrator cannot sign in before accepting', async () => {
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'ana@shop.example',
                password: 'guessed-password-1',
            });
            currentUserGuard.assertErrorResult(login);
            expect(login.errorCode).toBe(ErrorCode.INVALID_CREDENTIALS_ERROR);
        });

        it('looking up the invite returns who it is for without using the token up', async () => {
            await adminClient.asAnonymousUser();
            for (let i = 0; i < 2; i++) {
                const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                    token,
                });
                invitedAdministratorGuard.assertSuccess(administratorInvite);
                expect(administratorInvite).toEqual({
                    emailAddress: 'ana@shop.example',
                    firstName: 'Ana',
                    lastName: 'Novak',
                });
            }
        });

        it('looking up an unknown token returns an error result', async () => {
            const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                token: 'bad-token',
            });
            invitedAdministratorGuard.assertErrorResult(administratorInvite);
            expect(administratorInvite.errorCode).toBe(ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR);
        });

        it('the invite token cannot verify a Customer account through the Shop API', async () => {
            await assertThrowsWithMessage(
                () => shopClient.query(verifyEmailDocument, { token, password: 'shop-password-1' }),
                'Cannot locate a Customer for the user',
            )();

            // The failed attempt rolled back, so the invite still works
            const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                token,
            });
            invitedAdministratorGuard.assertSuccess(administratorInvite);
        });

        it('a password which fails validation leaves the token working', async () => {
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'ab',
            });
            currentUserGuard.assertErrorResult(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.errorCode).toBe(ErrorCode.PASSWORD_VALIDATION_ERROR);

            const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                token,
            });
            invitedAdministratorGuard.assertSuccess(administratorInvite);
        });

        it('accepting the invite sets the password and signs the administrator in', async () => {
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'ana-password-1',
            });
            currentUserGuard.assertSuccess(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.identifier).toBe('ana@shop.example');

            await adminClient.asAnonymousUser();
            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'ana@shop.example',
                password: 'ana-password-1',
            });
            currentUserGuard.assertSuccess(login);
        });

        it('the invite link works only once', async () => {
            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'another-password-1',
            });
            currentUserGuard.assertErrorResult(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.errorCode).toBe(
                ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR,
            );
        });

        it('an accepted administrator is active and has no invite', async () => {
            await adminClient.asSuperAdmin();
            const result = await adminClient.query(getAdministratorDocument, { id: administrator.id });
            expect(result.administrator?.invite).toBeNull();
            expect(result.administrator?.user.verified).toBe(true);
        });

        it('cannot resend or revoke the invite of an active administrator', async () => {
            await assertThrowsWithMessage(
                () => adminClient.query(resendInviteDocument, { administratorId: administrator.id }),
                'This administrator has no pending invite',
            )();
            await assertThrowsWithMessage(
                () => adminClient.query(revokeInviteDocument, { administratorId: administrator.id }),
                'This administrator has no pending invite',
            )();
        });
    });

    describe('AdministratorInviteAcceptedEvent', () => {
        function acceptedEvents(): AdministratorInviteAcceptedEvent[] {
            return onEvent.mock.calls
                .map(([event]) => event)
                .filter(
                    (event): event is AdministratorInviteAcceptedEvent =>
                        event instanceof AdministratorInviteAcceptedEvent,
                );
        }

        it('is published when the invite is accepted', async () => {
            await adminClient.asSuperAdmin();
            const { token } = await invite('accepted-event@shop.example');

            await adminClient.asAnonymousUser();
            const eventPromise = nextEvent(AdministratorInviteAcceptedEvent);
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'accepted-event-1',
            });
            currentUserGuard.assertSuccess(acceptAdministratorInvite);

            const event = await eventPromise;
            expect(event.administrator.emailAddress).toBe('accepted-event@shop.example');
            expect(event.administrator.invitedAt).toBeNull();
            expect(event.administrator.user.identifier).toBe('accepted-event@shop.example');
            expect(event.user.identifier).toBe('accepted-event@shop.example');
            expect(event.user.verified).toBe(true);
        });

        it('is published once, and only after the invite is accepted', async () => {
            await adminClient.asSuperAdmin();
            const { token } = await invite('retry-event@shop.example');

            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite: weakPassword } = await adminClient.query(
                acceptInviteDocument,
                { token, password: 'ab' },
            );
            currentUserGuard.assertErrorResult(weakPassword);
            const { acceptAdministratorInvite: unknownToken } = await adminClient.query(
                acceptInviteDocument,
                { token: 'unknown-token', password: 'retry-event-1' },
            );
            currentUserGuard.assertErrorResult(unknownToken);

            const eventPromise = nextEvent(AdministratorInviteAcceptedEvent);
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'retry-event-1',
            });
            currentUserGuard.assertSuccess(acceptAdministratorInvite);
            await eventPromise;

            expect(acceptedEvents()).toHaveLength(1);
        });

        it('is not published when the invite is completed by a password reset or by updateAdministrator', async () => {
            await adminClient.asSuperAdmin();
            const { administrator: updated } = await invite('event-update@shop.example');
            await adminClient.query(updateAdministratorDocument, {
                input: { id: updated.id, password: 'set-by-admin-1' },
            });
            const afterUpdate = await adminClient.query(getAdministratorDocument, { id: updated.id });
            expect(afterUpdate.administrator?.invite).toBeNull();

            const { administrator: reset } = await invite('event-reset@shop.example');
            const resetEventPromise = nextEvent(AdministratorPasswordResetEvent);
            await adminClient.asAnonymousUser();
            await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: 'event-reset@shop.example',
            });
            const resetEvent = await resetEventPromise;
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: resetEvent.user.getNativeAuthenticationMethod().passwordResetToken!,
                password: 'reset-password-1',
            });
            currentUserGuard.assertSuccess(resetPassword);

            await adminClient.asSuperAdmin();
            const afterReset = await adminClient.query(getAdministratorDocument, { id: reset.id });
            expect(afterReset.administrator?.invite).toBeNull();
            const { token } = await invite('event-accept@shop.example');
            await adminClient.asAnonymousUser();
            const eventPromise = nextEvent(AdministratorInviteAcceptedEvent);
            await adminClient.query(acceptInviteDocument, { token, password: 'event-accept-1' });
            await eventPromise;

            const events = acceptedEvents();
            expect(events).toHaveLength(1);
            expect(events[0].administrator.emailAddress).toBe('event-accept@shop.example');
        });

        it('runs blocking handlers in the accept transaction, so a failing handler leaves the invite pending', async () => {
            let failing = true;
            server.app.get(EventBus).registerBlockingEventHandler({
                id: 'fail-invite-accepted',
                event: AdministratorInviteAcceptedEvent,
                handler: () => {
                    if (failing) {
                        throw new Error('blocked by handler');
                    }
                },
            });
            await adminClient.asSuperAdmin();
            const { token } = await invite('blocking-event@shop.example');

            await adminClient.asAnonymousUser();
            await assertThrowsWithMessage(
                () => adminClient.query(acceptInviteDocument, { token, password: 'blocking-event-1' }),
                'blocked by handler',
            )();
            const { administratorInvite } = await adminClient.query(administratorInviteDocument, { token });
            invitedAdministratorGuard.assertSuccess(administratorInvite);

            failing = false;
            const eventPromise = nextEvent(AdministratorInviteAcceptedEvent);
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'blocking-event-1',
            });
            currentUserGuard.assertSuccess(acceptAdministratorInvite);
            await eventPromise;
            expect(acceptedEvents()).toHaveLength(1);
        });
    });

    describe('createAdministrator with a password', () => {
        it('creates an active administrator and sends no invite', async () => {
            await adminClient.asSuperAdmin();
            const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'with-password@shop.example',
                    firstName: 'Sam',
                    lastName: 'Lee',
                    password: 'sam-password-1',
                    roleIds: ['1'],
                },
            });
            expect(createAdministrator.invite).toBeNull();
            expect(createAdministrator.user.verified).toBe(true);
            expect(onEvent).not.toHaveBeenCalled();
        });
    });

    describe('resend', () => {
        it('issues a new token and the previous one stops working', async () => {
            await adminClient.asSuperAdmin();
            const { administrator, token: firstToken } = await invite('resend@shop.example');

            const eventPromise = nextEvent(AdministratorInvitedEvent);
            const { resendAdministratorInvite } = await adminClient.query(resendInviteDocument, {
                administratorId: administrator.id,
            });
            const secondToken = inviteToken(await eventPromise);

            expect(secondToken).not.toBe(firstToken);
            expect(resendAdministratorInvite.invite?.status).toBe(AdministratorInviteStatus.PENDING);
            expect(new Date(resendAdministratorInvite.invite!.invitedAt).getTime()).toBeGreaterThanOrEqual(
                new Date(administrator.invite!.invitedAt).getTime(),
            );

            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite: withFirst } = await adminClient.query(acceptInviteDocument, {
                token: firstToken,
                password: 'resend-password-1',
            });
            currentUserGuard.assertErrorResult(withFirst);
            expect(withFirst.errorCode).toBe(ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR);

            const { acceptAdministratorInvite: withSecond } = await adminClient.query(acceptInviteDocument, {
                token: secondToken,
                password: 'resend-password-1',
            });
            currentUserGuard.assertSuccess(withSecond);
        });
    });

    describe('revoke', () => {
        it('deletes the invited administrator and the link stops working', async () => {
            await adminClient.asSuperAdmin();
            const { administrator, token } = await invite('revoke@shop.example');

            const { revokeAdministratorInvite } = await adminClient.query(revokeInviteDocument, {
                administratorId: administrator.id,
            });
            expect(revokeAdministratorInvite.result).toBe(DeletionResult.DELETED);

            const { administrator: deleted } = await adminClient.query(getAdministratorDocument, {
                id: administrator.id,
            });
            expect(deleted).toBeNull();

            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'revoke-password-1',
            });
            currentUserGuard.assertErrorResult(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.errorCode).toBe(
                ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR,
            );
        });
    });

    describe('expiry', () => {
        it('an expired invite shows as expired and cannot be accepted', async () => {
            await adminClient.asSuperAdmin();
            const { administrator, token } = await invite('expired@shop.example');
            const { authOptions } = server.app.get(ConfigService);
            const originalDuration = authOptions.verificationTokenDuration;
            authOptions.verificationTokenDuration = 1;
            try {
                // MySQL stores `invitedAt` rounded to the nearest second, so it can be up to half a
                // second later than the real invite time. Wait until the invite is past that too.
                await new Promise(resolve => setTimeout(resolve, 1000));
                const result = await adminClient.query(getAdministratorDocument, { id: administrator.id });
                expect(result.administrator?.invite?.status).toBe(AdministratorInviteStatus.EXPIRED);

                await adminClient.asAnonymousUser();
                const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                    token,
                });
                invitedAdministratorGuard.assertErrorResult(administratorInvite);
                expect(administratorInvite.errorCode).toBe(
                    ErrorCode.ADMINISTRATOR_INVITE_TOKEN_EXPIRED_ERROR,
                );

                const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                    token,
                    password: 'expired-password-1',
                });
                currentUserGuard.assertErrorResult(acceptAdministratorInvite);
                expect(acceptAdministratorInvite.errorCode).toBe(
                    ErrorCode.ADMINISTRATOR_INVITE_TOKEN_EXPIRED_ERROR,
                );
            } finally {
                authOptions.verificationTokenDuration = originalDuration;
            }
        });
    });

    describe('changing the email address of an invited administrator', () => {
        it('sends a new invite to the new address and the old link stops working', async () => {
            await adminClient.asSuperAdmin();
            const { administrator, token: oldToken } = await invite('typo@shop.exmaple');

            const eventPromise = nextEvent(AdministratorInvitedEvent);
            await adminClient.query(updateAdministratorDocument, {
                input: { id: administrator.id, emailAddress: 'fixed@shop.example' },
            });
            const event = await eventPromise;
            const newToken = inviteToken(event);
            expect(event.administrator.emailAddress).toBe('fixed@shop.example');
            expect(newToken).not.toBe(oldToken);

            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite: withOld } = await adminClient.query(acceptInviteDocument, {
                token: oldToken,
                password: 'typo-password-1',
            });
            currentUserGuard.assertErrorResult(withOld);
            expect(withOld.errorCode).toBe(ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR);

            const { acceptAdministratorInvite: withNew } = await adminClient.query(acceptInviteDocument, {
                token: newToken,
                password: 'fixed-password-1',
            });
            currentUserGuard.assertSuccess(withNew);
            expect(withNew.identifier).toBe('fixed@shop.example');
        });

        it('a password reset link sent to the old address stops working', async () => {
            await adminClient.asSuperAdmin();
            const { administrator } = await invite('reset-typo@shop.exmaple');

            const resetEventPromise = nextEvent(AdministratorPasswordResetEvent);
            await adminClient.asAnonymousUser();
            await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: 'reset-typo@shop.exmaple',
            });
            const resetEvent = await resetEventPromise;
            const resetToken = resetEvent.user.getNativeAuthenticationMethod().passwordResetToken;
            if (!resetToken) {
                throw new Error('The AdministratorPasswordResetEvent carries no token');
            }

            await adminClient.asSuperAdmin();
            const inviteEventPromise = nextEvent(AdministratorInvitedEvent);
            await adminClient.query(updateAdministratorDocument, {
                input: { id: administrator.id, emailAddress: 'reset-fixed@shop.example' },
            });
            await inviteEventPromise;

            await adminClient.asAnonymousUser();
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: resetToken,
                password: 'stranger-password-1',
            });
            currentUserGuard.assertErrorResult(resetPassword);
            expect(resetPassword.errorCode).toBe(ErrorCode.PASSWORD_RESET_TOKEN_INVALID_ERROR);

            await adminClient.asSuperAdmin();
            const result = await adminClient.query(getAdministratorDocument, { id: administrator.id });
            expect(result.administrator?.invite?.status).toBe(AdministratorInviteStatus.PENDING);
        });
    });

    describe('other ways of completing an invite', () => {
        it('setting the password with updateAdministrator activates the administrator', async () => {
            await adminClient.asSuperAdmin();
            const { administrator, token } = await invite('update-password@shop.example');

            await adminClient.query(updateAdministratorDocument, {
                input: { id: administrator.id, password: 'set-by-admin-1' },
            });
            const result = await adminClient.query(getAdministratorDocument, { id: administrator.id });
            expect(result.administrator?.invite).toBeNull();
            expect(result.administrator?.user.verified).toBe(true);

            await adminClient.asAnonymousUser();
            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token,
                password: 'invitee-password-1',
            });
            currentUserGuard.assertErrorResult(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.errorCode).toBe(
                ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR,
            );

            const { login } = await adminClient.query(attemptLoginDocument, {
                username: 'update-password@shop.example',
                password: 'set-by-admin-1',
            });
            currentUserGuard.assertSuccess(login);
        });

        it('completing a password reset accepts the invite', async () => {
            await adminClient.asSuperAdmin();
            const { administrator } = await invite('reset@shop.example');

            const resetEventPromise = nextEvent(AdministratorPasswordResetEvent);
            await adminClient.asAnonymousUser();
            await adminClient.query(requestAdminPasswordResetDocument, {
                emailAddress: 'reset@shop.example',
            });
            const resetEvent = await resetEventPromise;
            const { resetPassword } = await adminClient.query(resetAdminPasswordDocument, {
                token: resetEvent.user.getNativeAuthenticationMethod().passwordResetToken!,
                password: 'reset-password-1',
            });
            currentUserGuard.assertSuccess(resetPassword);

            await adminClient.asSuperAdmin();
            const result = await adminClient.query(getAdministratorDocument, { id: administrator.id });
            expect(result.administrator?.invite).toBeNull();
            expect(result.administrator?.user.verified).toBe(true);
        });
    });

    describe('tokens of other users', () => {
        it("a Customer's verification token cannot accept an invite", async () => {
            const registrationPromise = nextEvent(AccountRegistrationEvent);
            await shopClient.query(registerAccountDocument, {
                input: { emailAddress: 'customer@shop.example', firstName: 'Cus', lastName: 'Tomer' },
            });
            const customerToken = (await registrationPromise).user.getNativeAuthenticationMethod()
                .verificationToken!;

            await adminClient.asAnonymousUser();
            const { administratorInvite } = await adminClient.query(administratorInviteDocument, {
                token: customerToken,
            });
            invitedAdministratorGuard.assertErrorResult(administratorInvite);
            expect(administratorInvite.errorCode).toBe(ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR);

            const { acceptAdministratorInvite } = await adminClient.query(acceptInviteDocument, {
                token: customerToken,
                password: 'customer-password-1',
            });
            currentUserGuard.assertErrorResult(acceptAdministratorInvite);
            expect(acceptAdministratorInvite.errorCode).toBe(
                ErrorCode.ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR,
            );
        });
    });

    describe('without a strategy which can invite', () => {
        it('createAdministrator without a password fails and creates nothing', async () => {
            await adminClient.asSuperAdmin();
            const { authOptions } = server.app.get(ConfigService);
            const originalStrategies = authOptions.adminAuthenticationStrategy;
            authOptions.adminAuthenticationStrategy = [];
            try {
                await assertThrowsWithMessage(
                    () =>
                        adminClient.query(createAdministratorDocument, {
                            input: {
                                emailAddress: 'no-strategy@shop.example',
                                firstName: 'No',
                                lastName: 'Strategy',
                                roleIds: ['1'],
                            },
                        }),
                    'A password is required',
                )();
            } finally {
                authOptions.adminAuthenticationStrategy = originalStrategies;
            }
        });

        it('createAdministrator without a password rejects a username-style identifier', async () => {
            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createAdministratorDocument, {
                        input: {
                            emailAddress: 'not-an-email',
                            firstName: 'No',
                            lastName: 'Email',
                            roleIds: ['1'],
                        },
                    }),
                'An administrator can only be invited with an email address',
            )();
        });
    });
});
