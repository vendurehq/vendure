import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ActiveOrderService,
    CachedSession,
    ConfigService,
    Customer,
    CustomerService,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    ID,
    Injector,
    isGraphQlErrorResult,
    mergeConfig,
    Order,
    OrderByCodeAccessStrategy,
    OrderService,
    PaymentMethodHandler,
    Permission,
    PluginCommonModule,
    Product,
    RequestContext,
    RequestContextService,
    Session,
    SessionService,
    ShippingCalculator,
    ShippingEligibilityChecker,
    StoreService,
    TransactionalConnection,
    TtlOrderRecalculationStrategy,
    User,
    VendurePlugin,
} from '@vendure/core';
import { findOrCreateActiveOrder, McpTool, McpToolHandler, McpToolMetadata } from '@vendure/mcp-sdk';
import {
    createStore,
    CreateStoreHelperInput,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { awaitRunningJobs } from '../../core/e2e/utils/await-running-jobs';
import { McpOauthGrant } from '../src/entities/mcp-oauth-grant.entity';
import { McpToolCallLog } from '../src/entities/mcp-tool-call-log.entity';
import { McpOauthService } from '../src/oauth/oauth.service';
import { deriveHashKey, hashLookupToken } from '../src/oauth/token-hash';
import { McpPlugin } from '../src/plugin';
import { McpToolExecutionService } from '../src/registry/mcp-tool-execution.service';
import { shopToolProviders } from '../src/tools/built-in/shop';

import { callTool, postMcp, postMcpConfirmed, rpc } from './utils/mcp-http-client';
import { runAuthorizationCodeFlow, runShopAuthorizationCodeFlow } from './utils/oauth-test-client';
import { getIdStrategy, testServerInit } from './utils/test-server';

const TOKEN_SECRET = 'shop-tools-secret-000000000000000000000';
// The plugin's default issuer: localhost on the port that the test server listens on.
const getIssuer = () => String(McpPlugin.options.oauth?.issuer);
const AUTH_TOKEN_HEADER = 'vendure-auth-token';
const SALES_CHANNEL_TOKEN_HEADER = 'vendure-sales-channel-token';
// The carts of these tests are in the default Store, one of several, so an anonymous request names it
const DEFAULT_SALES_CHANNEL = { headers: { [SALES_CHANNEL_TOKEN_HEADER]: E2E_DEFAULT_SALES_CHANNEL_TOKEN } };

/**
 * The fixture prices the shirt's Small, Medium and Large sizes at 500.00, 600.00 and 700.00 net,
 * and the channel's tax zone adds 20%, so these are the shirt's `priceRange` values with all
 * three sizes counted, and with the Large size left out.
 */
const SHIRT_SMALL_TO_LARGE = { min: 60000, minDecimal: '600.00', max: 84000, maxDecimal: '840.00' };
const SHIRT_SMALL_TO_MEDIUM = { min: 60000, minDecimal: '600.00', max: 72000, maxDecimal: '720.00' };

const shopToolNames = shopToolProviders
    .map(provider => (Reflect.getMetadata(McpTool.KEY, provider) as McpToolMetadata).name)
    .sort();

/**
 * A payment method for the checkout test. The shared test data ships no payment method, and
 * `place_order` cannot be exercised without one. It settles immediately, so a placed order lands in
 * `PaymentSettled`.
 */
const testPaymentHandler = new PaymentMethodHandler({
    code: 'e2e-payment-handler',
    description: [{ languageCode: LanguageCode.en, value: 'E2E payment handler' }],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => ({
        amount,
        state: 'Settled' as const,
        transactionId: 'e2e-checkout-1',
        metadata,
    }),
    settlePayment: () => ({ success: true }),
});
const PAYMENT_METHOD_CODE = 'e2e-payment';

/**
 * A payment method that takes a payment which does not finish the checkout: it pays one minor unit
 * and leaves the rest of the total outstanding, so Vendure keeps the order in `ArrangingPayment` and
 * never marks it as placed. Core still answers with the order rather than an error, which is the
 * case `place_order` has to report as `awaiting_payment`. The metadata is split the way a redirect
 * provider splits it, with the shopper's next step under `public` and provider-only data outside it.
 */
const pendingPaymentHandler = new PaymentMethodHandler({
    code: 'e2e-pending-payment-handler',
    description: [{ languageCode: LanguageCode.en, value: 'E2E pending payment handler' }],
    args: {},
    createPayment: () => ({
        amount: 1,
        state: 'Settled' as const,
        transactionId: 'e2e-pending-1',
        metadata: {
            public: { redirectUrl: 'https://pay.example.com/e2e-pending-1' },
            secret: 'provider-only',
        },
    }),
    settlePayment: () => ({ success: true }),
});
const PENDING_PAYMENT_METHOD_CODE = 'e2e-pending-payment';
const PENDING_PAYMENT_CUSTOMER_EMAIL = 'mcp-pending-payment@e2e.example.com';
const PENDING_PAYMENT_CUSTOMER_PASSWORD = 'test';
const NO_SHIPPING_CUSTOMER_EMAIL = 'mcp-no-shipping@e2e.example.com';
const NO_SHIPPING_CUSTOMER_PASSWORD = 'test';
const COUPON_RACE_CUSTOMER_EMAIL = 'mcp-coupon-race@e2e.example.com';
const COUPON_RACE_CUSTOMER_PASSWORD = 'test';
// The buyer of the guest checkout below. No customer with this address exists until that test
// names it, which is what makes the order a guest order.
const GUEST_CHECKOUT_EMAIL = 'mcp-guest-checkout@e2e.example.com';

// Adds to the cart the way a plugin's own service does: through core's ActiveOrderService, with the
// context the tool was given and no cart handling of its own.
@Injectable()
@McpTool({
    name: 'plugin_add_to_cart',
    description: 'Adds one of a variant to the active cart through core services.',
    toolset: 'shop',
    behavior: 'mutating',
    usesActiveOrder: true,
    permissions: [Permission.Public],
    inputSchema: {
        type: 'object',
        properties: { variantId: { type: 'string' } },
        required: ['variantId'],
        additionalProperties: false,
    },
})
class PluginAddToCartTool implements McpToolHandler<{ variantId: string }> {
    constructor(
        private readonly activeOrderService: ActiveOrderService,
        private readonly orderService: OrderService,
    ) {}

    async execute(ctx: RequestContext, input: { variantId: string }) {
        const order = await this.activeOrderService.getActiveOrder(ctx, undefined, true);
        const result = await this.orderService.addItemToOrder(ctx, order.id, input.variantId, 1);
        return isGraphQlErrorResult(result) ? result : { currencyCode: result.currencyCode };
    }
}

// Adds to the cart the way a plugin's own service does with the SDK helper: it finds or creates the
// cart under the session lock, and writes to it in the context the helper returns.
@Injectable()
class PluginCartService {
    constructor(
        private readonly moduleRef: ModuleRef,
        private readonly orderService: OrderService,
    ) {}

    async addOne(ctx: RequestContext, variantId: string) {
        const cart = await findOrCreateActiveOrder(ctx, new Injector(this.moduleRef));
        return this.orderService.addItemToOrder(cart.ctx, cart.order.id, variantId, 1);
    }
}

@Injectable()
@McpTool({
    name: 'plugin_helper_add_to_cart',
    description: 'Adds one of a variant to the active cart through findOrCreateActiveOrder.',
    toolset: 'shop',
    behavior: 'mutating',
    usesActiveOrder: true,
    permissions: [Permission.Public],
    inputSchema: {
        type: 'object',
        properties: { variantId: { type: 'string' } },
        required: ['variantId'],
        additionalProperties: false,
    },
})
class PluginHelperAddToCartTool implements McpToolHandler<{ variantId: string }> {
    constructor(private readonly cartService: PluginCartService) {}

    async execute(ctx: RequestContext, input: { variantId: string }) {
        const result = await this.cartService.addOne(ctx, input.variantId);
        return isGraphQlErrorResult(result)
            ? result
            : { currencyCode: result.currencyCode, orderCode: result.code };
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    providers: [PluginAddToCartTool, PluginCartService, PluginHelperAddToCartTool],
})
class PluginCartToolPlugin {}

class TestOrderByCodeAccessStrategy implements OrderByCodeAccessStrategy {
    allow = true;

    canAccessOrder(_ctx: RequestContext, _order: Order): boolean {
        return this.allow;
    }
}

// Eligible only for a US shipping address. The set_checkout_details tests use it to show what
// core does when a new address makes the chosen shipping method ineligible.
const US_ONLY_SHIPPING_METHOD_CODE = 'mcp-e2e-us-only';
/** The address the two Address custom field tests send, so only the custom fields differ. */
const CUSTOM_FIELD_ADDRESS = {
    streetLine1: '1 Custom Field Way',
    city: 'Portland',
    postalCode: '97201',
    countryCode: 'US',
};

const UK_ADDRESS = {
    streetLine1: '10 Downing Street',
    city: 'London',
    postalCode: 'SW1A 2AA',
    countryCode: 'GB',
};
const CARRIER_SHIPPING_METHOD_CODE = 'mcp-e2e-carrier';
const REMOTE_CITY = 'Remote Town';
/**
 * Returns two options, as a carrier API does. Both cost more than the other methods, so the
 * tests which take the cheapest eligible method never take this one, except at REMOTE_CITY.
 */
const carrierRatesCalculator = new ShippingCalculator({
    code: 'mcp-e2e-carrier-rates',
    description: [{ languageCode: LanguageCode.en, value: 'Carrier rates' }],
    args: {},
    calculate: (ctx, order) =>
        // A remote address only gets Ground, and at a price below every other method, so that the
        // set_checkout_details test sees the line keep its method but fall back to another option
        order.shippingAddress?.city === REMOTE_CITY
            ? [{ code: 'ground', name: 'Ground', price: 100, priceIncludesTax: false, taxRate: 0 }]
            : [
                  { code: 'ground', name: 'Ground', price: 5000, priceIncludesTax: false, taxRate: 0 },
                  { code: 'next-day', name: 'Next day', price: 9000, priceIncludesTax: false, taxRate: 0 },
              ],
});

const usOnlyShippingChecker = new ShippingEligibilityChecker({
    code: US_ONLY_SHIPPING_METHOD_CODE,
    description: [{ languageCode: LanguageCode.en, value: 'US addresses only' }],
    args: {},
    check: (ctx, order) => order.shippingAddress?.countryCode === 'US',
});

describe('MCP built-in shop tools', () => {
    const orderByCodeAccessStrategy = new TestOrderByCodeAccessStrategy();
    const config = mergeConfig(testConfig(), {
        // Three Address custom fields: one a shopper may write, one internal, one admin-only. The
        // Product ones are read back by the tools, each by the rules of its config.
        customFields: {
            Address: [
                { name: 'deliveryNote', type: 'string' },
                { name: 'internalRef', type: 'string', internal: true },
                { name: 'riskScore', type: 'int', public: false },
            ],
            Product: [
                { name: 'material', type: 'string' },
                { name: 'staffNote', type: 'string', public: false },
                { name: 'margin', type: 'int', requiresPermission: Permission.ReadSettings },
                { name: 'badge', type: 'string', public: true, requiresPermission: Permission.ReadSettings },
            ],
        },
        orderOptions: { orderByCodeAccessStrategy },
        shippingOptions: {
            shippingEligibilityCheckers: [defaultShippingEligibilityChecker, usOnlyShippingChecker],
            shippingCalculators: [defaultShippingCalculator, carrierRatesCalculator],
        },
        paymentOptions: { paymentMethodHandlers: [testPaymentHandler, pendingPaymentHandler] },
        plugins: [
            McpPlugin.init({
                oauth: {
                    tokenSecret: TOKEN_SECRET,
                    storefrontConsentUrl: 'https://storefront.example.com/mcp/authorize',
                },
                // This suite makes more than 60 anonymous calls in well under a minute. Both
                // default limits an anonymous caller charges (per session and per IP, 60 a minute
                // each) would start refusing part way through, and so would place_order's own
                // limit of 5 a minute once several checkout tests run together.
                // mcp-transport.e2e-spec.ts is where those limits are tested; an rpm of 0 turns a
                // bucket off.
                rateLimits: {
                    perSession: { rpm: 0 },
                    anonymousIp: false,
                    perTool: { place_order: { rpm: 0 } },
                },
            }),
            PluginCartToolPlugin,
        ],
    });
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const baseUrl = () => `http://localhost:${config.apiOptions.port}`;
    const hashKey = deriveHashKey(TOKEN_SECRET);
    const lookupHash = (value: string) => hashLookupToken(value, hashKey);

    let adminCtx: RequestContext;
    let connection: TransactionalConnection;
    let customerAuthToken: string;
    let customerEmail: string;
    let productId: ID;
    let productAdminId: string;
    let productSlug: string;
    let variantId: ID;
    let variantName: string;
    let variantSku: string;
    let variantAdminId: string;
    let defaultChannelAdminId: string;
    let defaultCurrencyCode: CurrencyCode;
    let secondVariantId: ID;
    let secondVariantAdminId: string;
    let shirtId: ID;
    let shirtVariantCount: number;
    let shirtVariants: Array<{ id: string; sku: string }>;
    let shirtCollectionId: ID;
    let shirtCollectionSlug: string;
    let publicCollectionId: ID;
    let publicCollectionSlug: string;
    let privateCollectionId: ID;
    let privateCollectionSlug: string;
    let secondChannelId: string;
    let secondChannelDbId: ID;
    let secondChannelToken: string;
    // Language, currency and zones every channel this suite creates shares with the default one.
    let storeInputDefaults: Omit<CreateStoreHelperInput, 'code'>;

    beforeAll(async () => {
        await server.init(testServerInit);
        await adminClient.asSuperAdmin();

        connection = server.app.get(TransactionalConnection);
        adminCtx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const idStrategy = getIdStrategy(server.app.get(ConfigService));

        const fixture = await adminClient.query(gql`
            query ShopToolFixture {
                activeScope {
                    store {
                        id
                        defaultLanguageCode
                        defaultMarket {
                            currencyCode
                        }
                    }
                }
                zones(options: { take: 1 }) {
                    items {
                        id
                    }
                }
                products(options: { take: 1 }) {
                    items {
                        id
                        slug
                        variants {
                            id
                            name
                            sku
                        }
                    }
                }
                collections(options: { filter: { isPrivate: { eq: false } }, take: 1 }) {
                    items {
                        id
                        slug
                    }
                }
                customers(options: { take: 1 }) {
                    items {
                        emailAddress
                    }
                }
            }
        `);
        const product = fixture.products.items[0];
        const collection = fixture.collections.items[0];
        const zoneId = fixture.zones.items[0]?.id;
        customerEmail = fixture.customers.items[0]?.emailAddress;
        if (!product?.variants[0] || !collection || !zoneId || !customerEmail) {
            throw new Error(
                `Expected seeded product, variant, collection, zone, and customer fixtures: ${JSON.stringify(
                    fixture,
                )}`,
            );
        }
        productAdminId = product.id;
        productId = idStrategy.decodeId(product.id);
        productSlug = product.slug;
        variantId = idStrategy.decodeId(product.variants[0].id);
        variantAdminId = product.variants[0].id;
        variantName = product.variants[0].name;
        variantSku = product.variants[0].sku;
        defaultChannelAdminId = fixture.activeScope.store.id;
        defaultCurrencyCode = fixture.activeScope.store.defaultMarket.currencyCode;
        publicCollectionId = idStrategy.decodeId(collection.id);
        publicCollectionSlug = collection.slug;

        // A shipping method only a US address can use, for the set_checkout_details tests.
        const usOnly = await adminClient.query(
            gql`
                mutation CreateUsOnlyShippingMethod($input: CreateShippingMethodInput!) {
                    createShippingMethod(input: $input) {
                        id
                        code
                    }
                }
            `,
            {
                input: {
                    code: US_ONLY_SHIPPING_METHOD_CODE,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: { code: usOnlyShippingChecker.code, arguments: [] },
                    calculator: {
                        code: 'default-shipping-calculator',
                        arguments: [
                            { name: 'rate', value: '700' },
                            { name: 'includesTax', value: 'auto' },
                            { name: 'taxRate', value: '0' },
                        ],
                    },
                    translations: [{ languageCode: LanguageCode.en, name: 'US only shipping' }],
                },
            },
        );
        expect(usOnly.createShippingMethod.code).toBe(US_ONLY_SHIPPING_METHOD_CODE);
        // A US-only shipping method with several options, for the set_shipping_method optionCode test.
        await adminClient.query(
            gql`
                mutation CreateCarrierShippingMethod($input: CreateShippingMethodInput!) {
                    createShippingMethod(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: CARRIER_SHIPPING_METHOD_CODE,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: { code: usOnlyShippingChecker.code, arguments: [] },
                    calculator: { code: carrierRatesCalculator.code, arguments: [] },
                    translations: [{ languageCode: LanguageCode.en, name: 'Carrier' }],
                },
            },
        );
        // A second fixture product carrying three variants. add_to_cart must refuse a product ID
        // when the product has more than one variant, and there is nothing to test that against
        // unless such a product exists.
        const shirtFixture = await adminClient.query(gql`
            query ShopToolShirtFixture {
                products(options: { filter: { slug: { eq: "test-shirt" } } }) {
                    items {
                        id
                        variants {
                            id
                            sku
                        }
                    }
                }
            }
        `);
        const shirt = shirtFixture.products.items[0];
        if (!shirt || shirt.variants.length < 2) {
            throw new Error(
                `Expected the seeded "test-shirt" product to have several variants: ${JSON.stringify(
                    shirtFixture,
                )}`,
            );
        }
        shirtId = idStrategy.decodeId(shirt.id);
        shirtVariantCount = shirt.variants.length;
        shirtVariants = shirt.variants;
        // The parallel add_to_cart test needs a variant other than the first product's, so that
        // the two calls produce two lines rather than merging into one.
        secondVariantId = idStrategy.decodeId(shirt.variants[0].id);
        secondVariantAdminId = shirt.variants[0].id;

        storeInputDefaults = {
            defaultLanguageCode: fixture.activeScope.store.defaultLanguageCode,
            currencyCode: fixture.activeScope.store.defaultMarket.currencyCode,
            pricesIncludeTax: false,
            defaultShippingZoneId: zoneId,
            defaultTaxZoneId: zoneId,
        };
        const secondStore = await createStore(adminClient, {
            code: 'shop-tools-second-channel',
            token: 'shop-tools-second-channel-token',
            ...storeInputDefaults,
        });
        secondChannelId = secondStore.storeId;
        secondChannelDbId = idStrategy.decodeId(secondChannelId);
        secondChannelToken = secondStore.token;

        await adminClient.query(
            gql`
                mutation AssignShopToolProduct($input: SetProductsStoreListingInput!) {
                    setProductsStoreListing(input: $input) {
                        store {
                            id
                        }
                    }
                }
            `,
            { input: { storeIds: [secondChannelId], productIds: [productAdminId], status: 'LISTED' } },
        );

        const privateCollection = await adminClient.query(
            gql`
                mutation CreatePrivateShopToolCollection($input: CreateCollectionInput!) {
                    createCollection(input: $input) {
                        id
                        slug
                    }
                }
            `,
            {
                input: {
                    isPrivate: true,
                    translations: [
                        {
                            languageCode: fixture.activeScope.store.defaultLanguageCode,
                            name: 'Private MCP collection',
                            slug: 'private-mcp-collection',
                            description: '',
                        },
                    ],
                    filters: [],
                },
            },
        );
        privateCollectionId = idStrategy.decodeId(privateCollection.createCollection.id);
        privateCollectionSlug = privateCollection.createCollection.slug;

        // A public collection holding only the shirt, for the search_products collection filter.
        // Core works out which variants belong to a collection in a background job after the
        // collection is created, so this waits for that job.
        const shirtCollection = await adminClient.query(
            gql`
                mutation CreateShirtCollection($input: CreateCollectionInput!) {
                    createCollection(input: $input) {
                        id
                        slug
                    }
                }
            `,
            {
                input: {
                    translations: [
                        {
                            languageCode: fixture.activeScope.store.defaultLanguageCode,
                            name: 'MCP shirts',
                            slug: 'mcp-shirts',
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'product-id-filter',
                            arguments: [{ name: 'productIds', value: JSON.stringify([shirt.id]) }],
                        },
                    ],
                },
            },
        );
        shirtCollectionId = idStrategy.decodeId(shirtCollection.createCollection.id);
        shirtCollectionSlug = shirtCollection.createCollection.slug;
        await awaitRunningJobs(adminClient);

        shopClient.setSalesChannelToken(secondChannelToken);
        const login = await shopClient.asUserWithCredentials(customerEmail, 'test');
        if (!login || login.errorCode) {
            throw new Error(`Customer login failed: ${JSON.stringify(login)}`);
        }
        customerAuthToken = shopClient.getAuthToken();
        if (!customerAuthToken) {
            throw new Error('Customer login did not yield a session token');
        }
        await shopClient.query(gql`
            query PersistCustomerSessionChannel {
                activeCustomer {
                    id
                }
            }
        `);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function anonymousSession(token: string): Promise<Session> {
        return connection.getRepository(adminCtx, Session).findOneOrFail({ where: { token } });
    }

    /**
     * Starts an anonymous cart holding `quantity` of the fixture variant. The token comes from
     * the result payload (the transport sets no header for a token-less request); tests pass it
     * back as the `sessionToken` argument, or thread it as the `vendure-auth-token` header,
     * which stays supported for clients that can echo headers.
     */
    async function anonymousCart(quantity = 1): Promise<{ sessionToken: string; lineId: ID; order: any }> {
        const added = await postMcp(baseUrl(), 'shop', callTool('add_to_cart', { variantId, quantity }, 1));
        expect(added.body.result.isError).toBeUndefined();
        const sessionToken = added.body.result.structuredContent.sessionToken;
        expect(sessionToken).toBeTruthy();
        const order = added.body.result.structuredContent.order;
        return { sessionToken: sessionToken as string, lineId: order.lines[0].id, order };
    }

    async function orderByCode(code: string): Promise<Order> {
        return connection.getRepository(adminCtx, Order).findOneOrFail({
            where: { code },
        });
    }

    /**
     * Lets the default store sell in a second currency via a second Market and prices the fixture
     * variant at 2000 in it. Returns that currency. Calling it again sets the same values.
     */
    async function allowSecondCurrency(): Promise<CurrencyCode> {
        const second = defaultCurrencyCode === CurrencyCode.EUR ? CurrencyCode.USD : CurrencyCode.EUR;
        const { markets } = await adminClient.query(
            gql`
                query DefaultStoreMarkets($storeId: ID!) {
                    markets(storeId: $storeId) {
                        items {
                            id
                            currencyCode
                        }
                    }
                }
            `,
            { storeId: defaultChannelAdminId },
        );
        const existingMarket = (markets.items as Array<{ id: string; currencyCode: CurrencyCode }>).find(
            market => market.currencyCode === second,
        );
        if (!existingMarket) {
            const createdMarket = await adminClient.query(
                gql`
                    mutation CreateSecondCurrencyMarket($input: CreateMarketInput!) {
                        createMarket(input: $input) {
                            id
                            currencyCode
                        }
                    }
                `,
                {
                    input: {
                        storeId: defaultChannelAdminId,
                        code: `default-${second.toLowerCase()}`,
                        currencyCode: second,
                        defaultLanguageCode: storeInputDefaults.defaultLanguageCode,
                        pricesIncludeTax: false,
                        defaultTaxZoneId: storeInputDefaults.defaultTaxZoneId,
                        defaultShippingZoneId: storeInputDefaults.defaultShippingZoneId,
                    },
                },
            );
            expect(createdMarket.createMarket.currencyCode).toBe(second);
        }

        const variantUpdate = await adminClient.query(
            gql`
                mutation SetSecondCurrencyPrice($input: [UpdateProductVariantInput!]!) {
                    updateProductVariants(input: $input) {
                        id
                        prices {
                            currencyCode
                            price
                        }
                    }
                }
            `,
            {
                input: [{ id: variantAdminId, prices: [{ currencyCode: second, price: 2000 }] }],
            },
        );
        expect(variantUpdate.updateProductVariants[0].prices).toContainEqual({
            currencyCode: second,
            price: 2000,
        });
        return second;
    }

    /**
     * A Shop API context of the session, in the default Store's Market of `currencyCode`, or in
     * its default Market.
     */
    async function shopContext(session: CachedSession | undefined, currencyCode?: CurrencyCode) {
        const storeService = server.app.get(StoreService);
        const defaultStoreId = getIdStrategy(server.app.get(ConfigService)).decodeId(defaultChannelAdminId);
        const store = await storeService.findOne(adminCtx, defaultStoreId);
        if (!store) {
            throw new Error(`Default store ${String(defaultStoreId)} not found`);
        }
        const defaultSalesChannel = await storeService.getDefaultSalesChannel(adminCtx, store);
        const requestContextService = server.app.get(RequestContextService);
        return requestContextService.create({
            apiType: 'shop',
            salesChannelToken: defaultSalesChannel.token,
            currencyCode,
            session,
            isAuthorized: false,
            authorizedAsOwnerOnly: true,
        });
    }

    /**
     * Builds the cart a storefront request would build for a shopper browsing in `currencyCode`:
     * the request names the Market of that currency, so the order is stored in it. It holds one of
     * the fixture variant.
     */
    async function storefrontCartIn(
        currencyCode: CurrencyCode,
    ): Promise<{ sessionToken: string; orderId: ID }> {
        const session = await server.app.get(SessionService).createAnonymousSession();
        const storefrontCtx = await shopContext(session, currencyCode);
        const created = await server.app
            .get(ActiveOrderService)
            .getActiveOrder(storefrontCtx, undefined, true);
        await server.app.get(OrderService).addItemToOrder(storefrontCtx, created.id, variantId, 1);
        return { sessionToken: session.token, orderId: created.id };
    }

    async function shopFlow() {
        return runShopAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            vendureAuthToken: customerAuthToken,
            salesChannelToken: secondChannelToken,
        });
    }

    /**
     * Signs a customer in on the default channel, authorizes an MCP grant for them and answers the
     * access token to call the shop tools with. The shared `shopClient` session is pinned to the
     * second channel, so tests that need the default channel get a client of their own from here.
     */
    async function shopAccessTokenFor(emailAddress: string, password: string): Promise<string> {
        const client = new SimpleGraphQLClient(
            config,
            `http://localhost:${config.apiOptions.port}/${config.apiOptions.shopApiPath as string}`,
        );
        const login = await client.asUserWithCredentials(emailAddress, password);
        if (!login || login.errorCode) {
            throw new Error(`Customer login failed for ${emailAddress}: ${JSON.stringify(login)}`);
        }
        const flow = await runShopAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            vendureAuthToken: client.getAuthToken(),
        });
        return flow.access_token;
    }

    it('lists exactly the built-in shop tools and the test plugin tools for an authenticated customer', async () => {
        const flow = await shopFlow();
        const response = await postMcp(baseUrl(), 'shop', rpc('tools/list', {}, 1), {
            token: flow.access_token,
        });

        expect(response.status).toBe(200);
        expect(response.body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(
            [...shopToolNames, 'plugin_add_to_cart', 'plugin_helper_add_to_cart'].sort(),
        );
    });

    // A signed-in customer's session token is refused, not silently swapped for a fresh
    // anonymous cart — otherwise the caller gets 200s against the wrong cart.
    it('refuses an anonymous shop call carrying a signed-in customer session token', async () => {
        const response = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 1), {
            headers: { [AUTH_TOKEN_HEADER]: customerAuthToken },
        });
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate') ?? '').toMatch(/^Bearer .*resource_metadata=/);
    });

    // `McpActiveOrderService.findOrCreate` now locks the session row inside a transaction, so the
    // second call waits for the first to commit and then finds its order. Without the lock both
    // calls saw an empty cart, both created an order, and the session kept only one of them.
    //
    // The race only shows under `DB=postgres`. The default sql.js database runs its queries on the
    // event loop, so the first call is already finished before the second one starts and the two
    // never overlap.
    it('adds both lines to one cart when two add_to_cart calls share a session and run at once', async () => {
        const session = await server.app.get(SessionService).createAnonymousSession();
        const ordersBefore = await connection.getRepository(adminCtx, Order).count();

        const [first, second] = await Promise.all([
            postMcp(
                baseUrl(),
                'shop',
                callTool('add_to_cart', { variantId, quantity: 1, sessionToken: session.token }, 1),
                DEFAULT_SALES_CHANNEL,
            ),
            postMcp(
                baseUrl(),
                'shop',
                callTool(
                    'add_to_cart',
                    { variantId: secondVariantId, quantity: 1, sessionToken: session.token },
                    2,
                ),
                DEFAULT_SALES_CHANNEL,
            ),
        ]);

        for (const response of [first, second]) {
            expect(response.status).toBe(200);
            expect(response.body.result.isError).toBeUndefined();
            expect(response.body.result.structuredContent.sessionToken).toBe(session.token);
        }
        expect(first.body.result.structuredContent.order.code).toBe(
            second.body.result.structuredContent.order.code,
        );
        expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersBefore + 1);

        const order = await connection.getRepository(adminCtx, Order).findOneOrFail({
            where: { code: first.body.result.structuredContent.order.code },
            relations: { lines: true },
        });
        expect(order.lines).toHaveLength(2);
        expect(String((await anonymousSession(session.token)).activeOrderId)).toBe(String(order.id));
    });

    // OSS-854: a plugin tool that finds or creates the cart with findOrCreateActiveOrder gets the
    // same session lock as add_to_cart. As above, the race only shows under `DB=postgres`.
    it('adds both lines to one cart when two plugin tools that use findOrCreateActiveOrder share a session and run at once', async () => {
        const session = await server.app.get(SessionService).createAnonymousSession();
        const ordersBefore = await connection.getRepository(adminCtx, Order).count();

        const [first, second] = await Promise.all(
            [variantId, secondVariantId].map((id, index) =>
                postMcp(
                    baseUrl(),
                    'shop',
                    callTool(
                        'plugin_helper_add_to_cart',
                        { variantId: String(id), sessionToken: session.token },
                        index + 1,
                    ),
                    DEFAULT_SALES_CHANNEL,
                ),
            ),
        );

        for (const response of [first, second]) {
            expect(response.status).toBe(200);
            expect(response.body.result.isError).toBeUndefined();
        }
        expect(first.body.result.structuredContent.orderCode).toBe(
            second.body.result.structuredContent.orderCode,
        );
        expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersBefore + 1);

        const order = await connection.getRepository(adminCtx, Order).findOneOrFail({
            where: { code: first.body.result.structuredContent.orderCode },
            relations: { lines: true },
        });
        expect(order.lines).toHaveLength(2);
        expect(String((await anonymousSession(session.token)).activeOrderId)).toBe(String(order.id));
    });

    // When the currency of a request differs from the currency of the order it writes to, core
    // re-prices the whole order into the request's currency. The plugin sends no currency with a
    // request, so every tool call used to run in the channel's default currency and flipped a cart
    // the storefront had built in another one. Cart tools now run in the cart's own currency.
    it("keeps the cart's own currency when a tool writes to a cart the storefront built", async () => {
        const second = await allowSecondCurrency();
        const { sessionToken, orderId } = await storefrontCartIn(second);
        const beforeMcp = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId } });
        expect(beforeMcp.currencyCode).toBe(second);

        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, quantity: 1, sessionToken }, 1),
            DEFAULT_SALES_CHANNEL,
        );
        expect(added.body.result.isError).toBeUndefined();
        expect(added.body.result.structuredContent.order.currencyCode).toBe(second);

        const orderLineId = added.body.result.structuredContent.order.lines[0].id;
        const updated = await postMcp(
            baseUrl(),
            'shop',
            callTool('update_cart_line', { orderLineId, quantity: 3, sessionToken }, 2),
            DEFAULT_SALES_CHANNEL,
        );
        expect(updated.body.result.isError).toBeUndefined();
        expect(updated.body.result.structuredContent.order.currencyCode).toBe(second);

        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId }, relations: { lines: true } });
        expect(stored.currencyCode).toBe(second);
        expect(stored.lines).toHaveLength(1);
        expect(stored.lines[0].quantity).toBe(3);
        // The price the line was charged at. Re-pricing into another currency would replace it
        // with that currency's price for the same variant.
        expect(stored.lines[0].listPrice).toBe(2000);
    });

    it("keeps the cart's own currency when a plugin tool writes to it through core services", async () => {
        const second = await allowSecondCurrency();
        const { sessionToken, orderId } = await storefrontCartIn(second);

        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('plugin_add_to_cart', { variantId: String(variantId), sessionToken }, 1),
            DEFAULT_SALES_CHANNEL,
        );
        expect(added.body.result.isError).toBeUndefined();
        expect(added.body.result.structuredContent.currencyCode).toBe(second);

        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId }, relations: { lines: true } });
        expect(stored.currencyCode).toBe(second);
        expect(stored.lines).toHaveLength(1);
        expect(stored.lines[0].quantity).toBe(2);
        expect(stored.lines[0].listPrice).toBe(2000);
    });

    // OSS-854: a service that is not called through a tool with `usesActiveOrder: true` gets a context
    // in the channel's default currency. The context that findOrCreateActiveOrder returns keeps the
    // cart in its own currency.
    it("returns a context in the cart's currency from findOrCreateActiveOrder", async () => {
        const second = await allowSecondCurrency();
        const { sessionToken, orderId } = await storefrontCartIn(second);
        const session = await server.app.get(SessionService).getSessionFromToken(sessionToken);
        const ctx = await shopContext(session);
        expect(ctx.currencyCode).toBe(defaultCurrencyCode);

        const cart = await findOrCreateActiveOrder(ctx, new Injector(server.app.get(ModuleRef)));
        expect(String(cart.order.id)).toBe(String(orderId));
        expect(cart.ctx.currencyCode).toBe(second);
        await server.app.get(OrderService).addItemToOrder(cart.ctx, cart.order.id, variantId, 1);

        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId }, relations: { lines: true } });
        expect(stored.currencyCode).toBe(second);
        expect(stored.lines[0].quantity).toBe(2);
        expect(stored.lines[0].listPrice).toBe(2000);
    });

    // Core reprices a stale cart whenever it looks the cart up, in the currency of the request that
    // looked it up. The cart must already be read in its own currency when that happens.
    it("keeps the cart's own currency when core reprices a stale cart on read", async () => {
        const second = await allowSecondCurrency();
        const { sessionToken, orderId } = await storefrontCartIn(second);
        const { orderOptions } = server.app.get(ConfigService);
        const previousStrategy = orderOptions.orderRecalculationStrategy;
        // A TTL of 0 makes every cart stale on every read.
        orderOptions.orderRecalculationStrategy = new TtlOrderRecalculationStrategy({ ttlMs: 0 });
        try {
            const cart = await postMcp(
                baseUrl(),
                'shop',
                callTool('get_cart', { sessionToken }, 1),
                DEFAULT_SALES_CHANNEL,
            );
            expect(cart.body.result.isError).toBeUndefined();
            expect(cart.body.result.structuredContent.order.currencyCode).toBe(second);
        } finally {
            orderOptions.orderRecalculationStrategy = previousStrategy;
        }

        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId }, relations: { lines: true } });
        expect(stored.currencyCode).toBe(second);
        expect(stored.lines[0].listPrice).toBe(2000);
    });

    it('creates an anonymous cart in the channel selected by vendure-sales-channel-token', async () => {
        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, quantity: 1 }, 1),
            { headers: { [SALES_CHANNEL_TOKEN_HEADER]: secondChannelToken } },
        );

        expect(added.body.result.isError).toBeUndefined();
        const order = await orderByCode(added.body.result.structuredContent.order.code);
        expect(String(order.storeId)).toBe(String(secondChannelDbId));
    });

    it('runs an OAuth shop call in the non-default channel stored on the grant', async () => {
        const flow = await shopFlow();
        const grant = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
            where: { accessTokenHash: lookupHash(flow.access_token) },
        });
        expect(String(grant.channelId)).toBe(String(secondChannelDbId));

        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, quantity: 1 }, 1),
            { token: flow.access_token },
        );
        expect(added.body.result.isError).toBeUndefined();
        const order = await orderByCode(added.body.result.structuredContent.order.code);
        expect(String(order.storeId)).toBe(String(grant.channelId));
    });

    // An authenticated caller's cart is fixed by the grant. A sessionToken argument is refused
    // rather than ignored, so the agent learns it cannot switch carts; and no sessionToken is
    // ever appended to an authenticated caller's results.
    it('refuses sessionToken on an OAuth-authenticated call, and grant results carry no sessionToken', async () => {
        const flow = await shopFlow();

        const refused = await postMcp(
            baseUrl(),
            'shop',
            callTool('get_cart', { sessionToken: 'anything' }, 1),
            { token: flow.access_token },
        );
        expect(refused.body.result.isError).toBe(true);
        expect(refused.body.result.content[0].text).toMatch(/omit it/);

        const cart = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 2), {
            token: flow.access_token,
        });
        expect(cart.body.result.isError).toBeUndefined();
        expect(cart.body.result.structuredContent.sessionToken).toBeUndefined();
    });

    // The Shop API's "connected assistants" surface: list and revoke the signed-in customer's
    // own grants. Placed here, before the channel-deletion test below, because shopFlow() binds
    // its grant to the second channel and that test deletes it — once gone, shopFlow() itself
    // can no longer complete (the consent step needs a live channel to attribute the grant to).
    describe('activeMcpClientGrants / revokeMcpClientGrant', () => {
        const ACTIVE_GRANTS_QUERY = gql`
            query ActiveMcpClientGrants {
                activeMcpClientGrants {
                    id
                    createdAt
                    oauthClientName
                    lastActivityAt
                    expiresAt
                }
            }
        `;

        it("lists the signed-in customer's active grant with its client name, and no token material", async () => {
            const flow = await shopFlow();
            const grantEntity = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
                where: { accessTokenHash: lookupHash(flow.access_token) },
                relations: { oauthClient: true },
            });

            const result = await shopClient.query(ACTIVE_GRANTS_QUERY);

            // Ids are opaque (encoded by the configured entityIdStrategy), so correlate by the
            // client name this flow registered rather than by the raw database id.
            const item = result.activeMcpClientGrants.find(
                (g: { oauthClientName: string | null }) =>
                    g.oauthClientName === grantEntity.oauthClient.clientName,
            );
            expect(item).toBeTruthy();
            const raw = JSON.stringify(result);
            expect(raw).not.toContain(flow.access_token);
            expect(raw).not.toContain(flow.refresh_token);
        });

        // A raw, header-less fetch rather than `shopClient.asAnonymousUser()`: that call issues a
        // real `logout` mutation, which would destroy the session behind `customerAuthToken` —
        // the same shared client is currently authenticated as the seeded customer, and later
        // tests in this file (including the channel-deletion test right below) still need that
        // token to run `shopFlow()` again.
        it('refuses activeMcpClientGrants for an anonymous caller instead of returning an empty list', async () => {
            const response = await fetch(`${baseUrl()}/shop-api`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    [SALES_CHANNEL_TOKEN_HEADER]: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                },
                body: JSON.stringify({ query: 'query { activeMcpClientGrants { id } }' }),
            });
            const body = (await response.json()) as {
                data?: { activeMcpClientGrants?: unknown };
                errors?: Array<{ message: string }>;
            };
            expect(body.data?.activeMcpClientGrants).toBeUndefined();
            expect(body.errors?.[0]?.message).toMatch(/signed-in customer/);
        });

        it('lets the customer revoke their own grant, ending /mcp/shop access and dropping it from the list', async () => {
            const flow = await shopFlow();
            const grantEntity = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
                where: { accessTokenHash: lookupHash(flow.access_token) },
                relations: { oauthClient: true },
            });

            const before = await shopClient.query(ACTIVE_GRANTS_QUERY);
            const target = before.activeMcpClientGrants.find(
                (g: { oauthClientName: string | null }) =>
                    g.oauthClientName === grantEntity.oauthClient.clientName,
            );
            if (!target) {
                throw new Error('Expected the freshly-created grant to appear in activeMcpClientGrants');
            }

            const { revokeMcpClientGrant } = await shopClient.query(
                gql`
                    mutation RevokeOwnMcpClientGrant($id: ID!) {
                        revokeMcpClientGrant(id: $id)
                    }
                `,
                { id: target.id },
            );
            expect(revokeMcpClientGrant).toBe(true);

            const grantAfter = await connection
                .getRepository(adminCtx, McpOauthGrant)
                .findOneByOrFail({ id: grantEntity.id });
            expect(grantAfter.revokedAt).toBeTruthy();

            const denied = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 1), {
                token: flow.access_token,
            });
            expect(denied.status).toBe(401);

            const after = await shopClient.query(ACTIVE_GRANTS_QUERY);
            expect(after.activeMcpClientGrants.some((g: { id: string }) => g.id === target.id)).toBe(false);
        });

        it("refuses to revoke a grant that is not the signed-in customer's own", async () => {
            const adminFlow = await runAuthorizationCodeFlow({
                baseUrl: baseUrl(),
                issuer: getIssuer(),
                superAdminToken: adminClient.getAuthToken(),
            });
            const adminGrantEntity = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
                where: { accessTokenHash: lookupHash(adminFlow.access_token) },
            });

            // The admin API's own grants query gives us a correctly-encoded id for the admin
            // grant, without needing to touch the raw database id ourselves.
            const adminGrantsList = await adminClient.query(gql`
                query {
                    mcpOauthGrants {
                        items {
                            id
                            actorType
                        }
                    }
                }
            `);
            const adminItem = adminGrantsList.mcpOauthGrants.items.find(
                (g: { actorType: string | null }) => g.actorType === 'admin',
            );
            if (!adminItem) {
                throw new Error('Expected the freshly-created admin grant to appear in mcpOauthGrants');
            }

            await expect(
                shopClient.query(
                    gql`
                        mutation RevokeForeignMcpClientGrant($id: ID!) {
                            revokeMcpClientGrant(id: $id)
                        }
                    `,
                    { id: adminItem.id },
                ),
            ).rejects.toThrow(/could be found/i);

            const stillThere = await connection
                .getRepository(adminCtx, McpOauthGrant)
                .findOneByOrFail({ id: adminGrantEntity.id });
            expect(stillThere.revokedAt).toBeFalsy();
        });
    });

    // Channel deletion is a hard row delete (no soft-delete), so a grant scoped to a deleted
    // channel can never be honoured again. The next call must refuse it and revoke the grant,
    // not silently widen access to the default channel.
    it('ends MCP access and revokes the grant when its channel is deleted', async () => {
        const flow = await shopFlow();
        const grant = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
            where: { accessTokenHash: lookupHash(flow.access_token) },
        });
        expect(String(grant.channelId)).toBe(String(secondChannelDbId));

        const deleteResult = await adminClient.query(
            gql`
                mutation DeleteShopToolStore($id: ID!) {
                    deleteStore(id: $id) {
                        result
                    }
                }
            `,
            { id: secondChannelId },
        );
        expect(deleteResult.deleteStore.result).toBe('DELETED');

        const denied = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 1), {
            token: flow.access_token,
        });
        expect(denied.status).toBe(401);

        const grantAfter = await connection
            .getRepository(adminCtx, McpOauthGrant)
            .findOneByOrFail({ id: grant.id });
        expect(grantAfter.revokedAt).toBeTruthy();

        // The revocation must stick: a retry with the same token still gets refused.
        const retry = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 2), {
            token: flow.access_token,
        });
        expect(retry.status).toBe(401);
    });

    // Mirrors the admin-side "deleted administrator" case (oauth-flow.e2e-spec.ts): deleting the
    // customer behind a shop grant must end that grant's access too, not just the customer's own
    // ordinary shop-API session. A dedicated customer (not the shared seeded one every other test
    // in this file authenticates as) is registered and verified directly, so deleting it can't
    // affect anything else in the suite. Runs under the default channel, so `adminCtx` (also
    // default-channel) can operate on the resulting Customer/grant rows directly.
    it('ends shop MCP access and revokes the grant when the granting customer is deleted', async () => {
        const oauth = server.app.get(McpOauthService);
        const customerService = server.app.get(CustomerService);
        const uniqueSuffix = Math.random().toString(36).slice(2);
        const doomedEmail = `doomed-customer-${uniqueSuffix}@test.com`;
        const doomedPassword = 'test';

        const registerResponse = await fetch(`${baseUrl()}/shop-api`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                query: `mutation ($input: RegisterCustomerInput!) {
                    registerCustomerAccount(input: $input) {
                        ... on Success { success }
                        ... on ErrorResult { errorCode message }
                    }
                }`,
                variables: {
                    input: { emailAddress: doomedEmail, firstName: 'Doomed', lastName: 'Customer' },
                },
            }),
        });
        const registerBody = (await registerResponse.json()) as {
            data?: { registerCustomerAccount?: { success?: boolean; message?: string } };
            errors?: Array<{ message: string }>;
        };
        if (!registerBody.data?.registerCustomerAccount?.success) {
            throw new Error(`Failed to register doomed customer: ${JSON.stringify(registerBody)}`);
        }

        // No email plugin is wired up in this suite, so read the verification token straight off
        // the row it creates, rather than intercepting an outgoing email.
        const doomedUser = await connection.getRepository(adminCtx, User).findOneOrFail({
            where: { identifier: doomedEmail },
            relations: { authenticationMethods: true },
        });
        const verificationToken = doomedUser.getNativeAuthenticationMethod().verificationToken;
        if (!verificationToken) {
            throw new Error('Expected a verification token on the newly-registered user');
        }

        const verifyResponse = await fetch(`${baseUrl()}/shop-api`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                query: `mutation ($token: String!, $password: String!) {
                    verifyCustomerAccount(token: $token, password: $password) {
                        ... on CurrentUser { identifier }
                        ... on ErrorResult { errorCode message }
                    }
                }`,
                variables: { token: verificationToken, password: doomedPassword },
            }),
        });
        const doomedAuthToken = verifyResponse.headers.get(AUTH_TOKEN_HEADER);
        if (!doomedAuthToken) {
            throw new Error(
                `Verifying the doomed customer did not yield a session token: ${await verifyResponse.text()}`,
            );
        }

        const flow = await runShopAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            vendureAuthToken: doomedAuthToken,
        });

        // Calling authenticateBearerToken directly, as the admin-deletion test does, keeps the
        // assertion on the precise 'Vendure user no longer exists' branch rather than on whatever
        // generic message the HTTP transport happens to surface for it.
        const authenticated = await oauth.authenticateBearerToken(flow.access_token, 'shop');
        expect(authenticated.grant.actorId).toBe(doomedUser.id);

        const doomedCustomer = await connection
            .getRepository(adminCtx, Customer)
            .findOneOrFail({ where: { emailAddress: doomedEmail } });
        await customerService.softDelete(adminCtx, doomedCustomer.id);

        await expect(oauth.authenticateBearerToken(flow.access_token, 'shop')).rejects.toThrow(
            'Vendure user no longer exists',
        );

        const grantAfter = await connection
            .getRepository(adminCtx, McpOauthGrant)
            .findOneByOrFail({ id: authenticated.grant.id });
        expect(grantAfter.revokedAt).toBeTruthy();
    });

    // The suite's only test of the answer to an unknown channel token: a looser duplicate in
    // mcp-transport.e2e-spec.ts accepted any status at or above 400.
    it('rejects an invalid vendure-sales-channel-token instead of falling back to the default channel', async () => {
        // Created here rather than shared: the second channel is deleted by an earlier test.
        const created = await createStore(adminClient, {
            code: 'shop-tools-invalid-token-channel',
            token: 'shop-tools-invalid-token-channel-token',
            ...storeInputDefaults,
        });
        expect(created.storeId).toBeDefined();
        try {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_product', { id: productId }), {
                headers: { [SALES_CHANNEL_TOKEN_HEADER]: 'not-a-real-channel-token' },
            });

            expect(response.status).toBe(400);
            expect(response.body).toMatchObject({
                statusCode: 400,
                // The message names the SalesChannel token header, which the deprecated one aliases
                message: expect.stringContaining('vendure-sales-channel-token'),
                path: '/mcp/shop',
            });
            // An unusable channel token is a bad request, not a failed authentication, so the caller
            // must not be challenged for credentials.
            expect(response.headers.get('www-authenticate')).toBeNull();
        } finally {
            await adminClient.query(
                gql`
                    mutation DeleteInvalidTokenStore($id: ID!) {
                        deleteStore(id: $id) {
                            result
                        }
                    }
                `,
                { id: created.storeId },
            );
        }
    });

    it('lets an anonymous caller get an order only while orderByCodeAccessStrategy allows it', async () => {
        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, quantity: 1 }, 1),
        );
        const code = added.body.result.structuredContent.order.code;

        orderByCodeAccessStrategy.allow = true;
        const allowed = await postMcp(baseUrl(), 'shop', callTool('get_order', { code }, 2));
        expect(allowed.body.result.structuredContent.order).toMatchObject({ code });
        const line = allowed.body.result.structuredContent.order.lines[0];
        expect(String(line.productVariant.id)).toBe(String(variantId));
        expect(line.productVariant).toMatchObject({ name: variantName, sku: variantSku });

        // A miss and a refusal look the same to the caller on purpose: saying which it was would tell an
        // anonymous caller that the code exists. The message says what to do about either.
        const notVisible = (orderCode: string) =>
            `No order with code ${orderCode} is visible to this caller. Sign in as the customer who placed it to see it.`;
        orderByCodeAccessStrategy.allow = false;
        try {
            const denied = await postMcp(baseUrl(), 'shop', callTool('get_order', { code }, 3));
            expect(denied.body.result.isError).toBeUndefined();
            expect(denied.body.result.structuredContent).toEqual({ order: null, message: notVisible(code) });
        } finally {
            orderByCodeAccessStrategy.allow = true;
        }
        const unknown = await postMcp(baseUrl(), 'shop', callTool('get_order', { code: 'NO-SUCH-CODE' }, 4));
        expect(unknown.body.result.isError).toBeUndefined();
        expect(unknown.body.result.structuredContent).toEqual({
            order: null,
            message: notVisible('NO-SUCH-CODE'),
        });
    });

    it('resolves products and collections by ID or slug while enforcing visibility guards', async () => {
        for (const arguments_ of [{ id: productId }, { slug: productSlug }]) {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_product', arguments_));
            expect(response.body.result.structuredContent.product).toMatchObject({
                id: productId,
                slug: productSlug,
                enabled: true,
            });
        }
        for (const arguments_ of [{ id: publicCollectionId }, { slug: publicCollectionSlug }]) {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_collection', arguments_));
            expect(response.body.result.structuredContent.collection).toMatchObject({
                id: publicCollectionId,
                slug: publicCollectionSlug,
            });
        }
        // A private collection is as good as unknown to a shopper, and the miss is answered the same
        // way search_products answers an unknown collection.
        const privateMisses = [
            {
                arguments_: { id: privateCollectionId },
                message: `No collection with id ${privateCollectionId}.`,
            },
            {
                arguments_: { slug: privateCollectionSlug },
                message: `No collection with slug ${privateCollectionSlug}.`,
            },
            {
                arguments_: { slug: 'no-such-collection' },
                message: 'No collection with slug no-such-collection.',
            },
        ];
        for (const { arguments_, message } of privateMisses) {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_collection', arguments_));
            expect(response.body.result.structuredContent).toEqual({ collection: null, message });
        }

        await adminClient.query(
            gql`
                mutation SetShopToolProductEnabled($input: UpdateProductInput!) {
                    updateProduct(input: $input) {
                        id
                    }
                }
            `,
            { input: { id: productAdminId, enabled: false } },
        );
        try {
            for (const arguments_ of [{ id: productId }, { slug: productSlug }]) {
                const response = await postMcp(baseUrl(), 'shop', callTool('get_product', arguments_));
                expect(response.body.result.structuredContent).toEqual({ product: null });
            }
        } finally {
            await adminClient.query(
                gql`
                    mutation RestoreShopToolProduct($input: UpdateProductInput!) {
                        updateProduct(input: $input) {
                            id
                        }
                    }
                `,
                { input: { id: productAdminId, enabled: true } },
            );
        }
    });

    it('matches search_products word by word, and retries with plurals trimmed', async () => {
        const search = async (query: string) => {
            const response = await postMcp(baseUrl(), 'shop', callTool('search_products', { query }));
            const result = response.body.result.structuredContent as {
                items: Array<{ name: string }>;
                total: number;
            };
            return { names: result.items.map(item => item.name).sort(), total: result.total };
        };

        // The seeded catalog holds exactly "Test Product" and "Test Shirt".
        expect(await search('test')).toEqual({ names: ['Test Product', 'Test Shirt'], total: 2 });
        expect(await search('shirt test')).toEqual({ names: ['Test Shirt'], total: 1 });
        // "shirts" appears in no product name, so this only passes if the second attempt with the
        // plural ending trimmed off ran. This is also what proves the nested name/slug conditions
        // survive the translated-column join that Product.name goes through.
        expect(await search('shirts')).toEqual({ names: ['Test Shirt'], total: 1 });
        expect(await search('shirt product')).toEqual({ names: [], total: 0 });
    });

    // #3777 — a product paused in the active store only is hidden from the shop tools
    it('hides a product paused in the active store from search_products and get_product', async () => {
        const { products } = await adminClient.query(gql`
            query TestProductId {
                products(options: { filter: { name: { eq: "Test Product" } } }) {
                    items {
                        id
                    }
                }
            }
        `);
        const setStoreListing = (status: 'LISTED' | 'PAUSED') =>
            adminClient.query(
                gql`
                    mutation SetStoreListing($input: SetProductsStoreListingInput!) {
                        setProductsStoreListing(input: $input) {
                            productId
                        }
                    }
                `,
                {
                    input: {
                        productIds: [products.items[0].id],
                        storeIds: [defaultChannelAdminId],
                        status,
                    },
                },
            );
        const searchNames = async () => {
            const response = await postMcp(baseUrl(), 'shop', callTool('search_products', { query: 'test' }));
            const result = response.body.result.structuredContent as { items: Array<{ name: string }> };
            return result.items.map(item => item.name).sort();
        };
        await setStoreListing('PAUSED');
        try {
            expect(await searchNames()).toEqual(['Test Shirt']);
            const response = await postMcp(baseUrl(), 'shop', callTool('get_product', { id: productId }));
            expect(response.body.result.structuredContent).toEqual({ product: null });
        } finally {
            await setStoreListing('LISTED');
        }
        expect(await searchNames()).toEqual(['Test Product', 'Test Shirt']);
    });

    it('limits search_products to one collection when asked', async () => {
        const collectionSlug = shirtCollectionSlug;
        const collectionId = shirtCollectionId;
        // The fixture shirt's three sizes are the whole collection.
        const membership = await adminClient.query(
            gql`
                query ShirtCollectionMembers($slug: String!) {
                    collection(slug: $slug) {
                        productVariants {
                            totalItems
                        }
                    }
                }
            `,
            { slug: collectionSlug },
        );
        expect(membership.collection.productVariants.totalItems).toBe(3);

        const search = async (args: Record<string, unknown>) => {
            const response = await postMcp(baseUrl(), 'shop', callTool('search_products', args));
            expect(response.body.result.isError).toBeUndefined();
            const result = response.body.result.structuredContent as {
                items: Array<{ name: string }>;
                total: number;
                message?: string;
            };
            return {
                names: result.items.map(item => item.name).sort(),
                total: result.total,
                message: result.message,
            };
        };

        expect(await search({ collectionSlug })).toEqual({
            names: ['Test Shirt'],
            total: 1,
            message: undefined,
        });
        expect(await search({ collectionId })).toEqual({
            names: ['Test Shirt'],
            total: 1,
            message: undefined,
        });
        // The word filter and the collection filter apply together: "product" matches "Test Product",
        // which is not in the collection.
        expect(await search({ query: 'product', collectionSlug })).toEqual({
            names: [],
            total: 0,
            message: undefined,
        });
        expect(await search({ collectionSlug: 'no-such-collection' })).toEqual({
            names: [],
            total: 0,
            message: 'No collection with slug no-such-collection.',
        });
        // A private collection is as good as unknown to a shopper, the same as in get_collection.
        expect(await search({ collectionId: privateCollectionId })).toEqual({
            names: [],
            total: 0,
            message: `No collection with id ${privateCollectionId}.`,
        });

        const both = await postMcp(
            baseUrl(),
            'shop',
            callTool('search_products', { collectionId, collectionSlug }),
        );
        expect(both.body.result.isError).toBe(true);
        expect(both.body.result.content[0].text).toContain('collectionId or collectionSlug');
    });

    it('search_products refuses a query with too many words or too many characters', async () => {
        const search = (query: string, id: number) =>
            postMcp(baseUrl(), 'shop', callTool('search_products', { query }, id));

        // Every word becomes another set of conditions on the query, so the word count is capped.
        const tenWords = await search('one two three four five six seven eight nine ten', 1);
        expect(tenWords.body.result.isError).toBeUndefined();
        const elevenWords = await search('one two three four five six seven eight nine ten eleven', 2);
        expect(elevenWords.body.result.isError).toBe(true);
        expect(elevenWords.body.result.content[0].text).toContain('Use at most 10 words.');

        const atCap = await search('a'.repeat(200), 3);
        expect(atCap.body.result.isError).toBeUndefined();
        const overCap = await search('a'.repeat(201), 4);
        expect(overCap.body.result.isError).toBe(true);
    });

    /** Searches for the shirt and returns its list item's price range, in the channel the request names. */
    async function shirtRange(headers: Record<string, string> = {}) {
        const response = await postMcp(baseUrl(), 'shop', callTool('search_products', { query: 'shirt' }), {
            headers,
        });
        expect(response.body.result.isError).toBeUndefined();
        const [item] = response.body.result.structuredContent.items as Array<{
            name: string;
            priceRange: unknown;
        }>;
        expect(item.name).toBe('Test Shirt');
        return item.priceRange;
    }

    function setShirtVariantsEnabled(variantIds: string[], enabled: boolean) {
        return adminClient.query(
            gql`
                mutation SetShirtVariantsEnabled($input: [UpdateProductVariantInput!]!) {
                    updateProductVariants(input: $input) {
                        id
                    }
                }
            `,
            { input: variantIds.map(id => ({ id, enabled })) },
        );
    }

    it('search_products leaves a disabled variant out of the price range and the collection filter', async () => {
        const largeId = shirtVariants.filter(variant => variant.sku === 'SHIRT-L').map(variant => variant.id);
        const allIds = shirtVariants.map(variant => variant.id);
        try {
            // Only the Large size costs 840.00, so without it the range stops at the Medium size.
            await setShirtVariantsEnabled(largeId, false);
            expect(await shirtRange()).toEqual({
                ...SHIRT_SMALL_TO_MEDIUM,
                currencyCode: defaultCurrencyCode,
            });

            // With no enabled variant left the shirt is still an enabled product, so a name search
            // finds it, but it has no price and the collection has nothing a shopper can buy.
            await setShirtVariantsEnabled(allIds, false);
            expect(await shirtRange()).toBeNull();
            const inCollection = await postMcp(
                baseUrl(),
                'shop',
                callTool('search_products', { collectionSlug: shirtCollectionSlug }),
            );
            expect(inCollection.body.result.structuredContent).toMatchObject({ items: [], total: 0 });
        } finally {
            await setShirtVariantsEnabled(allIds, true);
        }
    });

    it('search_products leaves a variant with no price in the channel out of the price range', async () => {
        const [large] = shirtVariants.filter(variant => variant.sku === 'SHIRT-L');
        const setLargePrice = (prices: Array<Record<string, unknown>>) =>
            adminClient.query(
                gql`
                    mutation SetLargeShirtPrice($input: [UpdateProductVariantInput!]!) {
                        updateProductVariants(input: $input) {
                            id
                        }
                    }
                `,
                { input: [{ id: large.id, prices }] },
            );
        // Core still lists a variant whose price row for the channel is gone, at a price of 0. It
        // must not drag the range down to 0.
        await setLargePrice([{ currencyCode: defaultCurrencyCode, price: 0, delete: true }]);
        try {
            expect(await shirtRange()).toEqual({
                ...SHIRT_SMALL_TO_MEDIUM,
                currencyCode: defaultCurrencyCode,
            });
        } finally {
            await setLargePrice([{ currencyCode: defaultCurrencyCode, price: 70000 }]);
        }
    });

    it('search_products prices a product from the variants in the active store only', async () => {
        // A channel holding the Small and Medium shirt only; the Large one stays in the default
        // channel alone. Created here rather than shared: the second channel is deleted by an
        // earlier test.
        const created = await createStore(adminClient, {
            code: 'shop-tools-range-channel',
            token: 'shop-tools-range-channel-token',
            ...storeInputDefaults,
        });
        expect(created.storeId).toBeDefined();
        try {
            await adminClient.query(
                gql`
                    mutation AssignSmallAndMediumShirt($input: SetProductVariantsStoreListingInput!) {
                        setProductVariantsStoreListing(input: $input) {
                            store {
                                id
                            }
                        }
                    }
                `,
                {
                    input: {
                        storeIds: [created.storeId],
                        productVariantIds: shirtVariants
                            .filter(variant => variant.sku !== 'SHIRT-L')
                            .map(variant => variant.id),
                        status: 'LISTED',
                    },
                },
            );
            expect(await shirtRange({ [SALES_CHANNEL_TOKEN_HEADER]: created.token })).toEqual({
                ...SHIRT_SMALL_TO_MEDIUM,
                currencyCode: defaultCurrencyCode,
            });
        } finally {
            await adminClient.query(
                gql`
                    mutation DeleteRangeStore($id: ID!) {
                        deleteStore(id: $id) {
                            result
                        }
                    }
                `,
                { id: created.storeId },
            );
        }
    });

    it('pages through a product with more variants than one answer returns', async () => {
        const get = async (args: Record<string, unknown>) => {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_product', args, 1));
            return response.body.result.structuredContent.product;
        };
        expect(shirtVariantCount).toBeGreaterThan(1);

        const all = await get({ id: shirtId });
        expect(all.variants).toHaveLength(shirtVariantCount);
        expect(all.variantTotal).toBe(shirtVariantCount);
        expect(all.hasMoreVariants).toBe(false);

        const skipped = await get({ id: shirtId, variantOffset: 1 });
        expect(skipped.variants).toHaveLength(shirtVariantCount - 1);
        expect(skipped.variantTotal).toBe(shirtVariantCount);
        expect(skipped.hasMoreVariants).toBe(false);

        const past = await get({ id: shirtId, variantOffset: shirtVariantCount });
        expect(past.variants).toEqual([]);
        expect(past.variantTotal).toBe(shirtVariantCount);
        expect(past.hasMoreVariants).toBe(false);
    });

    // #5656 — a shopper gets the custom fields the Shop API would show
    it('get_product returns a shopper only the custom fields the Shop API would show', async () => {
        await connection.getRepository(adminCtx, Product).update(productId, {
            customFields: { material: 'Oak', staffNote: 'fragile', margin: 40, badge: 'new' },
        });
        try {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_product', { id: productId }, 1));

            expect(response.body.result.isError).toBeUndefined();
            // `public: true` makes a permission-gated field public, as in the Shop API.
            expect(response.body.result.structuredContent.product.customFields).toEqual({
                material: 'Oak',
                badge: 'new',
            });
        } finally {
            await connection.getRepository(adminCtx, Product).update(productId, {
                customFields: { material: null, staffNote: null, margin: null, badge: null },
            });
        }
    });

    it('returns the product variants a shopper needs to add anything to a cart', async () => {
        const response = await postMcp(baseUrl(), 'shop', callTool('get_product', { slug: productSlug }, 1));

        const product = response.body.result.structuredContent.product;
        expect(product.variants.length).toBeGreaterThan(0);
        const variant = product.variants[0];
        // The id here must be the variant's own id, which is what add_to_cart needs. Asserting it
        // against the fixture's known variant id is what proves the tool is not handing back the
        // product id under a different name.
        expect(String(variant.id)).toBe(String(variantId));
        expect(variant).toMatchObject({
            name: expect.any(String),
            sku: expect.any(String),
            currencyCode: expect.any(String),
        });
        // A currency code and a price only appear if the per-channel price lookup ran, so these
        // also prove the variants were fetched through the service that applies prices.
        expect(typeof variant.priceWithTax).toBe('number');
        expect(variant.priceWithTaxDecimal).toMatch(/^\d+\.\d{2}$/);
    });

    it('returns shipping quotes with a decimal price and the cart currency', async () => {
        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, quantity: 1 }, 1),
        );
        const sessionToken = added.body.result.structuredContent.sessionToken as string;

        const quotes = await postMcp(baseUrl(), 'shop', callTool('get_eligible_shipping_methods', {}, 2), {
            headers: { [AUTH_TOKEN_HEADER]: sessionToken },
        });

        const standard = quotes.body.result.structuredContent.methods.find(
            (method: any) => method.name === 'Standard Shipping',
        );
        // The fixture prices this method at 500 minor units. Without the decimal string a model
        // reads that as 500 whole units of currency and quotes the shopper £500 instead of £5.00.
        expect(standard).toMatchObject({ price: 500, priceDecimal: '5.00' });
        expect(standard.currencyCode).toEqual(expect.any(String));
        expect(standard.priceWithTaxDecimal).toMatch(/^\d+\.\d{2}$/);
    });

    it('adds the only variant when given a product ID for a single-variant product', async () => {
        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { productId, quantity: 1 }, 1),
        );

        expect(added.body.result.isError).toBeUndefined();
        expect(added.body.result.structuredContent.order.totalQuantity).toBe(1);
        expect(String(added.body.result.structuredContent.order.lines[0].productVariant.id)).toBe(
            String(variantId),
        );
    });

    it('adds nothing and lists the variants when given a product ID for a multi-variant product', async () => {
        const ordersBefore = await connection.getRepository(adminCtx, Order).count();

        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { productId: shirtId, quantity: 1 }, 1),
        );

        expect(shirtVariantCount).toBeGreaterThan(1);
        expect(added.body.result.isError).toBe(true);
        // The refusal must name every variant, so a model can pick one without a further call.
        const text = JSON.stringify(added.body.result);
        expect(text).toContain('SHIRT-S');
        expect(text).toContain('SHIRT-M');
        expect(text).toContain('SHIRT-L');
        expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersBefore);
    });

    it('refuses when given both a variant ID and a product ID', async () => {
        const ordersBefore = await connection.getRepository(adminCtx, Order).count();

        const added = await postMcp(
            baseUrl(),
            'shop',
            callTool('add_to_cart', { variantId, productId, quantity: 1 }, 1),
        );

        expect(added.body.result.isError).toBe(true);
        expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersBefore);
    });

    it('add_to_cart refuses a fractional, zero or oversized quantity', async () => {
        const ordersBefore = await connection.getRepository(adminCtx, Order).count();

        for (const quantity of [1.5, 0, 2147483648]) {
            const added = await postMcp(
                baseUrl(),
                'shop',
                callTool('add_to_cart', { variantId, quantity }, 1),
            );

            expect(added.body.result.isError).toBe(true);
            expect(added.body.result.content[0].text).toContain('quantity');
        }
        expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersBefore);
    });

    it('place_order reports the missing customer on an anonymous cart', async () => {
        const { sessionToken } = await anonymousCart();
        const refused = await postMcpConfirmed(
            baseUrl(),
            'shop',
            callTool('place_order', { paymentMethodCode: 'not-configured', sessionToken }, 1),
        );

        expect(refused.body.result.isError).toBe(true);
        expect(refused.body.result.content[0].text).toBe(
            'This cart has no customer yet. For a guest checkout call set_checkout_details ' +
                'with customer { emailAddress, firstName, lastName } first, or sign in as a customer.',
        );
        expect(refused.body.result.structuredContent).toEqual({ sessionToken });
    });

    it('says there is no cart on the three reads that would otherwise look like real answers', async () => {
        const noCart =
            'There is no cart for this session. Call add_to_cart first; it returns the ' +
            'sessionToken to use on later calls.';

        const cart = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 1));
        expect(cart.body.result.isError).toBeUndefined();
        expect(cart.body.result.structuredContent).toMatchObject({ order: null, message: noCart });

        const payments = await postMcp(baseUrl(), 'shop', callTool('get_eligible_payment_methods', {}, 2));
        expect(payments.body.result.isError).toBeUndefined();
        expect(payments.body.result.structuredContent).toMatchObject({ methods: [], message: noCart });

        const shipping = await postMcp(baseUrl(), 'shop', callTool('get_eligible_shipping_methods', {}, 3));
        expect(shipping.body.result.isError).toBeUndefined();
        expect(shipping.body.result.structuredContent).toMatchObject({ methods: [], message: noCart });
    });

    describe('in-process execution via McpToolExecutionService', () => {
        async function customerShopContext(): Promise<RequestContext> {
            const customer = await connection.getRepository(adminCtx, Customer).findOneOrFail({
                where: { emailAddress: customerEmail },
                relations: { user: true },
            });
            return server.app.get(RequestContextService).create({ apiType: 'shop', user: customer.user });
        }

        it('executes a tool with DI and attributes the call to the signed-in customer', async () => {
            const executionService = server.app.get(McpToolExecutionService);
            const ctx = await customerShopContext();

            const result = await executionService.executeTool(ctx, 'shop', 'search_products', {
                query: 'laptop',
            });

            expect(result.isError).toBeUndefined();
            expect(result.structuredContent).toBeDefined();
            const log = await connection.getRepository(adminCtx, McpToolCallLog).findOneOrFail({
                where: { toolName: 'search_products' },
                order: { id: 'DESC' },
            });
            expect(log.grantId).toBeNull();
            expect(log.actor).toBe(String(ctx.activeUserId));
            expect(log.actorType).toBe('customer');
        });

        it('refuses in-process execution with a mismatched RequestContext apiType', async () => {
            const executionService = server.app.get(McpToolExecutionService);

            await expect(
                executionService.executeTool(adminCtx, 'shop', 'search_products', {}),
            ).rejects.toThrow(
                'The "shop" MCP toolset requires a shop API RequestContext, but the supplied ' +
                    'context is for the "admin" API.',
            );
        });
    });

    // A signed-in customer paying for their cart, over the same HTTP transport a real client uses.
    // `place_order` is the only tool that takes a payment, and a payment can only be taken inside a
    // database transaction, which nothing outside the tool opens for it. Every other checkout tool
    // works without one, so nothing short of a test that actually pays shows that gap.
    describe('checkout', () => {
        beforeAll(async () => {
            // A handler registered in the config is not usable on its own: an enabled PaymentMethod
            // record has to point at it before an order can be paid with it.
            const createPaymentMethod = async (code: string, handlerCode: string, name: string) => {
                const created = await adminClient.query(
                    gql`
                        mutation CreateShopToolPaymentMethod($input: CreatePaymentMethodInput!) {
                            createPaymentMethod(input: $input) {
                                id
                                code
                            }
                        }
                    `,
                    {
                        input: {
                            code,
                            enabled: true,
                            handler: { code: handlerCode, arguments: [] },
                            translations: [{ languageCode: LanguageCode.en, name, description: '' }],
                        },
                    },
                );
                expect(created.createPaymentMethod.code).toBe(code);
            };
            await createPaymentMethod(PAYMENT_METHOD_CODE, testPaymentHandler.code, 'E2E payment');
            await createPaymentMethod(
                PENDING_PAYMENT_METHOD_CODE,
                pendingPaymentHandler.code,
                'E2E pending payment',
            );

            // Two tests here need a customer of their own, and the fixture seeds only one, so this
            // makes them. Passing a password also marks the new user as verified, which it has to
            // be before it can log in.
            const createCustomer = async (emailAddress: string, name: string, password: string) => {
                const createdCustomer = await adminClient.query(
                    gql`
                        mutation CreateShopToolCheckoutCustomer(
                            $input: CreateCustomerInput!
                            $password: String!
                        ) {
                            createCustomer(input: $input, password: $password) {
                                __typename
                                ... on Customer {
                                    emailAddress
                                }
                                ... on ErrorResult {
                                    errorCode
                                    message
                                }
                            }
                        }
                    `,
                    {
                        input: { emailAddress, firstName: name, lastName: 'Checkout' },
                        password,
                    },
                );
                expect(createdCustomer.createCustomer.emailAddress).toBe(emailAddress);
            };
            await createCustomer(
                PENDING_PAYMENT_CUSTOMER_EMAIL,
                'Pending',
                PENDING_PAYMENT_CUSTOMER_PASSWORD,
            );
            await createCustomer(NO_SHIPPING_CUSTOMER_EMAIL, 'NoShipping', NO_SHIPPING_CUSTOMER_PASSWORD);
            await createCustomer(COUPON_RACE_CUSTOMER_EMAIL, 'CouponRace', COUPON_RACE_CUSTOMER_PASSWORD);
        }, TEST_SETUP_TIMEOUT_MS);

        it('walks a cart through checkout and places the order', async () => {
            const accessToken = await shopAccessTokenFor(customerEmail, 'test');
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcpConfirmed(baseUrl(), 'shop', callTool(name, args, id), { token: accessToken });

            const added = await call('add_to_cart', { variantId, quantity: 1 }, 1);
            expect(added.body.result.isError).toBeUndefined();

            const address = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '451 Sansome Street',
                        city: 'San Francisco',
                        postalCode: '94111',
                        countryCode: 'US',
                    },
                },
                2,
            );
            expect(address.body.result.isError).toBeUndefined();

            const quotes = await call('get_eligible_shipping_methods', {}, 3);
            const methodId = quotes.body.result.structuredContent.methods[0]?.id;
            expect(methodId).toBeDefined();

            const chosen = await call('set_shipping_method', { methodId }, 4);
            expect(chosen.body.result.isError).toBeUndefined();

            const placed = await call('place_order', { paymentMethodCode: PAYMENT_METHOD_CODE }, 5);

            expect(placed.body.result.isError).toBeUndefined();
            expect(placed.body.result.structuredContent.status).toBe('placed');
            const placedOrder = placed.body.result.structuredContent.order;
            expect(placedOrder.state).toBe('PaymentSettled');
            expect(placedOrder.payments).toHaveLength(1);
            expect(placedOrder.payments[0]).toMatchObject({
                state: 'Settled',
                method: PAYMENT_METHOD_CODE,
            });

            const stored = await orderByCode(placedOrder.code);
            expect(stored.state).toBe('PaymentSettled');
            expect(stored.orderPlacedAt).toBeTruthy();

            // The session still points at the order that was just placed. Core's active-order
            // strategy sees that order is no longer active and clears the pointer, so these calls
            // arrive with no cart, and each one must refuse rather than start an empty cart that
            // would look to the shopper like the order they just paid for. Clearing the session's
            // stale activeOrderId is fine; what must not happen is that a call creates an Order.
            const ordersAfterCheckout = await connection.getRepository(adminCtx, Order).count();

            const orphanCoupon = await call('apply_coupon_code', { code: 'ANY-CODE' }, 6);
            expect(orphanCoupon.body.result.isError).toBe(true);
            expect(orphanCoupon.body.result.content[0].text).toMatch(/There is no active cart/);

            const orphanAddress = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '451 Sansome Street',
                        city: 'San Francisco',
                        postalCode: '94111',
                        countryCode: 'US',
                    },
                },
                7,
            );
            expect(orphanAddress.body.result.isError).toBe(true);
            expect(orphanAddress.body.result.content[0].text).toMatch(/There is no active cart/);

            const orphanPlace = await call('place_order', { paymentMethodCode: PAYMENT_METHOD_CODE }, 8);
            expect(orphanPlace.body.result.isError).toBe(true);
            expect(orphanPlace.body.result.content[0].text).toMatch(/There is no active cart/);

            expect(await connection.getRepository(adminCtx, Order).count()).toBe(ordersAfterCheckout);
        });

        // A guest checkout: no login anywhere in the sequence, the buyer is named in the same call
        // that sets the address. This test lives here rather than with the other anonymous tests
        // because the payment method it pays with is created in this block's `beforeAll`.
        it('places an order for a guest who names themselves in set_checkout_details', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcpConfirmed(baseUrl(), 'shop', callTool(name, { ...args, sessionToken }, id));

            const emptyCart = await call('get_cart', {}, 2);
            expect(emptyCart.body.result.structuredContent.order.customer).toBeNull();
            const addresses = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '451 Sansome Street',
                        city: 'San Francisco',
                        postalCode: '94111',
                        countryCode: 'US',
                    },
                    customer: {
                        emailAddress: GUEST_CHECKOUT_EMAIL,
                        firstName: 'Jane',
                        lastName: 'Doe',
                    },
                },
                3,
            );
            expect(addresses.body.result.isError).toBeUndefined();
            expect(addresses.body.result.structuredContent.order.customer).toMatchObject({
                emailAddress: GUEST_CHECKOUT_EMAIL,
                firstName: 'Jane',
                lastName: 'Doe',
            });
            const cart = await call('get_cart', {}, 4);
            expect(cart.body.result.structuredContent.order.customer).toMatchObject({
                emailAddress: GUEST_CHECKOUT_EMAIL,
            });

            const quotes = await call('get_eligible_shipping_methods', {}, 5);
            const methodId = quotes.body.result.structuredContent.methods[0]?.id;
            expect(methodId).toBeDefined();
            const chosen = await call('set_shipping_method', { methodId }, 6);
            expect(chosen.body.result.isError).toBeUndefined();

            const placed = await call('place_order', { paymentMethodCode: PAYMENT_METHOD_CODE }, 7);

            expect(placed.body.result.isError).toBeUndefined();
            expect(placed.body.result.structuredContent.status).toBe('placed');
            const placedOrder = placed.body.result.structuredContent.order;
            expect(placedOrder.customer.emailAddress).toBe(GUEST_CHECKOUT_EMAIL);

            const stored = await connection.getRepository(adminCtx, Order).findOneOrFail({
                where: { code: placedOrder.code as string },
                relations: { customer: { user: true } },
            });
            expect(stored.orderPlacedAt).toBeTruthy();
            expect(stored.customer?.emailAddress).toBe(GUEST_CHECKOUT_EMAIL);
            // A guest gets a Customer record but no User, so there is nothing to log in with.
            expect(stored.customer?.user).toBeNull();

            // The storefront's own checkout saves a new customer's checkout address to their
            // address book, so this one does too.
            const buyer = await connection.getRepository(adminCtx, Customer).findOneOrFail({
                where: { id: stored.customer?.id },
                relations: { addresses: true },
            });
            expect(buyer.addresses).toHaveLength(1);
            expect(buyer.addresses[0]).toMatchObject({
                streetLine1: '451 Sansome Street',
                city: 'San Francisco',
                postalCode: '94111',
                defaultShippingAddress: true,
                defaultBillingAddress: true,
            });

            // The session let go of the order it just paid for, so the next add_to_cart starts a
            // fresh cart rather than reopening the placed one.
            const restarted = await call('add_to_cart', { variantId, quantity: 1 }, 8);
            expect(restarted.body.result.isError).toBeUndefined();
            expect(restarted.body.result.structuredContent.order.code).not.toBe(placedOrder.code);
            expect(restarted.body.result.structuredContent.order.totalQuantity).toBe(1);
        });

        describe('customer details of a guest checkout', () => {
            const emailAddress = 'mcp-returning-guest@e2e.example.com';
            const buyer = { emailAddress, firstName: 'Jane', lastName: 'Doe' };
            let sessionToken: string;
            let orderCode: string;
            let customerId: string;

            const call = (name: string, args: Record<string, unknown> = {}) =>
                postMcp(baseUrl(), 'shop', callTool(name, { ...args, sessionToken }));

            // The storefront session of the same cart
            async function activeOrderCustomer() {
                const response = await fetch(`${baseUrl()}/shop-api`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        Authorization: `Bearer ${sessionToken}`,
                        [SALES_CHANNEL_TOKEN_HEADER]: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                    },
                    body: JSON.stringify({
                        query: `query {
                            activeOrder { code customer { emailAddress firstName lastName phoneNumber } }
                        }`,
                    }),
                });
                const { data } = (await response.json()) as { data: { activeOrder: any } };
                expect(data.activeOrder.code).toBe(orderCode);
                return data.activeOrder.customer;
            }

            beforeAll(async () => {
                const cart = await anonymousCart();
                sessionToken = cart.sessionToken;
                orderCode = cart.order.code;
            });

            it('set_checkout_details stores the entered details for the tools and activeOrder', async () => {
                const set = await call('set_checkout_details', { customer: buyer });

                expect(set.body.result.isError).toBeUndefined();
                expect(set.body.result.structuredContent.order.customer).toMatchObject(buyer);
                expect(await activeOrderCustomer()).toEqual({ ...buyer, phoneNumber: null });
            });

            it('the shop tools return the entered details of a customer with more stored data', async () => {
                const { customers } = await adminClient.query(
                    gql`
                        query McpGuestCustomer($emailAddress: String!) {
                            customers(options: { filter: { emailAddress: { eq: $emailAddress } } }) {
                                items {
                                    id
                                }
                            }
                        }
                    `,
                    { emailAddress },
                );
                customerId = customers.items[0].id;
                const { updateCustomer } = await adminClient.query(
                    gql`
                        mutation McpUpdateGuestCustomer($input: UpdateCustomerInput!) {
                            updateCustomer(input: $input) {
                                ... on Customer {
                                    firstName
                                    phoneNumber
                                }
                            }
                        }
                    `,
                    { input: { id: customerId, firstName: 'Stored', phoneNumber: '555555' } },
                );
                expect(updateCustomer).toEqual({ firstName: 'Stored', phoneNumber: '555555' });

                const results = [
                    await call('get_cart'),
                    await call('add_to_cart', { variantId, quantity: 1 }),
                    await call('set_checkout_details', { shippingAddress: UK_ADDRESS }),
                    await postMcp(baseUrl(), 'shop', callTool('get_order', { code: orderCode })),
                ];
                for (const { body } of results) {
                    expect(body.result.structuredContent.order.code).toBe(orderCode);
                    expect(body.result.structuredContent.order.customer).toMatchObject(buyer);
                }
                expect(await activeOrderCustomer()).toEqual({ ...buyer, phoneNumber: null });
            });

            it('the admin get_order tool returns the customer record', async () => {
                const { access_token: token } = await runAuthorizationCodeFlow({
                    baseUrl: baseUrl(),
                    issuer: getIssuer(),
                    superAdminToken: adminClient.getAuthToken(),
                    salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                });
                const response = await postMcp(
                    baseUrl(),
                    'admin',
                    callTool('get_order', { code: orderCode }),
                    { token },
                );
                expect(response.body.result.structuredContent.order.customer).toMatchObject({
                    emailAddress,
                    firstName: 'Stored',
                });
            });

            it('the shop tools return no customer to a guest if no details were entered', async () => {
                const { createCustomer: otherCustomer } = await adminClient.query(
                    gql`
                        mutation McpOtherCustomer($input: CreateCustomerInput!) {
                            createCustomer(input: $input) {
                                ... on Customer {
                                    id
                                }
                            }
                        }
                    `,
                    {
                        input: {
                            emailAddress: 'mcp-other-customer@e2e.example.com',
                            firstName: 'Other',
                            lastName: 'Customer',
                        },
                    },
                );
                const order = await adminClient.query(
                    gql`
                        query McpGuestOrder($code: String!) {
                            orders(options: { filter: { code: { eq: $code } } }) {
                                items {
                                    id
                                }
                            }
                        }
                    `,
                    { code: orderCode },
                );
                const { setOrderCustomer } = await adminClient.query(
                    gql`
                        mutation McpSetOrderCustomer($input: SetOrderCustomerInput!) {
                            setOrderCustomer(input: $input) {
                                customer {
                                    id
                                }
                            }
                        }
                    `,
                    {
                        input: { orderId: order.orders.items[0].id, customerId: otherCustomer.id },
                    },
                );
                expect(setOrderCustomer.customer.id).toBe(otherCustomer.id);

                const cart = await call('get_cart');
                expect(cart.body.result.structuredContent.order.code).toBe(orderCode);
                expect(cart.body.result.structuredContent.order.customer).toBeNull();
                expect(await activeOrderCustomer()).toBeNull();
            });
        });

        // This test uses the customer created for it on purpose. It leaves an order sitting in
        // `ArrangingPayment`, and `OrderService.findByCustomerId` only leaves out `Draft` orders, so
        // an unplaced order on the shared customer would show up in the `list_my_orders` test below
        // and break its expectation that the first listed order has an `orderPlacedAt`.
        it('answers awaiting_payment when the payment leaves the order unplaced', async () => {
            const accessToken = await shopAccessTokenFor(
                PENDING_PAYMENT_CUSTOMER_EMAIL,
                PENDING_PAYMENT_CUSTOMER_PASSWORD,
            );
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcpConfirmed(baseUrl(), 'shop', callTool(name, args, id), { token: accessToken });

            const added = await call('add_to_cart', { variantId, quantity: 1 }, 1);
            expect(added.body.result.isError).toBeUndefined();

            const address = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '451 Sansome Street',
                        city: 'San Francisco',
                        postalCode: '94111',
                        countryCode: 'US',
                    },
                },
                2,
            );
            expect(address.body.result.isError).toBeUndefined();

            const quotes = await call('get_eligible_shipping_methods', {}, 3);
            const methodId = quotes.body.result.structuredContent.methods[0]?.id;
            expect(methodId).toBeDefined();

            const chosen = await call('set_shipping_method', { methodId }, 4);
            expect(chosen.body.result.isError).toBeUndefined();

            const placed = await call('place_order', { paymentMethodCode: PENDING_PAYMENT_METHOD_CODE }, 5);

            expect(placed.body.result.isError).toBeUndefined();
            const answer = placed.body.result.structuredContent;
            expect(answer.status).toBe('awaiting_payment');
            expect(answer.message).toContain('not placed yet');
            expect(answer.message).toContain('ArrangingPayment');
            expect(answer.order.state).toBe('ArrangingPayment');
            expect(answer.order.orderPlacedAt).toBeNull();
            expect(answer.order.payments).toHaveLength(1);
            expect(answer.order.payments[0]).toMatchObject({
                state: 'Settled',
                amount: 1,
                method: PENDING_PAYMENT_METHOD_CODE,
                transactionId: 'e2e-pending-1',
                publicMetadata: { redirectUrl: 'https://pay.example.com/e2e-pending-1' },
            });
            // Whatever the handler kept outside the `public` key stays with the provider.
            expect(JSON.stringify(placed.body)).not.toContain('provider-only');

            const cart = await call('get_cart', {}, 6);
            expect(cart.body.result.isError).toBeUndefined();
            const cartOrder = cart.body.result.structuredContent.order;
            expect(cartOrder.state).toBe('ArrangingPayment');
            expect(cartOrder.payments).toHaveLength(1);
            expect(cartOrder.payments[0]).toMatchObject({
                state: 'Settled',
                publicMetadata: { redirectUrl: 'https://pay.example.com/e2e-pending-1' },
                // The cart's payments carry the same keys as every other order's, refunds included.
                refunds: [],
            });

            const stored = await orderByCode(answer.order.code);
            expect(stored.state).toBe('ArrangingPayment');
            expect(stored.orderPlacedAt).toBeFalsy();
        });

        // Acts on the order the test above left waiting for payment. A fresh authorization flow
        // starts a session with no cart of its own, and core then falls back to the customer's
        // active order, which is that one.
        it('refuses coupon and address changes once the order is waiting for payment', async () => {
            const accessToken = await shopAccessTokenFor(
                PENDING_PAYMENT_CUSTOMER_EMAIL,
                PENDING_PAYMENT_CUSTOMER_PASSWORD,
            );
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), { token: accessToken });

            const cart = await call('get_cart', {}, 1);
            expect(cart.body.result.isError).toBeUndefined();
            const waitingForPayment = cart.body.result.structuredContent.order;
            expect(waitingForPayment.state).toBe('ArrangingPayment');

            const applied = await call('apply_coupon_code', { code: 'ANY-CODE' }, 2);
            const removed = await call('remove_coupon_code', { code: 'ANY-CODE' }, 3);
            const address = await call('set_checkout_details', { shippingAddress: UK_ADDRESS }, 4);

            const cartClosedMessage = 'Order contents may only be modified when in the "AddingItems" state';
            for (const refusal of [applied, removed, address]) {
                expect(refusal.body.result.isError).toBe(true);
                expect(refusal.body.result.structuredContent.errorCode).toBe('ORDER_MODIFICATION_ERROR');
                // The text content is the error result as JSON, so the quotes around the state name
                // are escaped inside it.
                expect(refusal.body.result.content[0].text).toContain(JSON.stringify(cartClosedMessage));
            }

            // Proves nothing was written, not only that an error came back. The stored address is
            // still the US one the order was checked out with, not the UK one just sent.
            const untouched = await orderByCode(waitingForPayment.code);
            expect(untouched.couponCodes).toEqual([]);
            expect(untouched.totalWithTax).toBe(waitingForPayment.totalWithTax);
            expect(untouched.shippingAddress.countryCode).toBe('US');
        });

        // Like the test above, this one uses a customer created for it. It leaves a cart sitting in
        // `AddingItems`, and `OrderService.findByCustomerId` only leaves out `Draft` orders, so an
        // unplaced order on the shared customer would show up in the `list_my_orders` test further
        // down and break its expectation that the first listed order has an `orderPlacedAt`.
        it('place_order without a shipping method answers a translated refusal', async () => {
            const accessToken = await shopAccessTokenFor(
                NO_SHIPPING_CUSTOMER_EMAIL,
                NO_SHIPPING_CUSTOMER_PASSWORD,
            );
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcpConfirmed(baseUrl(), 'shop', callTool(name, args, id), { token: accessToken });

            const added = await call('add_to_cart', { variantId, quantity: 1 }, 1);
            expect(added.body.result.isError).toBeUndefined();

            const address = await call('set_checkout_details', { shippingAddress: UK_ADDRESS }, 2);
            expect(address.body.result.isError).toBeUndefined();

            const placed = await call('place_order', { paymentMethodCode: PAYMENT_METHOD_CODE }, 3);

            expect(placed.body.result.isError).toBe(true);
            const failure = placed.body.result.structuredContent;
            expect(failure.errorCode).toBe('ORDER_STATE_TRANSITION_ERROR');
            expect(failure.message).toBe('Cannot transition Order from "AddingItems" to "ArrangingPayment"');
            // Core builds this nested field with ctx.translate, so it only reads as a sentence when
            // the context the OAuth flow built carries the request's translate function.
            expect(failure.transitionError).toBe(
                'Cannot transition Order to the "ArrangingPayment" state without a ShippingMethod',
            );
        });

        // OSS-1828: the coupons are checked when the Order moves to ArrangingPayment, and the
        // customer pays the price of that move. place_order takes the payment in the same call, so it
        // must not charge a total the shopper never saw.
        it('place_order charges nothing when the move removes a coupon claimed by another order', async () => {
            const RACE_COUPON = 'MCP-E2E-LIMIT-1';
            const promotion = await adminClient.query(
                gql`
                    mutation CreateLimitedCouponPromotion($input: CreatePromotionInput!) {
                        createPromotion(input: $input) {
                            ... on Promotion {
                                couponCode
                            }
                        }
                    }
                `,
                {
                    input: {
                        enabled: true,
                        couponCode: RACE_COUPON,
                        usageLimit: 1,
                        conditions: [],
                        actions: [
                            {
                                code: 'order_percentage_discount',
                                arguments: [{ name: 'discount', value: '50' }],
                            },
                        ],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'MCP e2e limited coupon',
                                description: '',
                            },
                        ],
                    },
                },
            );
            expect(promotion.createPromotion.couponCode).toBe(RACE_COUPON);

            const accessToken = await shopAccessTokenFor(
                COUPON_RACE_CUSTOMER_EMAIL,
                COUPON_RACE_CUSTOMER_PASSWORD,
            );
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcpConfirmed(baseUrl(), 'shop', callTool(name, args, id), { token: accessToken });
            expect(
                (await call('add_to_cart', { variantId, quantity: 1 }, 1)).body.result.isError,
            ).toBeUndefined();
            const applied = await call('apply_coupon_code', { code: RACE_COUPON }, 2);
            expect(applied.body.result.isError).toBeUndefined();
            expect(
                (await call('set_checkout_details', { shippingAddress: UK_ADDRESS }, 3)).body.result.isError,
            ).toBeUndefined();
            const quotes = await call('get_eligible_shipping_methods', {}, 4);
            const methodId = quotes.body.result.structuredContent.methods[0]?.id;
            expect((await call('set_shipping_method', { methodId }, 5)).body.result.isError).toBeUndefined();
            const confirmed = (await call('get_cart', {}, 6)).body.result.structuredContent.order;
            expect(confirmed.couponCodes).toEqual([RACE_COUPON]);

            // Another shopper reaches ArrangingPayment with the coupon first, and so claims it
            const rival = new SimpleGraphQLClient(
                config,
                `http://localhost:${config.apiOptions.port}/${config.apiOptions.shopApiPath as string}`,
            );
            await rival.asAnonymousUser();
            await rival.query(
                gql`
                    mutation RivalAdd($id: ID!) {
                        addItemToOrder(productVariantId: $id, quantity: 1) {
                            __typename
                        }
                    }
                `,
                { id: variantId },
            );
            await rival.query(
                gql`
                    mutation RivalCheckout($code: String!, $address: CreateAddressInput!) {
                        applyCouponCode(couponCode: $code) {
                            __typename
                        }
                        setOrderShippingAddress(input: $address) {
                            __typename
                        }
                        setCustomerForOrder(
                            input: {
                                emailAddress: "mcp-rival@e2e.example.com"
                                firstName: "R"
                                lastName: "R"
                            }
                        ) {
                            __typename
                        }
                    }
                `,
                { code: RACE_COUPON, address: UK_ADDRESS },
            );
            const { eligibleShippingMethods } = await rival.query(gql`
                query RivalShipping {
                    eligibleShippingMethods {
                        id
                    }
                }
            `);
            await rival.query(
                gql`
                    mutation RivalShippingMethod($shippingMethods: [ShippingMethodSelectionInput!]!) {
                        setOrderShippingMethod(shippingMethods: $shippingMethods) {
                            __typename
                        }
                    }
                `,
                { shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }] },
            );
            const rivalMove = await rival.query(gql`
                mutation RivalMove {
                    transitionOrderToState(state: "ArrangingPayment") {
                        ... on Order {
                            couponCodes
                        }
                    }
                }
            `);
            expect(rivalMove.transitionOrderToState.couponCodes).toEqual([RACE_COUPON]);

            const placed = await call('place_order', { paymentMethodCode: PAYMENT_METHOD_CODE }, 7);

            expect(placed.body.result.isError).toBe(true);
            const failure = placed.body.result.structuredContent;
            expect(failure.errorCode).toBe('PRICE_CHANGED_AT_CHECKOUT_ERROR');
            expect(failure.removedCouponCodes).toEqual([RACE_COUPON]);
            expect(failure.previousTotalWithTax).toBe(confirmed.totalWithTax);
            expect(failure.newTotalWithTax).toBeGreaterThan(confirmed.totalWithTax);
            // Nothing was paid, and the cart is open again at the new total
            const after = (await call('get_cart', {}, 8)).body.result.structuredContent.order;
            expect(after.state).toBe('AddingItems');
            expect(after.couponCodes).toEqual([]);
            expect(after.totalWithTax).toBe(failure.newTotalWithTax);
            expect(after.payments ?? []).toEqual([]);
        });
    });

    // The cart tools are Permission.Public, so they run on a plain anonymous session threaded
    // through the `vendure-auth-token` header. That gives each test its own cart, with no OAuth
    // flow and no shared state. The two customer reads need Permission.Authenticated, so they use
    // a real grant.
    describe('cart editing, coupons and customer reads', () => {
        const COUPON_CODE = 'MCP-E2E-10';
        const COUPON_PERCENTAGE = 10;
        let readsAccessToken: string;
        let customerOrderCodes: string[];

        beforeAll(async () => {
            const promotion = await adminClient.query(
                gql`
                    mutation CreateCouponPromotion($input: CreatePromotionInput!) {
                        createPromotion(input: $input) {
                            __typename
                            ... on Promotion {
                                couponCode
                            }
                            ... on ErrorResult {
                                errorCode
                                message
                            }
                        }
                    }
                `,
                {
                    input: {
                        enabled: true,
                        couponCode: COUPON_CODE,
                        // No conditions: entering the coupon is the only thing that applies it,
                        // which is what the two coupon tools are being tested on.
                        conditions: [],
                        actions: [
                            {
                                code: 'order_percentage_discount',
                                arguments: [{ name: 'discount', value: String(COUPON_PERCENTAGE) }],
                            },
                        ],
                        translations: [
                            { languageCode: LanguageCode.en, name: 'MCP e2e coupon', description: '' },
                        ],
                    },
                },
            );
            expect(promotion.createPromotion.couponCode).toBe(COUPON_CODE);

            // A session on the default channel, because the second channel the shared `shopClient`
            // is pinned to has already been removed by the channel-deletion test above.
            readsAccessToken = await shopAccessTokenFor(customerEmail, 'test');

            // What this customer's orders are, read from the admin side. Taking the expected set
            // from here rather than from the checkout test above means this does not depend on
            // which order that test placed, only that it placed one.
            const orders = await adminClient.query(
                gql`
                    query CustomerOrdersForMcpReads($emailAddress: String!) {
                        customers(options: { filter: { emailAddress: { eq: $emailAddress } } }) {
                            items {
                                orders(options: { take: 100 }) {
                                    items {
                                        code
                                    }
                                }
                            }
                        }
                    }
                `,
                { emailAddress: customerEmail },
            );
            customerOrderCodes = (orders.customers.items[0]?.orders.items as Array<{ code: string }>).map(
                order => order.code,
            );
        }, TEST_SETUP_TIMEOUT_MS);

        it('update_cart_line changes the quantity of an existing line', async () => {
            const { sessionToken, lineId } = await anonymousCart(1);

            const updated = await postMcp(
                baseUrl(),
                'shop',
                callTool('update_cart_line', { orderLineId: lineId, quantity: 4 }, 2),
                { headers: { [AUTH_TOKEN_HEADER]: sessionToken } },
            );

            expect(updated.body.result.isError).toBeUndefined();
            const order = updated.body.result.structuredContent.order;
            expect(order.totalQuantity).toBe(4);
            expect(order.lines).toHaveLength(1);
            expect(order.lines[0].quantity).toBe(4);

            // A second request, which re-reads the cart from the database, sees the same quantity —
            // so the change was written, not just reflected back from the request that made it.
            const reread = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 3), {
                headers: { [AUTH_TOKEN_HEADER]: sessionToken },
            });
            expect(reread.body.result.structuredContent.order.lines[0].quantity).toBe(4);
        });

        it('translates into the language of the Accept-Language header', async () => {
            const { sessionToken } = await anonymousCart();

            const failed = await postMcp(
                baseUrl(),
                'shop',
                callTool('update_cart_line', { orderLineId: 999999, quantity: 2 }, 2),
                {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken, 'Accept-Language': 'de' },
                },
            );

            expect(failed.body.result.isError).toBe(true);
            // Only a distinctive word is pinned, because the German sentence in core carries a
            // typo that a later release may correct.
            expect(failed.body.result.content[0].text).toMatch(/Bestellung/);
            expect(failed.body.result.content[0].text).toContain('999999');
        });

        it('remove_from_cart deletes the line and empties the cart', async () => {
            const { sessionToken, lineId } = await anonymousCart(2);

            const removed = await postMcp(
                baseUrl(),
                'shop',
                callTool('remove_from_cart', { orderLineId: lineId }, 2),
                { headers: { [AUTH_TOKEN_HEADER]: sessionToken } },
            );

            expect(removed.body.result.isError).toBeUndefined();
            const order = removed.body.result.structuredContent.order;
            expect(order.lines).toEqual([]);
            expect(order.totalQuantity).toBe(0);

            const reread = await postMcp(baseUrl(), 'shop', callTool('get_cart', {}, 3), {
                headers: { [AUTH_TOKEN_HEADER]: sessionToken },
            });
            expect(reread.body.result.structuredContent.order.lines).toEqual([]);
        });

        it('set_checkout_details with only billingAddress writes it, leaving the shipping address alone', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });

            const shipping = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '1 Shipping Way',
                        city: 'Portland',
                        postalCode: '97201',
                        countryCode: 'US',
                    },
                },
                2,
            );
            expect(shipping.body.result.isError).toBeUndefined();

            const billing = await call(
                'set_checkout_details',
                {
                    billingAddress: {
                        fullName: 'Billing Person',
                        streetLine1: '2 Billing Road',
                        city: 'Seattle',
                        postalCode: '98101',
                        countryCode: 'US',
                    },
                },
                3,
            );

            expect(billing.body.result.isError).toBeUndefined();
            // Both core address setters return a plain Order rather than an error union, so the tool
            // wraps it as `{ order }` with no `result` branch — different from the cart tools above.
            expect(billing.body.result.structuredContent.result).toBeUndefined();
            const order = await orderByCode(billing.body.result.structuredContent.order.code);
            expect(order.billingAddress).toMatchObject({
                fullName: 'Billing Person',
                streetLine1: '2 Billing Road',
                city: 'Seattle',
                postalCode: '98101',
                countryCode: 'US',
            });
            expect(order.shippingAddress.streetLine1).toBe('1 Shipping Way');
        });

        it('set_checkout_details copies the shipping address into billing on billingSameAsShipping', async () => {
            const { sessionToken, order: cart } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });

            // A fresh cart has no shipping address to copy, so the flag alone is refused and nothing
            // is written.
            const nothingToCopy = await call('set_checkout_details', { billingSameAsShipping: true }, 2);
            expect(nothingToCopy.body.result.isError).toBe(true);
            expect(nothingToCopy.body.result.content[0].text).toMatch(/needs a shipping address/);

            const together = await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        fullName: 'Same Person',
                        streetLine1: '3 Copy Street',
                        city: 'Denver',
                        countryCode: 'US',
                        defaultShippingAddress: true,
                    },
                    billingSameAsShipping: true,
                },
                3,
            );
            expect(together.body.result.isError).toBeUndefined();
            let stored = await orderByCode(cart.code);
            expect(stored.billingAddress).toMatchObject({
                fullName: 'Same Person',
                streetLine1: '3 Copy Street',
                city: 'Denver',
                countryCode: 'US',
            });
            // The address-book flag describes the customer's saved addresses, not an order, so it
            // is not carried into the billing copy.
            expect('defaultShippingAddress' in stored.billingAddress).toBe(false);

            // With a shipping address already on the cart, the flag alone copies that one.
            const later = await call(
                'set_checkout_details',
                { shippingAddress: { streetLine1: '4 Later Lane', city: 'Boise', countryCode: 'US' } },
                4,
            );
            expect(later.body.result.isError).toBeUndefined();
            const copied = await call('set_checkout_details', { billingSameAsShipping: true }, 5);
            expect(copied.body.result.isError).toBeUndefined();
            stored = await orderByCode(cart.code);
            expect(stored.billingAddress.streetLine1).toBe('4 Later Lane');
        });

        it('set_checkout_details refuses an empty call and a billing address paired with the copy flag', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool('set_checkout_details', args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });

            const empty = await call({}, 2);
            expect(empty.body.result.isError).toBe(true);
            expect(empty.body.result.content[0].text).toMatch(
                /Pass shippingAddress, billingAddress, billingSameAsShipping: true, or customer/,
            );

            const conflicting = await call(
                {
                    billingAddress: { streetLine1: '2 Billing Road', countryCode: 'US' },
                    billingSameAsShipping: true,
                },
                3,
            );
            expect(conflicting.body.result.isError).toBe(true);
            expect(conflicting.body.result.content[0].text).toMatch(/cannot both be given/);
        });

        it('set_checkout_details refuses a customer from a caller who is already signed in', async () => {
            const refused = await postMcp(
                baseUrl(),
                'shop',
                callTool(
                    'set_checkout_details',
                    {
                        shippingAddress: { streetLine1: '1 Shipping Way', countryCode: 'US' },
                        customer: {
                            emailAddress: 'someone.else@e2e.example.com',
                            firstName: 'Someone',
                            lastName: 'Else',
                        },
                    },
                    2,
                ),
                { token: readsAccessToken },
            );

            // The order already belongs to the customer behind the grant. Taking a second identity
            // here would either overwrite that customer's details or move the order to someone else.
            expect(refused.body.result.isError).toBe(true);
            expect(refused.body.result.content[0].text).toBe(
                'This call is signed in as a customer; omit customer.',
            );
        });

        it('set_checkout_details refuses a guest whose email already has an account, and writes no address', async () => {
            const { sessionToken, order: cart } = await anonymousCart();

            const refused = await postMcp(
                baseUrl(),
                'shop',
                callTool(
                    'set_checkout_details',
                    {
                        shippingAddress: {
                            streetLine1: '1 Shipping Way',
                            city: 'Portland',
                            countryCode: 'US',
                        },
                        customer: {
                            emailAddress: customerEmail,
                            firstName: 'Someone',
                            lastName: 'Else',
                        },
                    },
                    2,
                ),
                { headers: { [AUTH_TOKEN_HEADER]: sessionToken } },
            );

            expect(refused.body.result.isError).toBe(true);
            expect(refused.body.result.structuredContent.errorCode).toBe('EMAIL_ADDRESS_CONFLICT_ERROR');
            // A returned error result leaves the transaction committed as it stands, so the buyer
            // has to be named before any address is written. Nothing was.
            const stored = await connection.getRepository(adminCtx, Order).findOneOrFail({
                where: { code: cart.code as string },
                relations: { customer: true },
            });
            expect(stored.shippingAddress?.streetLine1).toBeUndefined();
            expect(stored.customer).toBeNull();
        });

        // #2649 — a shipping method can offer several priced options
        it('set_shipping_method chooses one of the options listed by get_eligible_shipping_methods', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });
            await call(
                'set_checkout_details',
                {
                    shippingAddress: {
                        streetLine1: '451 Sansome Street',
                        city: 'San Francisco',
                        postalCode: '94111',
                        countryCode: 'US',
                    },
                },
                2,
            );

            const quotes = await call('get_eligible_shipping_methods', {}, 3);
            const carrier = quotes.body.result.structuredContent.methods.find(
                (method: any) => method.code === CARRIER_SHIPPING_METHOD_CODE,
            );
            expect(carrier.options).toEqual([
                expect.objectContaining({
                    code: 'ground',
                    name: 'Ground',
                    price: 5000,
                    priceDecimal: '50.00',
                }),
                expect.objectContaining({
                    code: 'next-day',
                    name: 'Next day',
                    price: 9000,
                    priceDecimal: '90.00',
                }),
            ]);

            const chosen = await call(
                'set_shipping_method',
                { methodId: carrier.id, optionCode: 'next-day' },
                4,
            );
            expect(chosen.body.result.isError).toBeUndefined();
            expect(chosen.body.result.structuredContent.order.shippingLines).toEqual([
                expect.objectContaining({
                    shippingMethodId: carrier.id,
                    shippingOptionCode: 'next-day',
                    shippingOptionName: 'Next day',
                    priceWithTax: 9000,
                }),
            ]);

            const unknown = await call(
                'set_shipping_method',
                { methodId: carrier.id, optionCode: 'teleport' },
                5,
            );
            expect(unknown.body.result.isError).toBe(true);
            expect(unknown.body.result.structuredContent.errorCode).toBe('INELIGIBLE_SHIPPING_METHOD_ERROR');
        });

        // #2649 — keeping the ShippingMethod but falling back to another of its options is a change too
        it('set_checkout_details reports shippingMethodChanged when the new address withdraws the chosen option', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });
            const usAddress = {
                streetLine1: '451 Sansome Street',
                city: 'San Francisco',
                postalCode: '94111',
                countryCode: 'US',
            };
            await call('set_checkout_details', { shippingAddress: usAddress }, 2);
            const quotes = await call('get_eligible_shipping_methods', {}, 3);
            const carrier = quotes.body.result.structuredContent.methods.find(
                (method: any) => method.code === CARRIER_SHIPPING_METHOD_CODE,
            );
            await call('set_shipping_method', { methodId: carrier.id, optionCode: 'next-day' }, 4);

            const moved = await call(
                'set_checkout_details',
                { shippingAddress: { ...usAddress, city: REMOTE_CITY } },
                5,
            );

            expect(moved.body.result.isError).toBeUndefined();
            expect(moved.body.result.structuredContent.shippingMethodChanged).toBe(true);
            expect(moved.body.result.structuredContent.message).toMatch(/replaced it with the cheapest/);
            expect(moved.body.result.structuredContent.order.shippingLines).toEqual([
                expect.objectContaining({ shippingMethodId: carrier.id, shippingOptionCode: 'ground' }),
            ]);
        });

        it('set_checkout_details reports shippingMethodChanged when the new address makes the store swap the method', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });
            const usAddress = {
                streetLine1: '451 Sansome Street',
                city: 'San Francisco',
                postalCode: '94111',
                countryCode: 'US',
            };

            const first = await call('set_checkout_details', { shippingAddress: usAddress }, 2);
            expect(first.body.result.isError).toBeUndefined();
            expect(first.body.result.structuredContent.shippingMethodChanged).toBeUndefined();

            const quotes = await call('get_eligible_shipping_methods', {}, 3);
            const usOnly = quotes.body.result.structuredContent.methods.find(
                (method: any) => method.code === US_ONLY_SHIPPING_METHOD_CODE,
            );
            expect(usOnly).toBeDefined();
            const chosen = await call('set_shipping_method', { methodId: usOnly.id }, 4);
            expect(chosen.body.result.isError).toBeUndefined();

            // Another US address keeps the method, and the response says nothing about a removal.
            const moved = await call(
                'set_checkout_details',
                { shippingAddress: { ...usAddress, streetLine1: '1 Market Street' } },
                5,
            );
            expect(moved.body.result.isError).toBeUndefined();
            expect(moved.body.result.structuredContent.shippingMethodChanged).toBeUndefined();
            const keptLines = moved.body.result.structuredContent.order.shippingLines;
            expect(keptLines).toHaveLength(1);
            expect(String(keptLines[0].shippingMethodId)).toBe(String(usOnly.id));

            // A UK address makes the US-only method ineligible. The default channel has other
            // methods that ship anywhere, so core swaps the shipping line to the cheapest of them
            // while it reprices the cart. The tool has to say so rather than answer with a bare order.
            const abroad = await call('set_checkout_details', { shippingAddress: UK_ADDRESS }, 6);
            expect(abroad.body.result.isError).toBeUndefined();
            expect(abroad.body.result.structuredContent.shippingMethodChanged).toBe(true);
            expect(abroad.body.result.structuredContent.message).toMatch(/replaced it with the cheapest/);
            const swappedLines = abroad.body.result.structuredContent.order.shippingLines;
            expect(swappedLines).toHaveLength(1);
            expect(String(swappedLines[0].shippingMethodId)).not.toBe(String(usOnly.id));
        });

        it('set_checkout_details writes a public address custom field the shopper can read back', async () => {
            const { sessionToken } = await anonymousCart();
            const written = await postMcp(
                baseUrl(),
                'shop',
                callTool(
                    'set_checkout_details',
                    {
                        shippingAddress: {
                            ...CUSTOM_FIELD_ADDRESS,
                            customFields: { deliveryNote: 'Leave with the neighbour' },
                        },
                    },
                    2,
                ),
                { headers: { [AUTH_TOKEN_HEADER]: sessionToken } },
            );
            expect(written.body.result.isError).toBeUndefined();

            // Read back over the Shop API to prove the value reached the shopper's order, not just the tool's reply.
            const shopApi = new SimpleGraphQLClient(
                config,
                `http://localhost:${config.apiOptions.port}/${config.apiOptions.shopApiPath as string}`,
            );
            shopApi.setAuthToken(sessionToken);
            const { activeOrder } = await shopApi.query(gql`
                query ActiveOrderShippingCustomFields {
                    activeOrder {
                        shippingAddress {
                            customFields {
                                deliveryNote
                            }
                        }
                    }
                }
            `);
            expect(activeOrder.shippingAddress.customFields.deliveryNote).toBe('Leave with the neighbour');
        });

        it('apply_coupon_code discounts the cart and remove_coupon_code puts the price back', async () => {
            const { sessionToken } = await anonymousCart();
            const call = (name: string, args: Record<string, unknown>, id: number) =>
                postMcp(baseUrl(), 'shop', callTool(name, args, id), {
                    headers: { [AUTH_TOKEN_HEADER]: sessionToken },
                });

            const before = await call('get_cart', {}, 2);
            const fullTotal = before.body.result.structuredContent.order.totalWithTax as number;
            expect(fullTotal).toBeGreaterThan(0);

            const applied = await call('apply_coupon_code', { code: COUPON_CODE }, 3);
            expect(applied.body.result.isError).toBeUndefined();
            // The discount has to reach the price, not merely be recorded: a coupon the pricing
            // engine ignored would leave the total untouched.
            const appliedOrder = applied.body.result.structuredContent.order;
            expect(appliedOrder.totalWithTax as number).toBeLessThan(fullTotal);
            // Without these two keys the agent cannot tell a coupon that reduced the price from
            // one Vendure merely accepted.
            expect(appliedOrder.couponCodes).toEqual([COUPON_CODE]);
            expect(appliedOrder.discounts).toHaveLength(1);
            expect(appliedOrder.discounts[0].description).toBe('MCP e2e coupon');
            expect(appliedOrder.discounts[0].amountWithTax).toBeLessThan(0);
            expect(typeof appliedOrder.discounts[0].amountWithTaxDecimal).toBe('string');

            const removed = await call('remove_coupon_code', { code: COUPON_CODE }, 4);
            expect(removed.body.result.isError).toBeUndefined();
            const removedOrder = removed.body.result.structuredContent.order;
            expect(removedOrder.totalWithTax).toBe(fullTotal);
            expect(removedOrder.couponCodes).toEqual([]);
            expect(removedOrder.discounts).toEqual([]);
        });

        it('apply_coupon_code hands back Vendure error result for a code that does not exist', async () => {
            const { sessionToken } = await anonymousCart();

            const applied = await postMcp(
                baseUrl(),
                'shop',
                callTool('apply_coupon_code', { code: 'NO-SUCH-COUPON' }, 2),
                { headers: { [AUTH_TOKEN_HEADER]: sessionToken } },
            );

            // A Vendure error result is reported as a failed call, with the error object as the structured
            // content, so the model reads Vendure's own error code and reacts to it.
            expect(applied.body.result.isError).toBe(true);
            expect(applied.body.result.structuredContent.order).toBeUndefined();
            expect(applied.body.result.structuredContent).toMatchObject({
                errorCode: 'COUPON_CODE_INVALID_ERROR',
            });
        });

        it('get_my_account returns the signed-in customer behind the grant', async () => {
            const response = await postMcp(baseUrl(), 'shop', callTool('get_my_account', {}, 1), {
                token: readsAccessToken,
            });

            expect(response.body.result.isError).toBeUndefined();
            const customer = response.body.result.structuredContent.customer;
            expect(customer).not.toBeNull();
            expect(customer.emailAddress).toBe(customerEmail);
        });

        it('get_my_account is not callable without a grant', async () => {
            // Permission.Authenticated, so an anonymous session must not see it at all: it is
            // filtered out of the exposed set, and the SDK then rejects the unknown name.
            const listed = await postMcp(baseUrl(), 'shop', rpc('tools/list', {}, 1));
            const names = (listed.body.result.tools as Array<{ name: string }>).map(tool => tool.name);
            expect(names).not.toContain('get_my_account');
            expect(names).not.toContain('list_my_orders');
            expect(names).toContain('list_collections');

            const denied = await postMcp(baseUrl(), 'shop', callTool('get_my_account', {}, 2));
            expect(denied.body.error).toBeDefined();
            expect(denied.body.result).toBeUndefined();
        });

        it("list_my_orders returns exactly the customer's own placed orders", async () => {
            const response = await postMcp(baseUrl(), 'shop', callTool('list_my_orders', {}, 1), {
                token: readsAccessToken,
            });

            expect(response.body.result.isError).toBeUndefined();
            const listed = response.body.result.structuredContent as {
                items: Array<{
                    code: string;
                    orderPlacedAt: string | null;
                    shippingLines?: unknown;
                    lines: Array<{ productVariant: { id: ID; name: string } | null }>;
                }>;
                total: number;
                hasMore: boolean;
            };
            // This test needs the customer to own at least one order, and the checkout describe
            // above is what places it. The guard is here so that dependency fails loudly: without
            // it, running this test on its own would compare two empty lists and pass while
            // proving nothing.
            expect(customerOrderCodes.length).toBeGreaterThan(0);
            expect(listed.items.map(order => order.code).sort()).toEqual([...customerOrderCodes].sort());
            expect(listed.total).toBe(customerOrderCodes.length);
            expect(listed.hasMore).toBe(false);
            expect(listed.items[0].orderPlacedAt).toBeTruthy();
            // Each line names its product variant, so "what did I order?" can be answered from the list.
            expect(String(listed.items[0].lines[0].productVariant?.id)).toBe(String(variantId));
            expect(listed.items[0].lines[0].productVariant?.name).toBe(variantName);
        });

        it('list_collections returns the public collections and hides the private one', async () => {
            const response = await postMcp(baseUrl(), 'shop', callTool('list_collections', {}, 1));

            expect(response.body.result.isError).toBeUndefined();
            const listed = response.body.result.structuredContent as {
                items: Array<{ id: ID; slug: string }>;
                total: number;
            };
            const slugs = listed.items.map(collection => collection.slug);
            expect(slugs).toContain(publicCollectionSlug);
            expect(slugs).not.toContain(privateCollectionSlug);
            expect(listed.total).toBe(listed.items.length);
        });
    });
});
