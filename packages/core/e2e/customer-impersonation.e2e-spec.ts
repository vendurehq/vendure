/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { OnModuleInit } from '@nestjs/common';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    HistoryEntryType,
    LanguageCode,
    OwnerKind,
    Permission,
} from '@vendure/common/lib/generated-types';
import {
    AuthenticatedSession,
    ConfigService,
    CustomerImpersonationCode,
    CustomerImpersonationEvent,
    DefaultCustomerImpersonationStrategy,
    EventBus,
    EventBusModule,
    mergeConfig,
    RequestContext,
    SessionService,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import crypto from 'crypto';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createRoleDocument,
    getCustomerListDocument,
    getOrderHistoryDocument,
    MeDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    requestUpdateEmailAddressDocument,
    setCustomerDocument,
    updateEmailAddressDocument,
    updatePasswordDocument,
} from './graphql/shop-definitions';
import { pollUntil } from './utils/poll-until';
import { listProductsInStores } from './utils/store-catalog-listing';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

class StorefrontImpersonationStrategy extends DefaultCustomerImpersonationStrategy {
    getStorefrontUrl(ctx: RequestContext, { code }: { code: string }) {
        return `https://shop.example.com/impersonate#code=${code}`;
    }
}

const FORBIDDEN_MESSAGE = 'You are not currently authorized to perform this action';
const SUPPORT_ADMIN = {
    emailAddress: 'sam@test.com',
    password: 'sam-pass',
    firstName: 'Sam',
    lastName: 'Support',
};
const OTHER_ADMIN = {
    emailAddress: 'olly@test.com',
    password: 'olly-pass',
    firstName: 'Olly',
    lastName: 'Other',
};
const STORE_ADMIN = {
    emailAddress: 'stella@test.com',
    password: 'stella-pass',
    firstName: 'Stella',
    lastName: 'Store',
};
const DEFAULT_STORE_ADMIN = {
    emailAddress: 'dora@test.com',
    password: 'dora-pass',
    firstName: 'Dora',
    lastName: 'Default',
};
const SAME_POOL_CHANNEL = { code: 'same-pool', token: 'same-pool-token' };
const OTHER_POOL_CHANNEL = { code: 'other-pool', token: 'other-pool-token' };

const events: CustomerImpersonationEvent[] = [];

@VendurePlugin({ imports: [EventBusModule] })
class CaptureImpersonationEventsPlugin implements OnModuleInit {
    constructor(private eventBus: EventBus) {}
    onModuleInit() {
        this.eventBus.ofType(CustomerImpersonationEvent).subscribe(event => events.push(event));
    }
}

const createCodeDocument = adminGraphql(`
    mutation CreateCustomerImpersonationCode($customerId: ID!) {
        createCustomerImpersonationCode(customerId: $customerId) {
            ... on CustomerImpersonationCode {
                code
                expiresAt
                storefrontUrl
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const sessionsDocument = adminGraphql(`
    query CustomerImpersonationSessions($options: CustomerImpersonationSessionListOptions) {
        customerImpersonationSessions(options: $options) {
            totalItems
            items {
                id
                expiresAt
                customer {
                    id
                }
                administrator {
                    emailAddress
                }
            }
        }
    }
`);

const endSessionDocument = adminGraphql(`
    mutation EndCustomerImpersonationSession($id: ID!) {
        endCustomerImpersonationSession(id: $id) {
            success
        }
    }
`);

const createSellerDocument = adminGraphql(`
    mutation CreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const createCustomerPoolDocument = adminGraphql(`
    mutation CreateCustomerPool($code: String!) {
        createCustomerPool(input: { code: $code }) {
            id
        }
    }
`);

const startSessionDocument = shopGraphql(`
    mutation StartImpersonationSession($code: String!) {
        startImpersonationSession(code: $code) {
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const activeImpersonationDocument = shopGraphql(`
    query ActiveImpersonation {
        activeImpersonation {
            administratorName
            expiresAt
        }
    }
`);

const shopLogoutDocument = shopGraphql(`
    mutation Logout {
        logout {
            success
        }
    }
`);

const shopOrderHistoryDocument = shopGraphql(`
    query OrderHistory($code: String!) {
        orderByCode(code: $code) {
            id
            history {
                items {
                    type
                }
            }
        }
    }
`);

describe('Customer impersonation', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            authOptions: {
                customerImpersonation: {
                    impersonationStrategy: new StorefrontImpersonationStrategy(),
                },
            },
            plugins: [CaptureImpersonationEventsPlugin],
        }),
    );

    let buyer: { id: string; emailAddress: string; firstName: string; lastName: string };
    let guestCustomerId: string;
    let sellerId: string;

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another.
        // The setup of the Roles, Stores and CustomerPools below is global.
        adminClient.setSalesChannelToken(null);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        const { createRole: impersonator } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'impersonator',
                description: 'Support',
                permissions: [Permission.ImpersonateCustomer, Permission.ReadCustomer, Permission.ReadOrder],
            },
        });
        const { createRole: reader } = await adminClient.query(createRoleDocument, {
            input: { code: 'reader', description: 'Reader', permissions: [Permission.ReadCustomer] },
        });

        const { customers } = await adminClient.query(getCustomerListDocument);
        buyer = customers.items[0];

        // A guest checkout creates a Customer without a User
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(setCustomerDocument, {
            input: { emailAddress: 'guest@test.com', firstName: 'Gina', lastName: 'Guest' },
        });
        const { customers: guests } = await adminClient.query(getCustomerListDocument, {
            options: { filter: { emailAddress: { eq: 'guest@test.com' } } },
        });
        guestCustomerId = guests.items[0].id;

        const { createCustomerPool } = await adminClient.query(createCustomerPoolDocument, { code: 'other' });
        const channelIds: string[] = [];
        for (const { code, token, customerPoolId } of [
            { ...SAME_POOL_CHANNEL, customerPoolId: undefined },
            { ...OTHER_POOL_CHANNEL, customerPoolId: createCustomerPool.id },
        ]) {
            const { storeId: channelId } = await createStore(adminClient, {
                code,
                token,
                customerPoolId,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            channelIds.push(channelId);
            // Listing prices the Products, which needs the Store of the default Market
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await listProductsInStores(adminClient, ['T_1'], [channelId]);
            adminClient.setSalesChannelToken(null);
        }

        await adminClient.query(createAdministratorDocument, {
            input: {
                ...SUPPORT_ADMIN,
                roleAssignments: [{ roleId: impersonator.id, scope: { kind: OwnerKind.GLOBAL } }],
            },
        });
        // A Store has the id of the Channel it mirrors
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...STORE_ADMIN,
                roleAssignments: [
                    { roleId: impersonator.id, scope: { kind: OwnerKind.STORE, storeId: channelIds[0] } },
                    { roleId: reader.id, scope: { kind: OwnerKind.STORE, storeId: 'T_1' } },
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...DEFAULT_STORE_ADMIN,
                roleAssignments: [
                    { roleId: impersonator.id, scope: { kind: OwnerKind.STORE, storeId: 'T_1' } },
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                ...OTHER_ADMIN,
                roleAssignments: [{ roleId: reader.id, scope: { kind: OwnerKind.GLOBAL } }],
            },
        });
        const { createSeller } = await adminClient.query(createSellerDocument, {
            input: { name: 'Impersonation Seller' },
        });
        sellerId = createSeller.id;
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function createCode(
        customerId: string,
        channelToken: string | null = E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        admin: { emailAddress: string; password: string } = SUPPORT_ADMIN,
    ) {
        await adminClient.asUserWithCredentials(admin.emailAddress, admin.password);
        adminClient.setSalesChannelToken(channelToken);
        const { createCustomerImpersonationCode } = await adminClient.query(createCodeDocument, {
            customerId,
        });
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        return createCustomerImpersonationCode;
    }

    async function codeFor(
        customerId: string,
        channelToken?: string | null,
        admin?: { emailAddress: string; password: string },
    ): Promise<string> {
        const result = await createCode(customerId, channelToken, admin);
        if (!('code' in result)) {
            throw new Error(`No code: ${JSON.stringify(result)}`);
        }
        return result.code;
    }

    async function exchange(code: string, channelToken = E2E_DEFAULT_SALES_CHANNEL_TOKEN) {
        shopClient.setSalesChannelToken(channelToken);
        // A new browser tab of the storefront, without a session
        shopClient.setAuthToken('');
        const { startImpersonationSession } = await shopClient.query(startSessionDocument, { code });
        return startImpersonationSession;
    }

    /** Starts an impersonation session of the buyer in the default Channel and returns its token. */
    async function impersonateBuyer(): Promise<string> {
        const result = await exchange(await codeFor(buyer.id));
        expect(result).toEqual(expect.objectContaining({ identifier: buyer.emailAddress }));
        return shopClient.getAuthToken();
    }

    async function activeCustomerId(
        token: string,
        channelToken = E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    ): Promise<string | undefined> {
        shopClient.setSalesChannelToken(channelToken);
        shopClient.setAuthToken(token);
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        return activeCustomer?.id;
    }

    /** Starts an impersonation session of the buyer and returns its token. */
    async function impersonateBuyerIn(
        channelToken: string | null,
        admin?: { emailAddress: string; password: string },
    ): Promise<string> {
        // A code of a global context is exchanged in the default Store
        const result = await exchange(
            await codeFor(buyer.id, channelToken, admin),
            channelToken ?? E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        );
        expect(result).toEqual(expect.objectContaining({ identifier: buyer.emailAddress }));
        return shopClient.getAuthToken();
    }

    function expiresOf(token: string) {
        return server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(AuthenticatedSession)
            .findOneOrFail({ where: { token } })
            .then(session => session.expires.getTime());
    }

    describe('code', () => {
        it('returns a one-time code and the storefront URL', async () => {
            const result = await createCode(buyer.id);

            if (!('code' in result)) {
                throw new Error('expected a code');
            }
            expect(result.code).toMatch(/^[0-9a-f]{64}$/);
            expect(result.storefrontUrl).toBe(`https://shop.example.com/impersonate#code=${result.code}`);
            const validForMs = new Date(result.expiresAt).getTime() - Date.now();
            expect(validForMs).toBeGreaterThan(50_000);
            // MySQL rounds DATETIME to whole seconds, so the stored expiry can be up to 0.5s later
            expect(validForMs).toBeLessThanOrEqual(60_000 + 1000);
        });

        it('stores only the hash of the code', async () => {
            const code = await codeFor(buyer.id);
            const rows = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(CustomerImpersonationCode)
                .find();

            expect(rows.some(row => row.codeHash === code)).toBe(false);
            expect(rows.some(row => row.codeHash === sha256(code))).toBe(true);
        });

        it('returns no storefront URL when the strategy does not implement getStorefrontUrl()', async () => {
            const options = server.app.get(ConfigService).authOptions.customerImpersonation;
            const { impersonationStrategy } = options;
            options.impersonationStrategy = new DefaultCustomerImpersonationStrategy();
            try {
                const result = await createCode(buyer.id);
                expect(result).toEqual(expect.objectContaining({ storefrontUrl: null }));
            } finally {
                options.impersonationStrategy = impersonationStrategy;
            }
        });

        it('is refused without the ImpersonateCustomer permission', async () => {
            await adminClient.asUserWithCredentials(OTHER_ADMIN.emailAddress, OTHER_ADMIN.password);

            await expectForbidden(() => adminClient.query(createCodeDocument, { customerId: buyer.id }));
        });

        it('is refused without the ImpersonateCustomer permission in the Store of the request', async () => {
            // STORE_ADMIN holds it in the Store of the same-pool Channel, and only reads in this one
            await adminClient.asUserWithCredentials(STORE_ADMIN.emailAddress, STORE_ADMIN.password);
            adminClient.setStoreHeader('T_1');
            try {
                await expectForbidden(() => adminClient.query(createCodeDocument, { customerId: buyer.id }));
                await expectForbidden(() => adminClient.query(sessionsDocument));
            } finally {
                adminClient.setStoreHeader(undefined);
            }
        });

        it('is refused in a Seller context', async () => {
            await adminClient.asUserWithCredentials(SUPPORT_ADMIN.emailAddress, SUPPORT_ADMIN.password);
            adminClient.setSellerHeader(sellerId);
            try {
                await expectForbidden(() => adminClient.query(createCodeDocument, { customerId: buyer.id }));
                await expectForbidden(() => adminClient.query(sessionsDocument));
            } finally {
                adminClient.setSellerHeader(undefined);
            }
        });

        it('is refused for a guest customer', async () => {
            const result = await createCode(guestCustomerId);

            expect(result).toEqual(expect.objectContaining({ errorCode: 'CUSTOMER_HAS_NO_USER_ERROR' }));
        });
    });

    describe('exchange', () => {
        it('starts a session in which the Shop API acts as the buyer', async () => {
            events.length = 0;
            const token = await impersonateBuyer();

            expect(await activeCustomerId(token)).toBe(buyer.id);
            const { activeImpersonation } = await shopClient.query(activeImpersonationDocument);
            expect(activeImpersonation?.administratorName).toBe('Sam Support');
            const remainingMs = new Date(activeImpersonation!.expiresAt).getTime() - Date.now();
            expect(remainingMs).toBeGreaterThan(29 * 60_000);
            // MySQL rounds DATETIME to whole seconds, so the stored expiry can be up to 0.5s later
            expect(remainingMs).toBeLessThanOrEqual(30 * 60_000 + 1000);
            await pollUntil(() => events.some(event => event.type === 'started'));
            // Event payloads carry the ids as stored, not as encoded by the API
            expect(`T_${events[0].input.customerId}`).toBe(buyer.id);
        });

        it('returns no impersonation for a session of the buyer', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asUserWithCredentials(buyer.emailAddress, 'test');

            const { activeImpersonation } = await shopClient.query(activeImpersonationDocument);
            expect(activeImpersonation).toBeNull();
        });

        it('accepts a code only once', async () => {
            const code = await codeFor(buyer.id);
            await exchange(code);

            const second = await exchange(code);
            expect(second).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('refuses an expired code', async () => {
            const code = await codeFor(buyer.id);
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(CustomerImpersonationCode)
                .update({ codeHash: sha256(code) }, { expiresAt: new Date(Date.now() - 1000) });

            const result = await exchange(code);
            expect(result).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('refuses an unknown code', async () => {
            const result = await exchange('0'.repeat(64));

            expect(result).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('accepts a code of a global administrator in a global context in another Store of the pool', async () => {
            const result = await exchange(await codeFor(buyer.id, null), SAME_POOL_CHANNEL.token);

            expect(result).toEqual(expect.objectContaining({ identifier: buyer.emailAddress }));
            // The first request in the Store links the buyer to it, as for the buyer's own session
            const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
            expect(activeCustomer?.id).toBe(buyer.id);
        });

        it('refuses a code of another Store', async () => {
            // The previous exchange linked the buyer to the Store of that Channel
            const code = await codeFor(buyer.id, SAME_POOL_CHANNEL.token);

            const result = await exchange(code, E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            expect(result).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('binds the session of a Store administrator to their Store', async () => {
            // The exchanges above linked the buyer to the Store of the same-pool Channel
            const token = await impersonateBuyerIn(SAME_POOL_CHANNEL.token, STORE_ADMIN);
            expect(await activeCustomerId(token, SAME_POOL_CHANNEL.token)).toBe(buyer.id);

            // The default Channel is another Store of the same pool
            expect(await activeCustomerId(token, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBeUndefined();
            const { activeImpersonation } = await shopClient.query(activeImpersonationDocument);
            expect(activeImpersonation).toBeNull();
        });

        it('binds the session of a global administrator in a Store context to that Store', async () => {
            const token = await impersonateBuyerIn(SAME_POOL_CHANNEL.token);

            expect(await activeCustomerId(token, SAME_POOL_CHANNEL.token)).toBe(buyer.id);
            expect(await activeCustomerId(token, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBeUndefined();
        });

        it('accepts the session of a global administrator in a global context in every Store of the pool', async () => {
            const token = await impersonateBuyerIn(null);

            expect(await activeCustomerId(token, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBe(buyer.id);
            expect(await activeCustomerId(token, SAME_POOL_CHANNEL.token)).toBe(buyer.id);
        });

        it('refuses the code of a default Store administrator in another Store', async () => {
            const code = await codeFor(buyer.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN, DEFAULT_STORE_ADMIN);

            const result = await exchange(code, SAME_POOL_CHANNEL.token);
            expect(result).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('refuses a customer of another pool', async () => {
            const result = await exchange(await codeFor(buyer.id), OTHER_POOL_CHANNEL.token);

            expect(result).toEqual(
                expect.objectContaining({ errorCode: 'INVALID_IMPERSONATION_CODE_ERROR' }),
            );
        });

        it('is refused on the Admin API', async () => {
            const token = await impersonateBuyer();
            adminClient.setAuthToken(token);

            await expectForbidden(() => adminClient.query(MeDocument));
        });
    });

    describe('in the session', () => {
        it('refuses a password change', async () => {
            await impersonateBuyer();

            await expectForbidden(() =>
                shopClient.query(updatePasswordDocument, { old: 'test', new: 'new-password' }),
            );
        });

        it('refuses an email address change', async () => {
            await impersonateBuyer();

            await expectForbidden(() =>
                shopClient.query(requestUpdateEmailAddressDocument, {
                    password: 'test',
                    newEmailAddress: 'taken-over@test.com',
                }),
            );
            await expectForbidden(() => shopClient.query(updateEmailAddressDocument, { token: 'any-token' }));
        });

        it('places an order which belongs to the buyer and has the history entry', async () => {
            await impersonateBuyer();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);

            expect(order.state).toBe('PaymentSettled');
            expect(order.customer?.id).toBe(buyer.id);

            await adminClient.asSuperAdmin();
            const { order: adminOrder } = await adminClient.query(getOrderHistoryDocument, { id: order.id });
            const entry = adminOrder!.history.items.find(
                item => item.type === HistoryEntryType.ORDER_PLACED_ON_BEHALF,
            );
            expect(entry?.data).toEqual(
                expect.objectContaining({
                    administratorName: 'Sam Support',
                    customerName: `${buyer.firstName} ${buyer.lastName}`,
                }),
            );

            // The entry is not public, so the buyer does not see the administrator's name
            const { orderByCode } = await shopClient.query(shopOrderHistoryDocument, { code: order.code });
            expect(orderByCode?.history.items.map(item => item.type)).not.toContain(
                HistoryEntryType.ORDER_PLACED_ON_BEHALF,
            );
        });
    });

    describe('ending the session', () => {
        it('lists the active sessions', async () => {
            const token = await impersonateBuyer();
            const session = await sessionOf(token);

            await adminClient.asUserWithCredentials(SUPPORT_ADMIN.emailAddress, SUPPORT_ADMIN.password);
            const { customerImpersonationSessions } = await adminClient.query(sessionsDocument);

            const listed = customerImpersonationSessions.items.find(item => item.id === `T_${session.id}`);
            expect(listed?.customer.id).toBe(buyer.id);
            expect(listed?.administrator.emailAddress).toBe(SUPPORT_ADMIN.emailAddress);
        });

        it('lists only the sessions of the Store to a Store administrator', async () => {
            const storeSession = await sessionOf(
                await impersonateBuyerIn(SAME_POOL_CHANNEL.token, STORE_ADMIN),
            );
            const globalSession = await sessionOf(await impersonateBuyer());

            await adminClient.asUserWithCredentials(STORE_ADMIN.emailAddress, STORE_ADMIN.password);
            adminClient.setSalesChannelToken(SAME_POOL_CHANNEL.token);
            const { customerImpersonationSessions } = await adminClient.query(sessionsDocument);
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

            const ids = customerImpersonationSessions.items.map(item => item.id);
            expect(ids).toContain(`T_${storeSession.id}`);
            expect(ids).not.toContain(`T_${globalSession.id}`);
        });

        it('ends a session from the Admin API', async () => {
            const token = await impersonateBuyer();
            const session = await sessionOf(token);
            events.length = 0;

            await adminClient.asUserWithCredentials(SUPPORT_ADMIN.emailAddress, SUPPORT_ADMIN.password);
            const { endCustomerImpersonationSession } = await adminClient.query(endSessionDocument, {
                id: `T_${session.id}`,
            });

            expect(endCustomerImpersonationSession.success).toBe(true);
            expect(await activeCustomerId(token)).toBeUndefined();
            const { customerImpersonationSessions } = await adminClient.query(sessionsDocument);
            expect(customerImpersonationSessions.items.map(item => item.id)).not.toContain(`T_${session.id}`);
            await pollUntil(() => events.some(event => event.type === 'ended'));
            expect(events.find(event => event.type === 'ended')?.reason).toBe('ended-by-administrator');
        });

        it('is refused to end a session without the ImpersonateCustomer permission', async () => {
            const session = await sessionOf(await impersonateBuyer());
            await adminClient.asUserWithCredentials(OTHER_ADMIN.emailAddress, OTHER_ADMIN.password);

            await expectForbidden(() => adminClient.query(endSessionDocument, { id: `T_${session.id}` }));
        });

        it('ends only the impersonation session on logout', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asUserWithCredentials(buyer.emailAddress, 'test');
            const buyerToken = shopClient.getAuthToken();
            const impersonationToken = await impersonateBuyer();
            events.length = 0;

            shopClient.setAuthToken(impersonationToken);
            const { logout } = await shopClient.query(shopLogoutDocument);

            expect(logout.success).toBe(true);
            expect(await activeCustomerId(impersonationToken)).toBeUndefined();
            expect(await activeCustomerId(buyerToken)).toBe(buyer.id);
            await pollUntil(() => events.some(event => event.type === 'ended'));
            expect(events.find(event => event.type === 'ended')?.reason).toBe('logout');
        });

        it('ends the session at the time limit without sliding', async () => {
            const options = server.app.get(ConfigService).authOptions.customerImpersonation;
            options.sessionDuration = 6000;
            try {
                const token = await impersonateBuyer();
                const expires = await expiresOf(token);
                expect(await activeCustomerId(token)).toBe(buyer.id);

                // Past half of the duration, a normal session would slide. Read it from the database.
                await new Promise(resolve => setTimeout(resolve, 3500));
                const { user } = await sessionOf(token);
                await server.app.get(SessionService).clearSessionCacheForUser(user.id);
                expect(await activeCustomerId(token)).toBe(buyer.id);
                expect(await expiresOf(token)).toBe(expires);

                // The cached session ends at the time limit too
                await new Promise(resolve => setTimeout(resolve, expires - Date.now() + 200));
                expect(await activeCustomerId(token)).toBeUndefined();
            } finally {
                options.sessionDuration = '30m';
            }
        });
    });

    async function sessionOf(token: string) {
        return server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(AuthenticatedSession)
            .findOneOrFail({ where: { token }, relations: { user: true } });
    }
});

async function expectForbidden(operation: () => Promise<unknown>) {
    await expect(operation()).rejects.toThrow(FORBIDDEN_MESSAGE);
}

function sha256(value: string) {
    return crypto.createHash('sha256').update(value).digest('hex');
}
