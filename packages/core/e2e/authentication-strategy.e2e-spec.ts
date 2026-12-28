/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    AuthenticationInput,
    CurrencyCode,
    ErrorCode,
    HistoryEntryType,
    LanguageCode,
    Permission,
} from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import {
    Customer,
    CustomerStoreLinkService,
    CustomerStoreLinkStrategy,
    ExternalAuthenticationMethod,
    mergeConfig,
    NativeAuthenticationMethod,
    NativeAuthenticationStrategy,
    RequestContextService,
    RoleAssignment,
    TransactionalConnection,
    User,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    TestAuthenticationStrategy,
    TestAuthenticationStrategy2,
    TestSSOStrategyAdmin,
    TestSSOStrategyAdminAvatarSync,
    TestSSOStrategyScopedAdmin,
    TestSSOStrategyShop,
    TestSSOStrategyShopChannelScoped,
    TestUnverifiedEmailStrategy,
    VALID_AUTH_TOKEN,
} from './fixtures/test-authentication-strategies';
import { graphql, ResultOf } from './graphql/graphql-admin';
import {
    attemptLoginDocument,
    authenticateDocument,
    createCustomerDocument,
    createRoleDocument,
    deleteCustomerDocument,
    getActiveAdministratorAvatarDocument,
    getCustomerHistoryDocument,
    getCustomerListDocument,
    getCustomersDocument,
    getCustomerUserAuthDocument,
    MeDocument,
    updateCustomerDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    registerAccountDocument,
    requestUpdateEmailAddressDocument,
    setCustomerDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const authenticateWithScopesDocument = graphql(`
    mutation AuthenticateWithScopes($input: AuthenticationInput!) {
        authenticate(input: $input) {
            ... on CurrentUser {
                id
                identifier
                scopes {
                    global
                    stores {
                        storeId
                        permissions
                    }
                }
            }
            ... on InvalidCredentialsError {
                authenticationError
                errorCode
                message
            }
        }
    }
`);

type CurrentUserFragmentType = Exclude<
    ResultOf<typeof authenticateDocument>['authenticate'],
    { errorCode: unknown }
>;
type InvalidCredentialsResult = Extract<
    ResultOf<typeof authenticateDocument>['authenticate'],
    { errorCode: unknown; authenticationError: string }
>;

const currentUserGuard: ErrorResultGuard<CurrentUserFragmentType> = createErrorResultGuard(
    input => input.identifier != null,
);

type CustomerFragmentType = Exclude<
    ResultOf<typeof updateCustomerDocument>['updateCustomer'],
    { errorCode: unknown }
>;
const customerGuard: ErrorResultGuard<CustomerFragmentType> = createErrorResultGuard(
    input => input.emailAddress != null,
);

// Custom authentication strategies add their own keys to the AuthenticationInput at runtime.
const authInput = (input: Record<string, unknown>) => input as AuthenticationInput;

class TestCustomerStoreLinkStrategy implements CustomerStoreLinkStrategy {
    canAssign = true;

    canLinkCustomerToStore() {
        return this.canAssign;
    }
}

describe('AuthenticationStrategy', () => {
    const customerStoreLinkStrategy = new TestCustomerStoreLinkStrategy();
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            authOptions: {
                shopAuthenticationStrategy: [
                    new NativeAuthenticationStrategy(),
                    new TestAuthenticationStrategy(),
                    new TestAuthenticationStrategy2(),
                    new TestSSOStrategyShop(),
                    new TestSSOStrategyShopChannelScoped(),
                    new TestUnverifiedEmailStrategy(),
                ],
                customerStoreLinkStrategy,
                adminAuthenticationStrategy: [
                    new NativeAuthenticationStrategy(),
                    new TestSSOStrategyAdmin(),
                    new TestSSOStrategyAdminAvatarSync(),
                    new TestSSOStrategyScopedAdmin(),
                ],
            },
        }),
    );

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
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('external auth', () => {
        const userData = {
            email: 'test@email.com',
            firstName: 'Cixin',
            lastName: 'Liu',
        };
        let newCustomerId: string;

        it('fails with a bad token', async () => {
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_strategy: {
                        token: 'bad-token',
                    },
                }),
            });

            const error = authenticate as InvalidCredentialsResult;

            expect(error.message).toBe('The provided credentials are invalid');
            expect(error.errorCode).toBe(ErrorCode.INVALID_CREDENTIALS_ERROR);
            expect(error.authenticationError).toBe('');
        });

        it('fails with an expired token', async () => {
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_strategy: {
                        token: 'expired-token',
                    },
                }),
            });

            const error = authenticate as InvalidCredentialsResult;

            expect(error.message).toBe('The provided credentials are invalid');
            expect(error.errorCode).toBe(ErrorCode.INVALID_CREDENTIALS_ERROR);
            expect(error.authenticationError).toBe('Expired token');
        });

        it('creates a new Customer with valid token', async () => {
            const { customers: before } = await adminClient.query(getCustomersDocument);
            expect(before.totalItems).toBe(1);

            const { authenticate } = await shopClient.query(authenticateWithScopesDocument, {
                input: authInput({
                    test_strategy: {
                        token: VALID_AUTH_TOKEN,
                        userData,
                    },
                }),
            });
            if (!('scopes' in authenticate)) {
                throw new Error('Expected a CurrentUser');
            }

            expect(authenticate.identifier).toEqual(userData.email);
            // The Customer was created in this request's transaction; its membership of the
            // default Store must still be listed in the login response.
            expect(authenticate.scopes.stores.map(c => c.permissions)).toEqual([['Authenticated']]);

            const { customers: after } = await adminClient.query(getCustomersDocument);
            expect(after.totalItems).toBe(2);
            expect(after.items.map(i => i.emailAddress)).toEqual([
                'hayden.zieme12@hotmail.com',
                userData.email,
            ]);
            newCustomerId = after.items[1].id;
        });

        it('creates customer history entry', async () => {
            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: newCustomerId,
            });

            expect(
                customer?.history.items.sort((a, b) => (a.id > b.id ? 1 : -1)).map(pick(['type', 'data'])),
            ).toEqual([
                {
                    type: HistoryEntryType.CUSTOMER_REGISTERED,
                    data: {
                        strategy: 'test_strategy',
                    },
                },
                {
                    type: HistoryEntryType.CUSTOMER_VERIFIED,
                    data: {
                        strategy: 'test_strategy',
                    },
                },
            ]);
        });

        it('user authenticationMethod populated', async () => {
            const { customer } = await adminClient.query(getCustomerUserAuthDocument, {
                id: newCustomerId,
            });

            expect(customer?.user?.authenticationMethods.length).toBe(1);
            expect(customer?.user?.authenticationMethods[0].strategy).toBe('test_strategy');
        });

        it('creates authenticated session', async () => {
            const { me } = await shopClient.query(MeDocument);

            expect(me?.identifier).toBe(userData.email);
        });

        it('log out', async () => {
            await shopClient.asAnonymousUser();
        });

        it('logging in again re-uses created User & Customer', async () => {
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_strategy: {
                        token: VALID_AUTH_TOKEN,
                        userData,
                    },
                }),
            });
            currentUserGuard.assertSuccess(authenticate);
            expect(authenticate.identifier).toEqual(userData.email);

            const { customers: after } = await adminClient.query(getCustomersDocument);
            expect(after.totalItems).toBe(2);
            expect(after.items.map(i => i.emailAddress)).toEqual([
                'hayden.zieme12@hotmail.com',
                userData.email,
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/695
        it('multiple external auth strategies to not interfere with one another', async () => {
            const EXPECTED_CUSTOMERS = [
                {
                    emailAddress: 'hayden.zieme12@hotmail.com',
                    id: 'T_1',
                },
                {
                    emailAddress: 'test@email.com',
                    id: 'T_2',
                },
            ];

            const { customers: customers1 } = await adminClient.query(getCustomersDocument);
            expect(customers1.items).toEqual(EXPECTED_CUSTOMERS);
            const { authenticate: auth1 } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_strategy2: {
                        token: VALID_AUTH_TOKEN,
                        email: userData.email,
                    },
                }),
            });

            currentUserGuard.assertSuccess(auth1);
            expect(auth1.identifier).toBe(userData.email);

            const { customers: customers2 } = await adminClient.query(getCustomersDocument);
            expect(customers2.items).toEqual(EXPECTED_CUSTOMERS);

            await shopClient.asAnonymousUser();

            const { authenticate: auth2 } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_strategy: {
                        token: VALID_AUTH_TOKEN,
                        userData,
                    },
                }),
            });

            currentUserGuard.assertSuccess(auth2);
            expect(auth2.identifier).toBe(userData.email);

            const { customers: customers3 } = await adminClient.query(getCustomersDocument);
            expect(customers3.items).toEqual(EXPECTED_CUSTOMERS);
        });

        it('registerCustomerAccount with external email', async () => {
            const successErrorGuard: ErrorResultGuard<{ success: boolean }> = createErrorResultGuard(
                input => input.success != null,
            );

            const { registerCustomerAccount } = await shopClient.query(registerAccountDocument, {
                input: {
                    emailAddress: userData.email,
                },
            });
            successErrorGuard.assertSuccess(registerCustomerAccount);

            expect(registerCustomerAccount.success).toBe(true);
            const { customer } = await adminClient.query(getCustomerUserAuthDocument, {
                id: newCustomerId,
            });

            expect(customer?.user?.authenticationMethods.length).toBe(3);
            expect(customer?.user?.authenticationMethods.map(m => m.strategy)).toEqual([
                'test_strategy',
                'test_strategy2',
                'native',
            ]);

            const { customer: customer2 } = await adminClient.query(getCustomerHistoryDocument, {
                id: newCustomerId,
                options: {
                    skip: 4,
                },
            });

            expect(customer2?.history.items.map(pick(['type', 'data']))).toEqual([
                {
                    type: HistoryEntryType.CUSTOMER_REGISTERED,
                    data: {
                        strategy: 'native',
                    },
                },
            ]);
        });

        // https://github.com/vendurehq/vendure/issues/926
        it('Customer and Admin external auth does not reuse same User for different strategies', async () => {
            const emailAddress = 'hello@test-domain.com';
            await adminClient.asAnonymousUser();
            const { authenticate: adminAuth } = await adminClient.query(authenticateDocument, {
                input: authInput({
                    test_sso_strategy_admin: {
                        email: emailAddress,
                    },
                }),
            });
            currentUserGuard.assertSuccess(adminAuth);

            const { activeAdministrator } = await adminClient.query(getActiveAdministratorAvatarDocument);
            expect(activeAdministrator?.avatar).toMatchObject({
                mimeType: 'image/png',
            });
            expect(activeAdministrator?.avatar?.source).toContain('external-profile.png');

            const { authenticate: shopAuth } = await shopClient.query(authenticateDocument, {
                input: authInput({
                    test_sso_strategy_shop: {
                        email: emailAddress,
                    },
                }),
            });
            currentUserGuard.assertSuccess(shopAuth);

            expect(adminAuth.id).not.toBe(shopAuth.id);
        });

        // A strategy runs while the request is still anonymous, so setAdministratorAvatar() cannot
        // read the Administrator through a permission-scoped lookup.
        it('a strategy can synchronize the Administrator avatar during authentication', async () => {
            const emailAddress = 'avatar-sync@test-domain.com';
            await adminClient.asAnonymousUser();
            const { authenticate: firstLogin } = await adminClient.query(authenticateDocument, {
                input: authInput({
                    test_sso_strategy_admin_avatar_sync: {
                        email: emailAddress,
                        avatarFilename: 'first-profile.png',
                    },
                }),
            });
            currentUserGuard.assertSuccess(firstLogin);

            const { activeAdministrator: afterFirstLogin } = await adminClient.query(
                getActiveAdministratorAvatarDocument,
            );
            expect(afterFirstLogin?.avatar).toMatchObject({
                mimeType: 'image/png',
            });
            expect(afterFirstLogin?.avatar?.source).toContain('first-profile.png');

            // Logging in again syncs a new image, which replaces the one already stored.
            await adminClient.asAnonymousUser();
            const { authenticate: secondLogin } = await adminClient.query(authenticateDocument, {
                input: authInput({
                    test_sso_strategy_admin_avatar_sync: {
                        email: emailAddress,
                        avatarFilename: 'second-profile.png',
                    },
                }),
            });
            currentUserGuard.assertSuccess(secondLogin);

            const { activeAdministrator: afterSecondLogin } = await adminClient.query(
                getActiveAdministratorAvatarDocument,
            );
            expect(afterSecondLogin?.avatar?.source).toContain('second-profile.png');
            expect(afterSecondLogin?.avatar?.id).not.toBe(afterFirstLogin?.avatar?.id);
        });
    });

    describe('external administrators at an explicit scope', () => {
        const STORE_A_TOKEN = 'ext-auth-store-a';
        const STORE_B_TOKEN = 'ext-auth-store-b';
        let storeAId: string;
        let storeBId: string;

        async function createTestStore(token: string) {
            const { storeId } = await createStore(adminClient, {
                code: token,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            return storeId.replace('T_', '');
        }

        async function createRole(code: string) {
            await adminClient.query(createRoleDocument, {
                input: { code, description: code, permissions: [Permission.ReadCatalog] },
            });
        }

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            storeAId = await createTestStore(STORE_A_TOKEN);
            storeBId = await createTestStore(STORE_B_TOKEN);
            // A Role created in a global request is global
            adminClient.setSalesChannelToken(null);
            await createRole('ext-global-role');
            // A Role created in a Store's request is owned by that Store
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            await createRole('ext-store-a-role');
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        async function assignmentsOf(email: string) {
            const user = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(User)
                .findOneOrFail({ where: { identifier: email } });
            const assignments = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(RoleAssignment)
                .find({ where: { userId: user.id }, relations: { role: true } });
            return assignments.map(a => ({
                code: a.role.code,
                storeId: a.storeId == null ? null : String(a.storeId),
            }));
        }

        async function login(email: string, roleCode: string, storeId?: string) {
            await adminClient.asAnonymousUser();
            return adminClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_scoped_admin: { email, roleCode, storeId } }),
            });
        }

        it('grants a global Role globally', async () => {
            const { authenticate } = await login('ext-global@test.com', 'ext-global-role');
            currentUserGuard.assertSuccess(authenticate);
            expect(await assignmentsOf('ext-global@test.com')).toEqual([
                { code: 'ext-global-role', storeId: null },
            ]);
        });

        it('grants a global Role in a Store', async () => {
            const { authenticate } = await login('ext-store@test.com', 'ext-global-role', storeAId);
            currentUserGuard.assertSuccess(authenticate);
            expect(await assignmentsOf('ext-store@test.com')).toEqual([
                { code: 'ext-global-role', storeId: storeAId },
            ]);
        });

        it('grants a Store-owned Role in its own Store', async () => {
            const { authenticate } = await login('ext-own-store@test.com', 'ext-store-a-role', storeAId);
            currentUserGuard.assertSuccess(authenticate);
            expect(await assignmentsOf('ext-own-store@test.com')).toEqual([
                { code: 'ext-store-a-role', storeId: storeAId },
            ]);
        });

        it('refuses a Store-owned Role in another Store', async () => {
            await expect(login('ext-other-store@test.com', 'ext-store-a-role', storeBId)).rejects.toThrow(
                /can only be assigned at the scope which owns it/,
            );
        });
    });

    // GHSA-6j36-r6pr-59x4 — an external auth strategy that forwards an unverified email must not be
    // able to link to (and thereby take over) a pre-existing account with the same email address.
    describe('account-takeover protection (GHSA-6j36-r6pr-59x4)', () => {
        const victimEmail = 'victim-ghsa@test.com';
        let victimCustomerId: string;

        beforeAll(async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Victim', lastName: 'User', emailAddress: victimEmail },
                password: 'victim-password',
            });
            customerGuard.assertSuccess(createCustomer);
            victimCustomerId = createCustomer.id;
        });

        it(
            'rejects linking an unverified external identity to an existing account',
            assertThrowsWithMessage(
                () =>
                    shopClient.query(authenticateDocument, {
                        input: authInput({ test_unverified_strategy: { email: victimEmail } }),
                    }),
                'Cannot link an unverified external authentication method to an existing account',
            ),
        );

        it('does not attach the external auth method to the victim account', async () => {
            const { customer } = await adminClient.query(getCustomerUserAuthDocument, {
                id: victimCustomerId,
            });
            const strategies = customer?.user?.authenticationMethods.map(m => m.strategy) ?? [];
            expect(strategies).not.toContain('test_unverified_strategy');
        });

        it('still allows new-account creation from an unverified external email', async () => {
            // The guard is scoped to the linking case only: a brand-new email (no pre-existing
            // account) must still be able to create an account even when verified === false.
            const newEmail = 'fresh-unverified-ghsa@test.com';
            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_unverified_strategy: { email: newEmail } }),
            });
            currentUserGuard.assertSuccess(authenticate);
            expect(authenticate.identifier).toBe(newEmail);
        });
    });

    // #5559 — external logins should store the email address in lowercase and match it regardless of case
    describe('email address case of external logins', () => {
        async function getCustomersByEmail(emailAddress: string) {
            const { customers } = await adminClient.query(getCustomerListDocument, {
                options: { filter: { emailAddress: { contains: emailAddress } } },
            });
            return customers.items;
        }

        // Simulates a Customer whose email address and User identifier are stored with capital
        // letters, as external logins before #5559 could save them
        async function setStoredEmailAddress(customer: CustomerFragmentType, emailAddress: string) {
            const { rawConnection } = server.app.get(TransactionalConnection);
            await rawConnection
                .getRepository(Customer)
                .update(customer.id.replace('T_', ''), { emailAddress });
            await rawConnection
                .getRepository(User)
                .update(customer.user!.id.replace('T_', ''), { identifier: emailAddress });
        }

        it('stores the email address of a new Customer in lowercase', async () => {
            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'Case.Test@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(authenticate);

            expect(authenticate.identifier).toBe('case.test@test-domain.com');
            const customers = await getCustomersByEmail('case.test@test-domain.com');
            expect(customers.map(c => c.emailAddress)).toEqual(['case.test@test-domain.com']);
        });

        it('links a login with the same email address in different case to the existing Customer', async () => {
            await shopClient.asAnonymousUser();
            const { authenticate: first } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'Case.Test@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(first);

            await shopClient.asAnonymousUser();
            const { authenticate: second } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'case.test@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(second);

            // MySQL and MariaDB compare the external identifier case-insensitively, so there the second
            // login finds the existing authentication method and is not linked again. The result is
            // the same on every database.
            expect(second.id).toBe(first.id);
            const customers = await getCustomersByEmail('case.test@test-domain.com');
            expect(customers).toHaveLength(1);
        });

        it('finds an existing Customer whose email address was stored with capital letters', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Legacy',
                    lastName: 'Case',
                    emailAddress: 'legacy.login@test-domain.com',
                },
            });
            customerGuard.assertSuccess(createCustomer);
            await setStoredEmailAddress(createCustomer, 'Legacy.Login@test-domain.com');

            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'legacy.login@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(authenticate);

            const customers = await getCustomersByEmail('legacy.login@test-domain.com');
            expect(customers.map(c => c.id)).toEqual([createCustomer.id]);
            expect(customers[0].user?.id).toBe(authenticate.id);
        });

        it('is not hidden by a guest Customer with the same email address', async () => {
            // A guest checkout creates a Customer without a User
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await shopClient.query(setCustomerDocument, {
                input: { firstName: 'Guest', lastName: 'Case', emailAddress: 'guest.case@test-domain.com' },
            });
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Registered',
                    lastName: 'Case',
                    emailAddress: 'temp.guest@test-domain.com',
                },
            });
            customerGuard.assertSuccess(createCustomer);
            await setStoredEmailAddress(createCustomer, 'Guest.Case@test-domain.com');

            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'guest.case@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(authenticate);

            expect(authenticate.id).toBe(createCustomer.user?.id);
            expect(await getCustomersByEmail('guest.case@test-domain.com')).toHaveLength(2);
        });

        it('links the oldest of several Customers with the same email address in different case', async () => {
            const { createCustomer: lowerId } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Lower', lastName: 'Case', emailAddress: 'temp.lower@test-domain.com' },
            });
            customerGuard.assertSuccess(lowerId);
            const { createCustomer: higherId } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Higher', lastName: 'Case', emailAddress: 'temp.higher@test-domain.com' },
            });
            customerGuard.assertSuccess(higherId);
            await setStoredEmailAddress(lowerId, 'Several.Case@test-domain.com');
            await setStoredEmailAddress(higherId, 'several.case@test-domain.com');
            // Make the Customer with the higher id the older one, so that the order of the ids
            // does not decide the result
            const { rawConnection } = server.app.get(TransactionalConnection);
            await rawConnection
                .getRepository(Customer)
                .update(higherId.id.replace('T_', ''), { createdAt: new Date('2020-01-01') });

            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_sso_strategy_shop: { email: 'SEVERAL.CASE@test-domain.com' } }),
            });
            currentUserGuard.assertSuccess(authenticate);

            expect(authenticate.id).toBe(higherId.user?.id);
        });

        it('rejects linking an unverified login whose email address differs only in case', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Case', lastName: 'Victim', emailAddress: 'case.victim@test-domain.com' },
                password: 'victim-password',
            });
            customerGuard.assertSuccess(createCustomer);

            await shopClient.asAnonymousUser();
            await expect(
                shopClient.query(authenticateDocument, {
                    input: authInput({ test_unverified_strategy: { email: 'Case.Victim@test-domain.com' } }),
                }),
            ).rejects.toThrow(
                'Cannot link an unverified external authentication method to an existing account',
            );
        });

        it('can save a Customer whose email address was stored with capital letters', async () => {
            // Two Customers whose email addresses differ only in case, as external logins before
            // #5559 could create them
            const { createCustomer: lowercase } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Lower',
                    lastName: 'Case',
                    emailAddress: 'duplicate.case@test-domain.com',
                },
            });
            customerGuard.assertSuccess(lowercase);
            const { createCustomer: capitalized } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Upper', lastName: 'Case', emailAddress: 'temp.case@test-domain.com' },
            });
            customerGuard.assertSuccess(capitalized);
            await setStoredEmailAddress(capitalized, 'Duplicate.Case@test-domain.com');

            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: {
                    id: capitalized.id,
                    emailAddress: 'Duplicate.Case@test-domain.com',
                    firstName: 'Changed',
                },
            });
            customerGuard.assertSuccess(updateCustomer);

            expect(updateCustomer.firstName).toBe('Changed');
            // The lowercase form is used by the other Customer, so the stored email address is kept
            expect(updateCustomer.emailAddress).toBe('Duplicate.Case@test-domain.com');
            expect(updateCustomer.user?.identifier).toBe('Duplicate.Case@test-domain.com');
            const customers = await getCustomersByEmail('duplicate.case@test-domain.com');
            expect(customers.map(c => c.emailAddress).sort()).toEqual([
                'Duplicate.Case@test-domain.com',
                'duplicate.case@test-domain.com',
            ]);
        });

        it('saves the email address in lowercase when only the case differs', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Single', lastName: 'Case', emailAddress: 'single.case@test-domain.com' },
                password: 'test',
            });
            customerGuard.assertSuccess(createCustomer);
            await setStoredEmailAddress(createCustomer, 'Single.Case@test-domain.com');

            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: createCustomer.id, emailAddress: 'Single.Case@test-domain.com' },
            });
            customerGuard.assertSuccess(updateCustomer);

            // The email address, the User identifier and the history all use the lowercase form
            expect(updateCustomer.emailAddress).toBe('single.case@test-domain.com');
            expect(updateCustomer.user?.identifier).toBe('single.case@test-domain.com');
            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: createCustomer.id,
                options: { filter: { type: { eq: HistoryEntryType.CUSTOMER_DETAIL_UPDATED } } },
            });
            expect(customer?.history.items.map(i => i.data.input.emailAddress)).toEqual([
                'single.case@test-domain.com',
            ]);
        });

        it('keeps a pending email address change when only the case differs', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Pending',
                    lastName: 'Case',
                    emailAddress: 'pending.case@test-domain.com',
                },
                password: 'test',
            });
            customerGuard.assertSuccess(createCustomer);
            await shopClient.asUserWithCredentials('pending.case@test-domain.com', 'test');
            await shopClient.query(requestUpdateEmailAddressDocument, {
                password: 'test',
                newEmailAddress: 'pending.new@test-domain.com',
            });
            await setStoredEmailAddress(createCustomer, 'Pending.Case@test-domain.com');
            const getNativeAuthMethod = () =>
                server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(NativeAuthenticationMethod)
                    .findOneOrFail({ where: { user: { id: createCustomer.user!.id.replace('T_', '') } } });
            const before = await getNativeAuthMethod();
            expect(before.identifierChangeToken).toEqual(expect.any(String));

            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: createCustomer.id, emailAddress: 'Pending.Case@test-domain.com' },
            });
            customerGuard.assertSuccess(updateCustomer);

            const after = await getNativeAuthMethod();
            expect(after.pendingIdentifier).toBe('pending.new@test-domain.com');
            expect(after.identifierChangeToken).toBe(before.identifierChangeToken);
        });

        it('still rejects changing the email address to one used by another Customer', async () => {
            const { createCustomer: existing } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Taken', lastName: 'Case', emailAddress: 'taken.case@test-domain.com' },
            });
            customerGuard.assertSuccess(existing);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Other', lastName: 'Case', emailAddress: 'other.case@test-domain.com' },
            });
            customerGuard.assertSuccess(createCustomer);

            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: createCustomer.id, emailAddress: 'Taken.Case@test-domain.com' },
            });
            customerGuard.assertErrorResult(updateCustomer);

            expect(updateCustomer.errorCode).toBe(ErrorCode.EMAIL_ADDRESS_CONFLICT_ERROR);
        });

        describe('in several Stores', () => {
            const SECOND_CHANNEL_TOKEN = 'email-case-second-channel';
            const THIRD_CHANNEL_TOKEN = 'email-case-third-channel';
            const storeIdsByToken = new Map<string, string>();

            beforeAll(async () => {
                for (const token of [SECOND_CHANNEL_TOKEN, THIRD_CHANNEL_TOKEN]) {
                    const { storeId } = await createStore(adminClient, {
                        code: token,
                        token,
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: true,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    });
                    storeIdsByToken.set(token, storeId.replace('T_', ''));
                }
            });

            afterAll(() => {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            });

            async function createCustomerInChannel(channelToken: string, emailAddress: string) {
                adminClient.setSalesChannelToken(channelToken);
                const { createCustomer } = await adminClient.query(createCustomerDocument, {
                    input: { firstName: 'Channel', lastName: 'Case', emailAddress: `temp.${emailAddress}` },
                });
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                customerGuard.assertSuccess(createCustomer);
                await setStoredEmailAddress(createCustomer, emailAddress);
                return createCustomer;
            }

            async function authenticateInSecondChannel(
                emailAddress: string,
                strategy = 'test_sso_strategy_shop',
            ) {
                // Log out first, so that the logout request does not assign the previous User to the Channel
                await shopClient.asAnonymousUser();
                shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                const { authenticate } = await shopClient.query(authenticateDocument, {
                    input: { [strategy]: { email: emailAddress } },
                });
                // The Customer is assigned to the Channel on the first request of the new session
                await shopClient.query(getActiveCustomerDocument);
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                currentUserGuard.assertSuccess(authenticate);
                return authenticate;
            }

            /** The Customers with the email address which are linked to the Channel's Store. */
            async function getCustomerIdsInChannel(channelToken: string, emailAddress: string) {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                const customers = await getCustomersByEmail(emailAddress);
                const storeId = storeIdsByToken.get(channelToken)!;
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
                const linkService = server.app.get(CustomerStoreLinkService);
                const linked: string[] = [];
                for (const c of customers) {
                    if (await linkService.isLinked(ctx, c.id.replace('T_', ''), storeId)) {
                        linked.push(c.id);
                    }
                }
                return linked;
            }

            it('links a Customer of another Store and assigns it to the current Store', async () => {
                const customer = await createCustomerInChannel(
                    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                    'Other.Channel@test-domain.com',
                );

                const authenticate = await authenticateInSecondChannel('other.channel@test-domain.com');

                expect(authenticate.id).toBe(customer.user?.id);
                expect(
                    await getCustomerIdsInChannel(SECOND_CHANNEL_TOKEN, 'other.channel@test-domain.com'),
                ).toEqual([customer.id]);
            });

            it('keeps the other Stores of a linked Customer', async () => {
                const customer = await createCustomerInChannel(
                    THIRD_CHANNEL_TOKEN,
                    'Third.Channel@test-domain.com',
                );

                const authenticate = await authenticateInSecondChannel('third.channel@test-domain.com');

                expect(authenticate.id).toBe(customer.user?.id);
                for (const token of [THIRD_CHANNEL_TOKEN, SECOND_CHANNEL_TOKEN]) {
                    expect(await getCustomerIdsInChannel(token, 'third.channel@test-domain.com')).toEqual([
                        customer.id,
                    ]);
                }
            });

            it('does not assign a linked Customer when the CustomerStoreLinkStrategy declines', async () => {
                const strategy = 'test_sso_strategy_shop_channel_scoped';
                const customer = await createCustomerInChannel(
                    THIRD_CHANNEL_TOKEN,
                    'Gated.Channel@test-domain.com',
                );
                customerStoreLinkStrategy.canAssign = false;
                try {
                    const first = await authenticateInSecondChannel(
                        'gated.channel@test-domain.com',
                        strategy,
                    );
                    // The strategy does not find the User in this Channel, so it links the account again
                    const second = await authenticateInSecondChannel(
                        'gated.channel@test-domain.com',
                        strategy,
                    );

                    expect(first.id).toBe(customer.user?.id);
                    expect(second.id).toBe(customer.user?.id);
                } finally {
                    customerStoreLinkStrategy.canAssign = true;
                }
                expect(
                    await getCustomerIdsInChannel(SECOND_CHANNEL_TOKEN, 'gated.channel@test-domain.com'),
                ).toEqual([]);

                // The second login neither adds another authentication method nor another history entry
                const authMethods = await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(ExternalAuthenticationMethod)
                    .find({ where: { user: { id: customer.user!.id.replace('T_', '') }, strategy } });
                expect(authMethods).toHaveLength(1);
                const { customer: withHistory } = await adminClient.query(getCustomerHistoryDocument, {
                    id: customer.id,
                    options: { filter: { type: { eq: HistoryEntryType.CUSTOMER_REGISTERED } } },
                });
                expect(withHistory?.history.items.filter(i => i.data.strategy === strategy)).toHaveLength(1);
            });

            it('lets an unverified external login sign in to another Store', async () => {
                const input = {
                    test_sso_strategy_shop_channel_scoped: {
                        email: 'unverified.channel@test-domain.com',
                        verified: false,
                    },
                };
                await shopClient.asAnonymousUser();
                const { authenticate: first } = await shopClient.query(authenticateDocument, {
                    input: authInput(input),
                });
                currentUserGuard.assertSuccess(first);

                // The strategy does not find the User in the second Channel, so it calls
                // createCustomerAndUser() again for the identity which is linked already
                // Log out first, so that the logout request does not assign the previous User to the Channel
                await shopClient.asAnonymousUser();
                shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
                const { authenticate: second } = await shopClient.query(authenticateDocument, {
                    input: authInput(input),
                });
                shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                currentUserGuard.assertSuccess(second);

                expect(second.id).toBe(first.id);
            });

            it('prefers a Customer of the current Store', async () => {
                await createCustomerInChannel(
                    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                    'Current.Channel@test-domain.com',
                );
                const inSecondChannel = await createCustomerInChannel(
                    SECOND_CHANNEL_TOKEN,
                    'current.channel@test-domain.com',
                );

                const authenticate = await authenticateInSecondChannel('current.channel@test-domain.com');

                expect(authenticate.id).toBe(inSecondChannel.user?.id);
            });
        });
    });

    describe('native auth', () => {
        const testEmailAddress = 'test-person@testdomain.com';

        // https://github.com/vendurehq/vendure/issues/486#issuecomment-704991768
        it('allows login for an email address which is shared by a previously-deleted Customer', async () => {
            const { createCustomer: result1 } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Test',
                    lastName: 'Person',
                    emailAddress: testEmailAddress,
                },
                password: 'password1',
            });
            customerGuard.assertSuccess(result1);

            await adminClient.query(deleteCustomerDocument, {
                id: result1.id,
            });

            const { createCustomer: result2 } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: 'Test',
                    lastName: 'Person',
                    emailAddress: testEmailAddress,
                },
                password: 'password2',
            });
            customerGuard.assertSuccess(result2);

            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: {
                    native: {
                        username: testEmailAddress,
                        password: 'password2',
                    },
                },
            });
            currentUserGuard.assertSuccess(authenticate);

            expect(pick(authenticate, ['id', 'identifier'])).toEqual({
                id: result2.user!.id,
                identifier: result2.emailAddress,
            });
        });
    });

    // https://github.com/vendurehq/vendure/issues/5621
    describe('input naming no strategy', () => {
        const invalidCredentials = {
            authenticationError: '',
            errorCode: ErrorCode.INVALID_CREDENTIALS_ERROR,
            message: 'The provided credentials are invalid',
        };

        beforeAll(async () => {
            await adminClient.asAnonymousUser();
            await shopClient.asAnonymousUser();
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        it('returns InvalidCredentialsError on the Shop API for an empty input', async () => {
            const { authenticate } = await shopClient.query(authenticateDocument, { input: {} });

            expect(authenticate).toEqual(invalidCredentials);
        });

        it('returns InvalidCredentialsError on the Shop API for a strategy with null data', async () => {
            const { authenticate } = await shopClient.query(authenticateDocument, {
                input: authInput({ test_strategy: null }),
            });

            expect(authenticate).toEqual(invalidCredentials);
        });

        it('returns InvalidCredentialsError on the Admin API for an empty input', async () => {
            const { authenticate } = await adminClient.query(authenticateDocument, { input: {} });

            expect(authenticate).toEqual(invalidCredentials);
        });

        it('returns InvalidCredentialsError on the Admin API for a strategy with null data', async () => {
            const { authenticate } = await adminClient.query(authenticateDocument, {
                input: { native: null },
            });

            expect(authenticate).toEqual(invalidCredentials);
        });

        it('does not create a session on either API', async () => {
            await expect(shopClient.query(MeDocument)).rejects.toThrow(
                'You are not currently authorized to perform this action',
            );
            await expect(adminClient.query(MeDocument)).rejects.toThrow(
                'You are not currently authorized to perform this action',
            );
        });
    });
});

describe('No NativeAuthStrategy on Shop API', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            authOptions: {
                shopAuthenticationStrategy: [new TestAuthenticationStrategy()],
            },
        }),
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

    // https://github.com/vendurehq/vendure/issues/2282
    it('can log in to Admin API', async () => {
        const { login } = await adminClient.query(attemptLoginDocument, {
            username: 'superadmin',
            password: 'superadmin',
        });

        currentUserGuard.assertSuccess(login);
        expect(login.identifier).toBe('superadmin');
    });
});
