import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import { SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import {
    ApiKeyService,
    NativeAuthenticationMethod,
    RequestContextService,
    Role,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createTestEnvironment, SimpleGraphQLClient } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * A password change must end the sessions that were created with the old password, so that
 * changing the password locks out anyone who has taken over one of them. API-key sessions are
 * not created with the password and are kept, as is the session the User changed it from.
 */
describe('Sessions are revoked when a password changes', () => {
    const config = testConfig();
    config.authOptions.tokenMethod = ['bearer', 'api-key'];
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const getAdminApiUrl = () =>
        `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.adminApiPath)}`;
    const getShopApiUrl = () =>
        `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.shopApiPath)}`;

    let customerEmail: string;
    // The Shop API tests change the seeded Customer's password in turn, so they run in order.
    let customerPassword = 'test';
    let superAdminRole: Role;

    const ACTIVE_CUSTOMER = gql`
        query {
            activeCustomer {
                id
            }
        }
    `;
    const ACTIVE_ADMINISTRATOR = gql`
        query {
            activeAdministrator {
                id
                emailAddress
            }
        }
    `;
    const UPDATE_CUSTOMER_PASSWORD = gql`
        mutation ($currentPassword: String!, $newPassword: String!) {
            updateCustomerPassword(currentPassword: $currentPassword, newPassword: $newPassword) {
                ... on Success {
                    success
                }
                ... on ErrorResult {
                    errorCode
                }
            }
        }
    `;
    const REQUEST_PASSWORD_RESET = gql`
        mutation ($emailAddress: String!) {
            requestPasswordReset(emailAddress: $emailAddress) {
                ... on Success {
                    success
                }
            }
        }
    `;
    const RESET_PASSWORD = gql`
        mutation ($token: String!, $password: String!) {
            resetPassword(token: $token, password: $password) {
                ... on CurrentUser {
                    id
                }
                ... on ErrorResult {
                    errorCode
                }
            }
        }
    `;
    const CREATE_ADMINISTRATOR = gql`
        mutation ($input: CreateAdministratorInput!) {
            createAdministrator(input: $input) {
                id
            }
        }
    `;
    const UPDATE_ADMINISTRATOR = gql`
        mutation ($input: UpdateAdministratorInput!) {
            updateAdministrator(input: $input) {
                id
            }
        }
    `;
    const UPDATE_ACTIVE_ADMINISTRATOR = gql`
        mutation ($input: UpdateActiveAdministratorInput!) {
            updateActiveAdministrator(input: $input) {
                id
            }
        }
    `;

    function newShopClient() {
        return new SimpleGraphQLClient(config, getShopApiUrl());
    }

    function newAdminClient() {
        return new SimpleGraphQLClient(config, getAdminApiUrl());
    }

    async function isShopSessionActive(client: SimpleGraphQLClient): Promise<boolean> {
        const { activeCustomer } = await client.query(ACTIVE_CUSTOMER);
        return activeCustomer != null;
    }

    async function isAdminSessionActive(client: SimpleGraphQLClient): Promise<boolean> {
        try {
            const { activeAdministrator } = await client.query(ACTIVE_ADMINISTRATOR);
            return activeAdministrator != null;
        } catch (e: any) {
            if (/not currently authorized/.test(e.message)) {
                return false;
            }
            throw e;
        }
    }

    async function createTestAdministrator(emailAddress: string, password: string): Promise<string> {
        const { createAdministrator } = await adminClient.query(CREATE_ADMINISTRATOR, {
            input: {
                emailAddress,
                firstName: 'Test',
                lastName: 'Admin',
                password,
                roleAssignments: [{ roleId: superAdminRole.id, scope: { kind: OwnerKind.GLOBAL } }],
            },
        });
        return createAdministrator.id;
    }

    async function getPasswordResetToken(identifier: string): Promise<string> {
        const user = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(User)
            .findOneOrFail({ where: { identifier }, relations: { authenticationMethods: true } });
        const nativeAuthMethod = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(NativeAuthenticationMethod)
            .createQueryBuilder('method')
            .addSelect('method.passwordResetToken')
            .where('method.id = :id', { id: user.authenticationMethods[0].id })
            .getOneOrFail();
        return nativeAuthMethod.passwordResetToken ?? '';
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { customers } = await adminClient.query(gql`
            query {
                customers(options: { take: 1 }) {
                    items {
                        emailAddress
                    }
                }
            }
        `);
        customerEmail = customers.items[0].emailAddress;
        superAdminRole = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Role)
            .findOneOrFail({ where: { code: SUPER_ADMIN_ROLE_CODE } });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Shop API', () => {
        it('updateCustomerPassword keeps the current session and ends the others', async () => {
            const otherDevice = newShopClient();
            await shopClient.asUserWithCredentials(customerEmail, customerPassword);
            await otherDevice.asUserWithCredentials(customerEmail, customerPassword);
            expect(await isShopSessionActive(otherDevice)).toBe(true);

            const { updateCustomerPassword } = await shopClient.query(UPDATE_CUSTOMER_PASSWORD, {
                currentPassword: customerPassword,
                newPassword: 'changed-1',
            });
            expect(updateCustomerPassword.success).toBe(true);
            customerPassword = 'changed-1';

            expect(await isShopSessionActive(shopClient)).toBe(true);
            expect(await isShopSessionActive(otherDevice)).toBe(false);
        });

        it('updateCustomerPassword with the wrong current password ends no sessions', async () => {
            const otherDevice = newShopClient();
            await otherDevice.asUserWithCredentials(customerEmail, customerPassword);

            const { updateCustomerPassword } = await shopClient.query(UPDATE_CUSTOMER_PASSWORD, {
                currentPassword: 'wrong',
                newPassword: 'changed-2',
            });
            expect(updateCustomerPassword.errorCode).toBe('INVALID_CREDENTIALS_ERROR');

            expect(await isShopSessionActive(otherDevice)).toBe(true);
        });

        it('resetPassword ends every existing session', async () => {
            const otherDevice = newShopClient();
            await otherDevice.asUserWithCredentials(customerEmail, customerPassword);
            expect(await isShopSessionActive(otherDevice)).toBe(true);

            // A fresh client, because logging out (asAnonymousUser) would itself end every session.
            const resetDevice = newShopClient();
            await resetDevice.query(REQUEST_PASSWORD_RESET, { emailAddress: customerEmail });
            const token = await getPasswordResetToken(customerEmail);
            const { resetPassword } = await resetDevice.query(RESET_PASSWORD, {
                token,
                password: 'changed-3',
            });
            expect(resetPassword.errorCode).toBeUndefined();
            expect(resetPassword.id).toBeDefined();
            customerPassword = 'changed-3';

            expect(await isShopSessionActive(otherDevice)).toBe(false);
            expect(await isShopSessionActive(shopClient)).toBe(false);
            // resetPassword logs the caller in with a session created after the reset.
            expect(await isShopSessionActive(resetDevice)).toBe(true);
        });

        it('resetPassword ends the session it was sent from', async () => {
            const loggedInDevice = newShopClient();
            await loggedInDevice.asUserWithCredentials(customerEmail, customerPassword);
            const oldToken = loggedInDevice.getAuthToken();

            await loggedInDevice.query(REQUEST_PASSWORD_RESET, { emailAddress: customerEmail });
            const token = await getPasswordResetToken(customerEmail);
            const { resetPassword } = await loggedInDevice.query(RESET_PASSWORD, {
                token,
                password: 'changed-4',
            });
            expect(resetPassword.errorCode).toBeUndefined();
            customerPassword = 'changed-4';

            // The reset logs the client in with a new token. The token it sent must be dead.
            expect(loggedInDevice.getAuthToken()).not.toBe(oldToken);
            const oldSession = newShopClient();
            oldSession.setAuthToken(oldToken);
            expect(await isShopSessionActive(oldSession)).toBe(false);
        });

        it('the new password can be used to log in again', async () => {
            const otherDevice = newShopClient();
            await otherDevice.asUserWithCredentials(customerEmail, customerPassword);
            expect(await isShopSessionActive(otherDevice)).toBe(true);
        });
    });

    describe('Admin API', () => {
        it("updateAdministrator with a password ends that administrator's sessions", async () => {
            const emailAddress = 'revoke-target@test.com';
            const administratorId = await createTestAdministrator(emailAddress, 'old-password');
            const targetSession = newAdminClient();
            await targetSession.asUserWithCredentials(emailAddress, 'old-password');
            expect(await isAdminSessionActive(targetSession)).toBe(true);

            await adminClient.query(UPDATE_ADMINISTRATOR, {
                input: { id: administratorId, password: 'new-password' },
            });

            expect(await isAdminSessionActive(targetSession)).toBe(false);
            // The SuperAdmin who made the change is a different User and stays logged in.
            expect(await isAdminSessionActive(adminClient)).toBe(true);
        });

        it('updateAdministrator without a password ends no sessions', async () => {
            const emailAddress = 'revoke-untouched@test.com';
            const administratorId = await createTestAdministrator(emailAddress, 'password');
            const targetSession = newAdminClient();
            await targetSession.asUserWithCredentials(emailAddress, 'password');

            await adminClient.query(UPDATE_ADMINISTRATOR, {
                input: { id: administratorId, firstName: 'Renamed' },
            });

            expect(await isAdminSessionActive(targetSession)).toBe(true);
        });

        it('updateActiveAdministrator keeps the current session, ends the others and keeps API keys', async () => {
            const emailAddress = 'revoke-self@test.com';
            await createTestAdministrator(emailAddress, 'old-password');
            const currentDevice = newAdminClient();
            const otherDevice = newAdminClient();
            await currentDevice.asUserWithCredentials(emailAddress, 'old-password');
            await otherDevice.asUserWithCredentials(emailAddress, 'old-password');

            // An API key bound to the administrator's own User. Its session must survive.
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const user = await connection.getRepository(User).findOneOrFail({
                where: { identifier: emailAddress },
            });
            // A context without a request creates a Shop API key, so give it one.
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', user, req: { headers: {} } as any });
            const { apiKey } = await server.app.get(ApiKeyService).create(
                ctx,
                {
                    translations: [{ languageCode: LanguageCode.en, name: 'k' }],
                },
                user.id,
                user.id,
            );
            const queryWithApiKey = () =>
                fetch(getAdminApiUrl(), {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        [String(config.authOptions.apiKeyHeaderKey)]: apiKey,
                    },
                    body: JSON.stringify({ query: '{ me { identifier } }' }),
                }).then(res => res.json() as Promise<{ data?: { me?: { identifier?: string } } }>);
            expect((await queryWithApiKey()).data?.me?.identifier).toBe(emailAddress);

            await currentDevice.query(UPDATE_ACTIVE_ADMINISTRATOR, { input: { password: 'new-password' } });

            expect(await isAdminSessionActive(currentDevice)).toBe(true);
            expect(await isAdminSessionActive(otherDevice)).toBe(false);
            expect((await queryWithApiKey()).data?.me?.identifier).toBe(emailAddress);
        });
    });
});
