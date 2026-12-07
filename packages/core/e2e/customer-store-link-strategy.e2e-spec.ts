import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    AccountRegistrationEvent,
    ChannelService,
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
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { ResultOf } from './graphql/graphql-admin';
import {
    assignProductToChannelDocument,
    createChannelDocument,
    getCustomerListDocument,
    MeDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveCustomerDocument,
    getProductsTake3Document,
    registerAccountDocument,
    setCustomerDocument,
    verifyEmailDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

const NO_AUTOJOIN_CHANNEL_CODE = 'no-autojoin-channel';
const NO_AUTOJOIN_CHANNEL_TOKEN = 'no_autojoin_channel_token';
const OPEN_CHANNEL_CODE = 'open-channel';
const OPEN_CHANNEL_TOKEN = 'open_channel_token';
const FORBIDDEN_MESSAGE = 'You are not currently authorized to perform this action';

/**
 * Declines the link to the no-autojoin channel's Store, which denies customers access to it. Every
 * other Store behaves as the default (links on sign-in).
 */
class TestCustomerStoreLinkStrategy implements CustomerStoreLinkStrategy {
    canLinkCustomerToStore(ctx: RequestContext): boolean {
        return ctx.channel.code !== NO_AUTOJOIN_CHANNEL_CODE;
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
            [NO_AUTOJOIN_CHANNEL_CODE, NO_AUTOJOIN_CHANNEL_TOKEN],
            [OPEN_CHANNEL_CODE, OPEN_CHANNEL_TOKEN],
        ]) {
            const { createChannel } = await adminClient.query(createChannelDocument, {
                input: {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            });
            if (code === NO_AUTOJOIN_CHANNEL_CODE && 'id' in createChannel) {
                await adminClient.query(assignProductToChannelDocument, {
                    input: { channelId: createChannel.id, productIds: ['T_1'] },
                });
            }
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /** The email addresses of the Customers linked to the Store of the Channel with the given token. */
    async function channelMembers(token: string) {
        const channel = await server.app.get(ChannelService).getChannelFromToken(token);
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const linked = await server.app
            .get(CustomerStoreLinkService)
            .isLinked(ctx, customer.id.replace('T_', ''), channel.id);
        return linked ? [customer.emailAddress] : [];
    }

    it('denies a customer-scoped operation on a no-autojoin channel without persisting membership', async () => {
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        // `login.channels` lists real memberships only, so for a single-channel customer the test
        // client switches to that channel's token. Re-pin the channel under test.
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);

        // Customer permissions derive from membership, so a declined assignment means no
        // `Authenticated` on this channel. The first request rebuilds the context from the
        // re-serialized session and is denied; so is the next one served from the cached session.
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();

        // Public operations remain available to the same authenticated session.
        const { products } = await shopClient.query(getProductsTake3Document);
        expect(Array.isArray(products.items)).toBe(true);

        // And the Customer is not recorded as a member of the channel.
        expect(await channelMembers(NO_AUTOJOIN_CHANNEL_TOKEN)).not.toContain(customer.emailAddress);
    });

    // The ForbiddenError covers operations gated on Permission.Authenticated only. Operations
    // gated on Permission.Owner need a session and nothing else, so they still run on the
    // declined channel, but the Customer record is resolved per channel and the session is
    // treated as a guest there. This records the contract described on
    // CustomerStoreLinkStrategy.
    it('an Owner-gated operation treats the customer as a guest on a no-autojoin channel', async () => {
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);

        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();
        const { activeCustomer } = await shopClient.query(getActiveCustomerDocument);
        expect(activeCustomer).toBeNull();
        expect(await channelMembers(NO_AUTOJOIN_CHANNEL_TOKEN)).not.toContain(customer.emailAddress);
    });

    // An order built on a declined channel belongs to a guest: the Customer is not attached
    // to it and does not become a member of the channel.
    it('an order built on a no-autojoin channel has no Customer attached', async () => {
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);

        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        if (!('customer' in addItemToOrder)) {
            throw new Error(`addItemToOrder failed: ${JSON.stringify(addItemToOrder)}`);
        }
        expect(addItemToOrder.customer).toBeNull();
        expect(await channelMembers(NO_AUTOJOIN_CHANNEL_TOKEN)).not.toContain(customer.emailAddress);
    });

    // The session is still signed in on a declined channel, so it is not a guest session and
    // cannot check out as one. This records the contract described on
    // CustomerStoreLinkStrategy.
    it('a signed-in customer cannot check out on a no-autojoin channel', async () => {
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);

        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { emailAddress: customer.emailAddress, firstName: 'Some', lastName: 'One' },
        });
        expect(setCustomerForOrder).toEqual(
            expect.objectContaining({ errorCode: 'ALREADY_LOGGED_IN_ERROR' }),
        );
        expect(await channelMembers(NO_AUTOJOIN_CHANNEL_TOKEN)).not.toContain(customer.emailAddress);
    });

    it('auto-joins the customer on an open channel', async () => {
        shopClient.setChannelToken(OPEN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        await shopClient.query(MeDocument);

        expect(await channelMembers(OPEN_CHANNEL_TOKEN)).toContain(customer.emailAddress);
    });

    it('re-evaluates per channel when the active channel changes mid-session', async () => {
        shopClient.setChannelToken(OPEN_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
        shopClient.setChannelToken(OPEN_CHANNEL_TOKEN);
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe(customer.emailAddress);

        // Membership on the open channel does not carry over: the no-autojoin channel is
        // re-evaluated and denied within the same session.
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await assertThrowsWithMessage(() => shopClient.query(MeDocument), FORBIDDEN_MESSAGE)();

        expect(await channelMembers(OPEN_CHANNEL_TOKEN)).toContain(customer.emailAddress);
        expect(await channelMembers(NO_AUTOJOIN_CHANNEL_TOKEN)).not.toContain(customer.emailAddress);
    });

    it('allows an anonymous public query on a no-autojoin channel', async () => {
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();
        const { products } = await shopClient.query(getProductsTake3Document);
        expect(Array.isArray(products.items)).toBe(true);
    });

    it('does not link a Customer which registers on a no-autojoin channel', async () => {
        const events: AccountRegistrationEvent[] = [];
        const subscription = server.app
            .get(EventBus)
            .ofType(AccountRegistrationEvent)
            .subscribe(event => events.push(event));
        shopClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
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
        const channel = await server.app.get(ChannelService).getChannelFromToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        expect(
            await rawConnection
                .getRepository(CustomerStore)
                .exists({ where: { customerId: invitee.id, storeId: channel.id } }),
        ).toBe(false);
    });

    it('skips an authenticated user that has no Customer record', async () => {
        // The SuperAdmin user has no Customer, so the auto-join path must skip it on a non-default
        // channel rather than failing.
        adminClient.setChannelToken(NO_AUTOJOIN_CHANNEL_TOKEN);
        const { customers } = await adminClient.query(getCustomerListDocument);
        expect(Array.isArray(customers.items)).toBe(true);
    });
});

describe('default channel is never gated', () => {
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

    it('still authenticates on the default channel under a never-link strategy', async () => {
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(email, 'test');
        const { me } = await shopClient.query(MeDocument);
        expect(me?.identifier).toBe(email);
    });
});
