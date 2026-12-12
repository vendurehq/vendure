import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import {
    AccountRegistrationEvent,
    Customer,
    CustomerStore,
    CustomerStoreLinkService,
    CustomerStoreLinkStrategy,
    EventBus,
    mergeConfig,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql, ResultOf } from './graphql/graphql-admin';
import { getCustomerListDocument, MeDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    getProductsTake3Document,
    registerAccountDocument,
    setCustomerDocument,
    verifyEmailDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const NO_AUTOJOIN_STORE_CODE = 'no-autojoin-store';
const NO_AUTOJOIN_STORE_TOKEN = 'no_autojoin_store_token';
const OPEN_STORE_CODE = 'open-store';
const OPEN_STORE_TOKEN = 'open_store_token';
const FORBIDDEN_MESSAGE = 'You are not currently authorized to perform this action';

/**
 * Declines the link to the no-autojoin Store, which denies customers access to it. Every other
 * Store behaves as the default (links on sign-in).
 */
class TestCustomerStoreLinkStrategy implements CustomerStoreLinkStrategy {
    canLinkCustomerToStore(ctx: RequestContext): boolean {
        return ctx.store?.code !== NO_AUTOJOIN_STORE_CODE;
    }
}

type CustomerListItem = ResultOf<typeof getCustomerListDocument>['customers']['items'][number];

describe('CustomerStoreLinkStrategy', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            authOptions: {
                customerStoreLinkStrategy: new TestCustomerStoreLinkStrategy(),
            },
        }),
    );
    let customer: CustomerListItem;
    const storeIds = new Map<string, string>();

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 1 } });
        customer = customers.items[0];

        for (const [code, token] of [
            [NO_AUTOJOIN_STORE_CODE, NO_AUTOJOIN_STORE_TOKEN],
            [OPEN_STORE_CODE, OPEN_STORE_TOKEN],
        ]) {
            const { storeId } = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            storeIds.set(token, storeId);
            if (code === NO_AUTOJOIN_STORE_CODE) {
                await adminClient.query(setProductsStoreListingDocument, {
                    input: {
                        productIds: ['T_1'],
                        storeIds: [storeId],
                        status: StoreListingStatus.LISTED,
                    },
                });
            }
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /** The database id of the Store whose default SalesChannel has the given token. */
    function dbStoreId(token: string) {
        const storeId = storeIds.get(token);
        if (!storeId) {
            throw new Error(`No Store was created with the token ${token}`);
        }
        return storeId.replace('T_', '');
    }

    /** The email addresses of the Customers linked to the Store with the given SalesChannel token. */
    async function storeMembers(token: string) {
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const linked = await server.app
            .get(CustomerStoreLinkService)
            .isLinked(ctx, customer.id.replace('T_', ''), dbStoreId(token));
        return linked ? [customer.emailAddress] : [];
    }

    it('denies a customer-scoped operation on a no-autojoin Store without persisting membership', async () => {
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        // `login.scopes` lists real memberships only, so for a single-Store customer the test
        // client switches to that Store. Re-pin the Store under test.
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);

        // Customer permissions derive from membership, so a declined assignment means no
        // `Authenticated` on this Store. The first request rebuilds the context from the
        // re-serialized session and is denied; so is the next one served from the cached session.
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();

        // Public operations remain available to the same authenticated session.
        const { products } = await shopClient.query(getProductsTake3Document);
        expect(Array.isArray(products.items)).toBe(true);

        // And the Customer is not recorded as a member of the Store.
        expect(await storeMembers(NO_AUTOJOIN_STORE_TOKEN)).not.toContain(customer.emailAddress);
    });

    // The ForbiddenError covers operations gated on Permission.Authenticated only. Operations
    // gated on Permission.Owner need a session and nothing else, so they still run on the
    // declined Store, but the Customer record is resolved per Store and the session is
    // treated as a guest there. This records the contract described on
    // CustomerStoreLinkStrategy.
    it('an Owner-gated operation treats the customer as a guest on a no-autojoin Store', async () => {
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);

        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        expect(activeCustomer).toBeNull();
        expect(await storeMembers(NO_AUTOJOIN_STORE_TOKEN)).not.toContain(customer.emailAddress);
    });

    // An order built on a declined Store belongs to a guest: the Customer is not attached
    // to it and does not become a member of the Store.
    it('an order built on a no-autojoin Store has no Customer attached', async () => {
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);

        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        if (!('customer' in addItemToOrder)) {
            throw new Error(`addItemToOrder failed: ${JSON.stringify(addItemToOrder)}`);
        }
        expect(addItemToOrder.customer).toBeNull();
        expect(await storeMembers(NO_AUTOJOIN_STORE_TOKEN)).not.toContain(customer.emailAddress);
    });

    // The session is still signed in on a declined Store, so it is not a guest session and
    // cannot check out as one. This records the contract described on
    // CustomerStoreLinkStrategy.
    it('a signed-in customer cannot check out on a no-autojoin Store', async () => {
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);

        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { emailAddress: customer.emailAddress, firstName: 'Some', lastName: 'One' },
        });
        expect(setCustomerForOrder).toEqual(
            expect.objectContaining({ errorCode: 'ALREADY_LOGGED_IN_ERROR' }),
        );
        expect(await storeMembers(NO_AUTOJOIN_STORE_TOKEN)).not.toContain(customer.emailAddress);
    });

    it('auto-joins the customer on an open Store', async () => {
        shopClient.setSalesChannelToken(OPEN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        await shopClient.query(MeDocument);

        expect(await storeMembers(OPEN_STORE_TOKEN)).toContain(customer.emailAddress);
    });

    it('re-evaluates per Store when the active Store changes mid-session', async () => {
        shopClient.setSalesChannelToken(OPEN_STORE_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setSalesChannelToken(OPEN_STORE_TOKEN);
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe(customer.emailAddress);

        // Membership on the open Store does not carry over: the no-autojoin Store is
        // re-evaluated and denied within the same session.
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();

        expect(await storeMembers(OPEN_STORE_TOKEN)).toContain(customer.emailAddress);
        expect(await storeMembers(NO_AUTOJOIN_STORE_TOKEN)).not.toContain(customer.emailAddress);
    });

    it('allows an anonymous public query on a no-autojoin Store', async () => {
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asAnonymousUser();
        const { products } = await shopClient.query(getProductsTake3Document);
        expect(Array.isArray(products.items)).toBe(true);
    });

    it('does not link a Customer which registers on a no-autojoin Store', async () => {
        const events: AccountRegistrationEvent[] = [];
        const subscription = server.app
            .get(EventBus)
            .ofType(AccountRegistrationEvent)
            .subscribe(event => events.push(event));
        shopClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        await shopClient.asAnonymousUser();
        await shopClient.query(registerAccountDocument, { input: { emailAddress: 'invitee@test.com' } });
        await vi.waitFor(() => expect(events).toHaveLength(1));
        subscription.unsubscribe();
        await shopClient.query(verifyEmailDocument, {
            token: events[0].user.getNativeAuthenticationMethod().verificationToken!,
            password: 'test-password',
        });

        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        const invitee = await rawConnection
            .getRepository(Customer)
            .findOneOrFail({ where: { emailAddress: 'invitee@test.com' }, relations: { user: true } });
        expect(invitee.user?.verified).toBe(true);
        expect(
            await rawConnection.getRepository(CustomerStore).exists({
                where: {
                    customerId: invitee.id,
                    storeId: dbStoreId(NO_AUTOJOIN_STORE_TOKEN),
                },
            }),
        ).toBe(false);
    });

    it('skips an authenticated user that has no Customer record', async () => {
        // The SuperAdmin user has no Customer, so the auto-join path must skip it on a non-default
        // Store rather than failing.
        adminClient.setSalesChannelToken(NO_AUTOJOIN_STORE_TOKEN);
        const { customers } = await adminClient.query(getCustomerListDocument);
        expect(Array.isArray(customers.items)).toBe(true);
    });
});

describe('default Store is never gated', () => {
    class NeverLinkStrategy implements CustomerStoreLinkStrategy {
        canLinkCustomerToStore(): boolean {
            return false;
        }
    }

    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            authOptions: { customerStoreLinkStrategy: new NeverLinkStrategy() },
        }),
    );
    let email: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 1 } });
        email = customers.items[0].emailAddress;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('still authenticates on the default Store under a never-link strategy', async () => {
        shopClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(email, 'test');
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe(email);
    });
});

const setProductsStoreListingDocument = graphql(`
    mutation CustomerStoreLinkSetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);
