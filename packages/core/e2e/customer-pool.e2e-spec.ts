/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { OnModuleInit } from '@nestjs/common';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    AuthenticationStrategy,
    EventBus,
    EventBusModule,
    ExternalAuthenticationService,
    Injector,
    mergeConfig,
    PasswordResetEvent,
    RequestContext,
    VendurePlugin,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    attemptLoginDocument,
    createCustomerDocument,
    getCustomerListDocument,
    MeDocument,
    updateCustomerDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    registerAccountDocument,
    requestPasswordResetDocument,
    resetPasswordDocument,
    setCustomerDocument,
    updatePasswordDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { listProductsInStores } from './utils/store-catalog-listing';
/**
 * Customer accounts scoped by CustomerPool.
 *
 * Two brands share one Vendure instance and must have independent customer bases, so each brand's
 * Store is on its own pool, and the same email address is a different person (different password,
 * profile and orders) on each brand. A second Store of brand A shares brand A's pool, and so its
 * customers. The default Store stays on the default pool.
 */

const BRAND_A = { code: 'brand-a', token: 'brand-a-token', pool: 'brand-a' };
const BRAND_A2 = { code: 'brand-a-outlet', token: 'brand-a-outlet-token', pool: 'brand-a' };
const BRAND_B = { code: 'brand-b', token: 'brand-b-token', pool: 'brand-b' };
const FORBIDDEN_MESSAGE = 'You are not currently authorized to perform this action';

const passwordResetEvents: PasswordResetEvent[] = [];
const storeIds: Record<string, string> = {};

/** A social-login style strategy that uses the recommended customer lookup. */
class TestSocialStrategy implements AuthenticationStrategy<{ sub: string; email: string; name: string }> {
    readonly name = 'social';
    private external: ExternalAuthenticationService;
    init(injector: Injector) {
        this.external = injector.get(ExternalAuthenticationService);
    }
    defineInputType() {
        return gql`
            input SocialAuthInput {
                sub: String!
                email: String!
                name: String!
            }
        `;
    }
    async authenticate(ctx: RequestContext, data: { sub: string; email: string; name: string }) {
        const user = await this.external.findCustomerUser(ctx, this.name, data.sub);
        if (user) {
            return user;
        }
        return this.external.createCustomerAndUser(ctx, {
            strategy: this.name,
            externalIdentifier: data.sub,
            emailAddress: data.email,
            firstName: data.name,
            lastName: 'Social',
            verified: true,
        });
    }
}

const SOCIAL_LOGIN = gql`
    mutation SocialLogin($sub: String!, $email: String!, $name: String!) {
        authenticate(input: { social: { sub: $sub, email: $email, name: $name } }) {
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                errorCode
            }
        }
    }
`;

const CREATE_CUSTOMER_POOL = graphql(`
    mutation CreateCustomerPool($code: String!) {
        createCustomerPool(input: { code: $code }) {
            id
            code
        }
    }
`);

const CREATE_CUSTOMER_GROUP = graphql(`
    mutation CreateCustomerGroup($input: CreateCustomerGroupInput!) {
        createCustomerGroup(input: $input) {
            id
            name
            pool {
                id
                code
            }
        }
    }
`);

const ADD_CUSTOMERS_TO_GROUP = graphql(`
    mutation AddCustomersToGroup($groupId: ID!, $customerIds: [ID!]!) {
        addCustomersToGroup(customerGroupId: $groupId, customerIds: $customerIds) {
            id
        }
    }
`);

@VendurePlugin({ imports: [EventBusModule] })
class CapturePasswordResetPlugin implements OnModuleInit {
    constructor(private eventBus: EventBus) {}
    onModuleInit() {
        this.eventBus.ofType(PasswordResetEvent).subscribe(e => passwordResetEvents.push(e));
    }
}

describe('Customer pools', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            authOptions: {
                requireVerification: false,
                shopAuthenticationStrategy: [
                    ...(testConfig().authOptions.shopAuthenticationStrategy ?? []),
                    new TestSocialStrategy(),
                ],
            },
            plugins: [CapturePasswordResetPlugin],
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
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const poolIds: Record<string, string> = {};
        // A customer pool and a Store of another pool are created in a global context
        adminClient.setSalesChannelToken(null);
        for (const pool of [BRAND_A.pool, BRAND_B.pool]) {
            const { createCustomerPool } = await adminClient.query(CREATE_CUSTOMER_POOL, { code: pool });
            poolIds[pool] = createCustomerPool.id;
        }
        for (const { code, token, pool } of [BRAND_A, BRAND_A2, BRAND_B]) {
            adminClient.setSalesChannelToken(null);
            const { storeId } = await createStore(adminClient, {
                code,
                token,
                customerPoolId: poolIds[pool],
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            storeIds[code] = storeId;
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await listProductsInStores(adminClient, ['T_1'], [storeId]);
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        passwordResetEvents.length = 0;
    });

    /** Events are published after the transaction commits, so they arrive after the response. */
    async function waitForPasswordResetEvents(count: number) {
        const deadline = Date.now() + 5000;
        while (passwordResetEvents.length < count && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(passwordResetEvents.length).toBeGreaterThanOrEqual(count);
    }

    async function register(channelToken: string, emailAddress: string, password: string, firstName: string) {
        shopClient.setSalesChannelToken(channelToken);
        await shopClient.asAnonymousUser();
        const { registerCustomerAccount } = await shopClient.query(registerAccountDocument, {
            input: { emailAddress, password, firstName, lastName: 'Test' },
        });
        return registerCustomerAccount;
    }

    async function login(channelToken: string, username: string, password: string) {
        shopClient.setSalesChannelToken(channelToken);
        await shopClient.asAnonymousUser();
        const { login: result } = await shopClient.query(attemptLoginDocument, { username, password });
        shopClient.setSalesChannelToken(channelToken);
        return result;
    }

    /** A null token lists in a global context, which sees every pool. */
    async function customersOn(channelToken: string | null, emailAddress: string) {
        adminClient.setSalesChannelToken(channelToken);
        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { filter: { emailAddress: { eq: emailAddress } } },
        });
        return customers.items;
    }

    async function guestCheckout(channelToken: string, emailAddress: string, firstName: string) {
        shopClient.setSalesChannelToken(channelToken);
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { emailAddress, firstName, lastName: 'Guest' },
        });
        return setCustomerForOrder;
    }

    it('the same email can register an independent account on each brand', async () => {
        expect(await register(BRAND_A.token, 'alice@test.com', 'alice-a-pass', 'AliceA')).toEqual({
            success: true,
        });
        expect(await register(BRAND_B.token, 'alice@test.com', 'alice-b-pass', 'AliceB')).toEqual({
            success: true,
        });

        const loginB = await login(BRAND_B.token, 'alice@test.com', 'alice-b-pass');
        expect((loginB as any).identifier).toBe('alice@test.com');
        const loginA = await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        expect((loginA as any).identifier).toBe('alice@test.com');

        const [onA] = await customersOn(BRAND_A.token, 'alice@test.com');
        const [onB] = await customersOn(BRAND_B.token, 'alice@test.com');
        expect(onA.firstName).toBe('AliceA');
        expect(onB?.firstName).toBe('AliceB');
        expect(onB?.id).not.toBe(onA.id);
    });

    it("brand A's password does not log in on brand B", async () => {
        await register(BRAND_A.token, 'dave@test.com', 'dave-a-pass', 'Dave');
        const result = await login(BRAND_B.token, 'dave@test.com', 'dave-a-pass');
        expect((result as any).errorCode).toBe('INVALID_CREDENTIALS_ERROR');
    });

    it('a session from brand A does not authenticate on brand B', async () => {
        await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe('alice@test.com');

        shopClient.setSalesChannelToken(BRAND_B.token);
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        expect(activeCustomer).toBeNull();
    });

    it('guest checkout on brand B with an email registered on brand A', async () => {
        await register(BRAND_A.token, 'bob@test.com', 'bob-a-pass', 'BobA');
        const result = await guestCheckout(BRAND_B.token, 'bob@test.com', 'BobB');
        expect((result as any).errorCode).toBeUndefined();
        const [onA] = await customersOn(BRAND_A.token, 'bob@test.com');
        expect((result as any).customer.id).not.toBe(onA.id);
        expect(onA.firstName).toBe('BobA');
    });

    it("guest checkout on brand B does not touch brand A's guest customer", async () => {
        const first = await guestCheckout(BRAND_A.token, 'carol@test.com', 'CarolA');
        const second = await guestCheckout(BRAND_B.token, 'carol@test.com', 'CarolB');
        expect((second as any).customer.id).not.toBe((first as any).customer.id);
        const [onA] = await customersOn(BRAND_A.token, 'carol@test.com');
        expect(onA.firstName).toBe('CarolA');
    });

    it('an admin creating a customer on brand B does not merge with brand A', async () => {
        await register(BRAND_A.token, 'erin@test.com', 'erin-a-pass', 'ErinA');
        adminClient.setSalesChannelToken(BRAND_B.token);
        const { createCustomer } = await adminClient.query(createCustomerDocument, {
            input: { emailAddress: 'erin@test.com', firstName: 'ErinB', lastName: 'Test' },
        });
        const [onA] = await customersOn(BRAND_A.token, 'erin@test.com');
        expect(onA.firstName).toBe('ErinA');
        expect((createCustomer as any).id).not.toBe(onA.id);
    });

    it('password reset on brand B for an email that only exists on brand A', async () => {
        await register(BRAND_A.token, 'frank@test.com', 'frank-a-pass', 'Frank');
        shopClient.setSalesChannelToken(BRAND_B.token);
        await shopClient.asAnonymousUser();
        // #3469: this used to fail with "Cannot locate a Customer for the user", which disclosed that
        // the email has an account somewhere on the instance.
        const { requestPasswordReset } = await shopClient.query(requestPasswordResetDocument, {
            identifier: 'frank@test.com',
        });
        expect(requestPasswordReset).toEqual({ success: true });
        // A request on brand A afterwards is the control: its event is published after any event
        // the brand B request would have caused.
        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.query(requestPasswordResetDocument, { identifier: 'frank@test.com' });
        await waitForPasswordResetEvents(1);
        expect(passwordResetEvents.map(e => e.ctx.store?.code)).toEqual([BRAND_A.code]);
    });

    it('a brand B session does not authenticate on the default channel', async () => {
        await login(BRAND_B.token, 'alice@test.com', 'alice-b-pass');
        // Every Customer is joined to the default Channel for Admin API visibility, but the default
        // Channel's Store is outside brand B's pool, so that membership grants nothing there.
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        expect(activeCustomer).toBeNull();
    });

    it('a global context lists customers of every brand in the Admin API', async () => {
        const all = await customersOn(null, 'alice@test.com');
        expect(all.map(c => c.firstName).sort()).toEqual(['AliceA', 'AliceB']);
    });

    it('the Admin API gives the pool of each Customer and the number of pools', async () => {
        adminClient.setSalesChannelToken(null);
        const { customers, globalSettings } = await adminClient.query(gql`
            query {
                customers(options: { filter: { emailAddress: { eq: "alice@test.com" } } }) {
                    items {
                        firstName
                        pool {
                            code
                        }
                    }
                }
                globalSettings {
                    serverConfig {
                        customerPoolCount
                    }
                }
            }
        `);
        const byName = Object.fromEntries(customers.items.map((c: any) => [c.firstName, c.pool.code]));
        expect(byName).toEqual({ AliceA: BRAND_A.pool, AliceB: BRAND_B.pool });
        // The default pool and the two brand pools
        expect(globalSettings.serverConfig.customerPoolCount).toBe(3);
    });

    it("login.scopes only lists the Stores of the Customer's pool", async () => {
        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.asAnonymousUser();
        const { login: result } = await shopClient.query(gql`
            mutation {
                login(username: "alice@test.com", password: "alice-a-pass") {
                    ... on CurrentUser {
                        scopes {
                            stores {
                                storeId
                            }
                        }
                    }
                }
            }
        `);
        expect(result.scopes.stores.map((s: any) => s.storeId)).toEqual([storeIds[BRAND_A.code]]);
    });

    it('an external login creates a separate account per brand', async () => {
        const loginWith = async (token: string, name: string) => {
            shopClient.setSalesChannelToken(token);
            await shopClient.asAnonymousUser();
            const { authenticate } = await shopClient.query(SOCIAL_LOGIN, {
                sub: 'social-123',
                email: 'gina@test.com',
                name,
            });
            return authenticate;
        };
        const a1 = await loginWith(BRAND_A.token, 'GinaA');
        const b1 = await loginWith(BRAND_B.token, 'GinaB');
        const a2 = await loginWith(BRAND_A.token, 'ignored');
        expect(b1.id).not.toBe(a1.id);
        expect(a2.id).toBe(a1.id);
        const [onA] = await customersOn(BRAND_A.token, 'gina@test.com');
        const [onB] = await customersOn(BRAND_B.token, 'gina@test.com');
        expect(onA.firstName).toBe('GinaA');
        expect(onB.firstName).toBe('GinaB');
    });

    it('a first external login on brand A is a guest on brand B straight away', async () => {
        // The Customer is created in the login's transaction, so the session is cached before
        // it commits. The next request, on another Channel, must still see the session's pool.
        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.asAnonymousUser();
        const { authenticate } = await shopClient.query(SOCIAL_LOGIN, {
            sub: 'social-first-login',
            email: 'kate@test.com',
            name: 'Kate',
        });
        expect(authenticate.identifier).toBe('kate@test.com');
        shopClient.setSalesChannelToken(BRAND_B.token);
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { emailAddress: 'kate-guest@test.com', firstName: 'Kate', lastName: 'Guest' },
        });
        expect((setCustomerForOrder as any).errorCode).toBeUndefined();
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        expect(activeCustomer).toBeNull();
    });

    it('password reset on brand A works for the brand A account', async () => {
        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.asAnonymousUser();
        const { requestPasswordReset } = await shopClient.query(requestPasswordResetDocument, {
            identifier: 'frank@test.com',
        });
        expect(requestPasswordReset).toEqual({ success: true });
        await waitForPasswordResetEvents(1);
        expect(passwordResetEvents.length).toBe(1);
    });
    // A session from another pool must be fully anonymous, not just lack permissions.
    it('a brand A session can check out as a guest on brand B', async () => {
        await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        shopClient.setSalesChannelToken(BRAND_B.token);
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { emailAddress: 'jack@test.com', firstName: 'Jack', lastName: 'Guest' },
        });
        expect((setCustomerForOrder as any).errorCode).toBeUndefined();
        expect((setCustomerForOrder as any).customer.emailAddress).toBe('jack@test.com');
    });

    it('a brand A session cannot change the brand A password from brand B', async () => {
        await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        shopClient.setSalesChannelToken(BRAND_B.token);
        await assertThrowsWithMessage(
            () => shopClient.query(updatePasswordDocument, { old: 'alice-a-pass', new: 'changed' }),
            FORBIDDEN_MESSAGE,
        )();
        const result = await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        expect((result as any).identifier).toBe('alice@test.com');
    });

    it('a password reset token from brand A is refused on brand B and changes nothing', async () => {
        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.asAnonymousUser();
        await shopClient.query(requestPasswordResetDocument, { identifier: 'frank@test.com' });
        await waitForPasswordResetEvents(1);
        const token = (
            passwordResetEvents[0].user.authenticationMethods.find(m => 'passwordResetToken' in m) as any
        ).passwordResetToken;
        expect(token).toBeTruthy();

        shopClient.setSalesChannelToken(BRAND_B.token);
        const { resetPassword: onB } = await shopClient.query(resetPasswordDocument, {
            token,
            password: 'frank-new',
        });
        expect((onB as any).errorCode).toBe('PASSWORD_RESET_TOKEN_INVALID_ERROR');
        expect(((await login(BRAND_A.token, 'frank@test.com', 'frank-a-pass')) as any).identifier).toBe(
            'frank@test.com',
        );

        shopClient.setSalesChannelToken(BRAND_A.token);
        await shopClient.asAnonymousUser();
        const { resetPassword: onA } = await shopClient.query(resetPasswordDocument, {
            token,
            password: 'frank-new',
        });
        expect((onA as any).identifier).toBe('frank@test.com');
    });

    it('a global admin can give a brand B customer an email used only on brand A', async () => {
        await register(BRAND_A.token, 'ivy@test.com', 'ivy-a-pass', 'IvyA');
        await register(BRAND_B.token, 'henry@test.com', 'henry-b-pass', 'Henry');
        const [henry] = await customersOn(BRAND_B.token, 'henry@test.com');
        adminClient.setSalesChannelToken(null);
        const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
            input: { id: henry.id, emailAddress: 'ivy@test.com' },
        });
        expect((updateCustomer as any).errorCode).toBeUndefined();
        expect((updateCustomer as any).emailAddress).toBe('ivy@test.com');
    });

    it("a global admin cannot give a brand B customer another brand B user's email", async () => {
        const [henry] = await customersOn(BRAND_B.token, 'ivy@test.com');
        adminClient.setSalesChannelToken(null);
        const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
            input: { id: henry.id, emailAddress: 'alice@test.com' },
        });
        expect((updateCustomer as any).errorCode).toBe('EMAIL_ADDRESS_CONFLICT_ERROR');
    });

    it('a global admin can create a customer whose email is used on the brands', async () => {
        // A Store of the default pool creates the Customer, a global context lists every pool
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createCustomer } = await adminClient.query(createCustomerDocument, {
            input: { emailAddress: 'ivy@test.com', firstName: 'IvyDefault', lastName: 'Test' },
        });
        expect((createCustomer as any).errorCode).toBeUndefined();
        const all = await customersOn(null, 'ivy@test.com');
        expect(all.map(c => c.firstName).sort()).toEqual(['Henry', 'IvyA', 'IvyDefault']);
    });

    it("two Stores of one pool share the pool's accounts, with one login", async () => {
        await register(BRAND_A.token, 'lena@test.com', 'lena-pass', 'Lena');

        const onOutlet = await login(BRAND_A2.token, 'lena@test.com', 'lena-pass');
        expect((onOutlet as any).identifier).toBe('lena@test.com');
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        const [onA] = await customersOn(BRAND_A.token, 'lena@test.com');
        expect(activeCustomer?.id).toBe(onA.id);

        // Registering again on the other Store of the pool is the same account
        expect(await register(BRAND_A2.token, 'lena@test.com', 'other-pass', 'LenaOutlet')).toEqual({
            success: true,
        });
        expect((await login(BRAND_A2.token, 'lena@test.com', 'other-pass')) as any).toHaveProperty(
            'errorCode',
            'INVALID_CREDENTIALS_ERROR',
        );
    });

    it("a brand A session is signed in on the other Store of brand A's pool", async () => {
        await login(BRAND_A.token, 'alice@test.com', 'alice-a-pass');
        shopClient.setSalesChannelToken(BRAND_A2.token);
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe('alice@test.com');
    });

    it('a customer group of one pool refuses a Customer of another pool', async () => {
        const [aliceA] = await customersOn(BRAND_A.token, 'alice@test.com');
        const [aliceB] = await customersOn(BRAND_B.token, 'alice@test.com');
        adminClient.setSalesChannelToken(BRAND_A.token);
        const { createCustomerGroup } = await adminClient.query(CREATE_CUSTOMER_GROUP, {
            input: { name: 'brand-a-vip', customerIds: [aliceA.id] },
        });
        expect(createCustomerGroup.pool.code).toBe(BRAND_A.pool);

        // From a global context, which sees every pool, so the refusal is the pool rule
        adminClient.setSalesChannelToken(null);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(ADD_CUSTOMERS_TO_GROUP, {
                    groupId: createCustomerGroup.id,
                    customerIds: [aliceB.id],
                }),
            'A CustomerGroup can only hold Customers of its own CustomerPool',
        )();
        await assertThrowsWithMessage(
            () =>
                adminClient.query(CREATE_CUSTOMER_GROUP, {
                    input: {
                        name: 'mixed',
                        poolId: createCustomerGroup.pool.id,
                        customerIds: [aliceA.id, aliceB.id],
                    },
                }),
            'A CustomerGroup can only hold Customers of its own CustomerPool',
        )();
    });

    it("a customer group is created in the active Store's pool, and is not seen from another pool", async () => {
        adminClient.setSalesChannelToken(BRAND_B.token);
        const { customerGroups } = await adminClient.query(gql`
            query {
                customerGroups {
                    items {
                        name
                    }
                }
            }
        `);
        expect(customerGroups.items.map((g: any) => g.name)).not.toContain('brand-a-vip');

        adminClient.setSalesChannelToken(null);
        const { customerGroups: all } = await adminClient.query(gql`
            query {
                customerGroups {
                    items {
                        name
                        pool {
                            code
                        }
                        customers {
                            items {
                                firstName
                            }
                        }
                    }
                }
            }
        `);
        const vip = all.items.find((g: any) => g.name === 'brand-a-vip');
        expect(vip.pool.code).toBe(BRAND_A.pool);
        expect(vip.customers.items.map((c: any) => c.firstName)).toEqual(['AliceA']);
    });

    it('a global context names the pool of a new customer group', async () => {
        const [aliceB] = await customersOn(BRAND_B.token, 'alice@test.com');
        adminClient.setSalesChannelToken(null);
        const { customerPools } = await adminClient.query(gql`
            query {
                customerPools {
                    items {
                        id
                        code
                    }
                }
            }
        `);
        const poolB = customerPools.items.find((p: any) => p.code === BRAND_B.pool);
        const { createCustomerGroup } = await adminClient.query(CREATE_CUSTOMER_GROUP, {
            input: { name: 'brand-b-vip', poolId: poolB.id, customerIds: [aliceB.id] },
        });
        expect(createCustomerGroup.name).toBe('brand-b-vip');
        expect(createCustomerGroup.pool.code).toBe(BRAND_B.pool);

        // The group is in brand B's pool, so brand B's Store lists it, and only it
        adminClient.setSalesChannelToken(BRAND_B.token);
        const { customerGroups } = await adminClient.query(gql`
            query {
                customerGroups {
                    items {
                        name
                        pool {
                            code
                        }
                    }
                }
            }
        `);
        expect(customerGroups.items.map((g: any) => g.name)).toEqual(['brand-b-vip']);
        expect(customerGroups.items[0].pool.code).toBe(BRAND_B.pool);

        // A Store context cannot name another pool
        adminClient.setSalesChannelToken(BRAND_A.token);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(CREATE_CUSTOMER_GROUP, {
                    input: { name: 'sneaky', poolId: poolB.id },
                }),
            'No CustomerPool with the id',
        )();
    });
});
