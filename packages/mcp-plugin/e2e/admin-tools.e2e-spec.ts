import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { GlobalFlag, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    Asset,
    AssetEvent,
    AssetService,
    ConfigService,
    Customer,
    DefaultAssetImportStrategy,
    DefaultEntityAccessControlStrategy,
    EventBus,
    ID,
    manualFulfillmentHandler,
    mergeConfig,
    Order,
    OrderService,
    Payment,
    Product,
    ProductTranslation,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    RequestContextService,
    Sale,
    StockAdjustment,
    StockLevel,
    StockReservationService,
    TransactionalConnection,
    VendureEntity,
} from '@vendure/core';
import { McpTool, McpToolMetadata } from '@vendure/mcp-sdk';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import * as http from 'http';
import { AddressInfo } from 'net';
import { firstValueFrom, timeout } from 'rxjs';
import { Readable } from 'stream';
import { SelectQueryBuilder } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { McpOauthGrant } from '../src/entities/mcp-oauth-grant.entity';
import { deriveHashKey, hashLookupToken } from '../src/oauth/token-hash';
import { McpPlugin } from '../src/plugin';
import { adminToolProviders } from '../src/tools/built-in/admin';
import { McpPluginOptions } from '../src/types';

import {
    callTool,
    consentDigestOf,
    postMcp,
    postMcpConfirmed,
    rpc,
    withConsent,
} from './utils/mcp-http-client';
import { runAuthorizationCodeFlow } from './utils/oauth-test-client';
import { getIdStrategy, testServerInit } from './utils/test-server';

const TOKEN_SECRET = 'admin-tools-secret-0000000000000000000000';
// The plugin's default issuer: localhost on the port that the test server listens on.
const getIssuer = () => String(McpPlugin.options.oauth?.issuer);

const adminToolMetadata = adminToolProviders.map(
    provider => Reflect.getMetadata(McpTool.KEY, provider) as McpToolMetadata,
);
const adminToolNames = adminToolMetadata.map(metadata => metadata.name).sort((a, b) => a.localeCompare(b));
const destructiveToolNames = adminToolMetadata
    .filter(metadata => metadata.behavior === 'destructive')
    .map(metadata => metadata.name)
    .sort((a, b) => a.localeCompare(b));

/** A 1x1 red PNG, the smallest thing `upload_asset` can be asked to fetch and store. */
const PIXEL_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
);

/** Bytes that no image format claims, used by the two file-type rejection fixtures. */
const NOT_AN_IMAGE = Buffer.from('this is not an image');

/** A path that answers with a 302 to the pixel, so a test can show the redirect is not followed. */
const REDIRECT_PATH = '/redirect-to-pixel';

/** The fixed text `upload_asset` answers with when the URL does not hand back the file itself. */
const UNFETCHABLE_URL_MESSAGE =
    'The URL could not be fetched as a file. It must answer HTTP 200 with the file itself; ' +
    'redirects are not followed.';

/**
 * A loopback HTTP server standing in for the public web address `upload_asset` fetches from, so the
 * test needs no network access. Counts requests, so a test can prove the bytes were really fetched.
 */
async function startAssetFileServer(): Promise<{
    baseUrl: string;
    requestCount: (path: string) => number;
    close: () => Promise<void>;
}> {
    const counts = new Map<string, number>();
    const server = http.createServer((req, res) => {
        const path = (req.url ?? '').split('?')[0];
        counts.set(path, (counts.get(path) ?? 0) + 1);
        if (path === REDIRECT_PATH) {
            res.statusCode = 302;
            res.setHeader('location', '/pixel.png');
            return res.end();
        }
        // Plain text under a .txt name, so the store's permittedFileTypes refuses it.
        if (path === '/notes.txt') {
            res.setHeader('content-type', 'text/plain');
            res.setHeader('content-length', String(NOT_AN_IMAGE.length));
            return res.end(NOT_AN_IMAGE);
        }
        // Text bytes behind an image name and an image content type, so nothing but the leading
        // bytes gives the file away.
        if (path === '/not-really.png') {
            res.setHeader('content-type', 'image/png');
            res.setHeader('content-length', String(NOT_AN_IMAGE.length));
            return res.end(NOT_AN_IMAGE);
        }
        if (path !== '/pixel.png') {
            res.statusCode = 404;
            return res.end('not found');
        }
        res.setHeader('content-type', 'image/png');
        res.setHeader('content-length', String(PIXEL_PNG.length));
        res.end(PIXEL_PNG);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        requestCount: path => counts.get(path) ?? 0,
        close: () =>
            new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))),
    };
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => (resolve = r));
    return { promise, resolve };
}

const SECOND_CHANNEL_CODE = 'admin-tools-second-channel';
const LIMITED_ADMIN_PASSWORD = 'test';
// Approving the MCP consent screen requires UpdateMcpServer, so every administrator that connects an
// MCP client holds it on top of whatever the test is actually about.
const READ_CUSTOMER_ADMIN = {
    emailAddress: 'limited-admin@example.test',
    roleCode: 'mcp-limited-role',
    permissions: ['ReadCustomer', 'UpdateMcpServer'],
};
const READ_CHANNEL_ADMIN = {
    emailAddress: 'channel-admin@example.test',
    roleCode: 'mcp-channel-role',
    permissions: ['ReadStore', 'UpdateMcpServer'],
};

/**
 * Creates an administrator holding only the given permissions, and only in the given channel, then
 * returns its admin-API bearer token. Logging in over the admin API directly (rather than via the
 * shared client) avoids rotating the superadmin session.
 */
async function provisionLimitedAdmin(
    adminClient: SimpleGraphQLClient,
    channelId: string,
    adminApiUrl: string,
    admin: { emailAddress: string; roleCode: string; permissions: string[] } = READ_CUSTOMER_ADMIN,
): Promise<string> {
    const role = await adminClient.query(
        gql`
            mutation CreateLimitedRole($input: CreateRoleInput!) {
                createRole(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                code: admin.roleCode,
                description: `MCP ${admin.roleCode}`,
                permissions: admin.permissions,
            },
        },
    );
    await adminClient.query(
        gql`
            mutation CreateLimitedAdmin($input: CreateAdministratorInput!) {
                createAdministrator(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                firstName: 'Limited',
                lastName: 'Admin',
                emailAddress: admin.emailAddress,
                password: LIMITED_ADMIN_PASSWORD,
                roleAssignments: [
                    { roleId: role.createRole.id, scope: { kind: 'STORE', storeId: channelId } },
                ],
            },
        },
    );
    const response = await fetch(adminApiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            query: `mutation { login(username: "${admin.emailAddress}", password: "${LIMITED_ADMIN_PASSWORD}") { __typename } }`,
        }),
    });
    const token = response.headers.get('vendure-auth-token');
    if (!token) {
        throw new Error(`Limited admin login failed: ${await response.text()}`);
    }
    return token;
}

describe('MCP built-in admin tools (direct mode)', () => {
    // Every test that needs a grant spends three requests of the 60-per-minute OAuth-IP budget
    // (register, authorize, token). This file runs enough of them that the budget would be spent
    // mid-run and later tests would fail on a 429 raised during their setup, not on anything they
    // test. Neither describe in this file tests OAuth rate limiting, so the budget is off. The
    // per-user budget is off too: each destructive call is a preview and a confirming call, so on a
    // fast database the superadmin spends its 120 requests per minute before the suite ends.
    const options: McpPluginOptions = {
        oauth: { tokenSecret: TOKEN_SECRET },
        rateLimits: { oauthIp: false, perUser: { rpm: 0 } },
    };
    const config = mergeConfig(testConfig(), {
        // Two Product custom fields no tool may write: one internal, one read-only. get_product and
        // get_customer read back the others.
        customFields: {
            Product: [
                { name: 'internalCode', type: 'string', internal: true },
                { name: 'lockedCode', type: 'string', readonly: true },
                { name: 'material', type: 'string' },
                { name: 'tagline', type: 'localeString' },
                { name: 'margin', type: 'int', requiresPermission: Permission.ReadSettings },
                { name: 'bundleVariant', type: 'relation', entity: ProductVariant },
                { name: 'launchedAt', type: 'datetime' },
                { name: 'restockDates', type: 'datetime', list: true },
            ],
            Customer: [
                { name: 'loyaltyTier', type: 'string' },
                { name: 'creditLimit', type: 'int', requiresPermission: Permission.ReadSettings },
            ],
        },
        // `upload_asset` fetches over HTTP, and core's default import strategy refuses hostnames
        // that resolve to private or loopback addresses (its server-side request forgery guard).
        // The fixture server this suite starts is on 127.0.0.1, so the strategy is configured to
        // allow it. Nothing else in the suite fetches a URL.
        importExportOptions: {
            assetImportStrategy: new DefaultAssetImportStrategy({ allowPrivateNetworks: true }),
        },
        plugins: [McpPlugin.init(options)],
    });
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const baseUrl = () => `http://localhost:${config.apiOptions.port}`;
    const hashKey = deriveHashKey(TOKEN_SECRET);
    const lookupHash = (value: string) => hashLookupToken(value, hashKey);

    let connection: TransactionalConnection;
    let adminCtx: RequestContext;
    let superAdminToken: string;
    let limitedAdminToken: string;
    let seededCustomerEmail: string;
    let productGraphqlId: string;
    let productId: ID;
    let variantId: ID;
    let variantGraphqlId: string;
    let variantName: string;
    let variantSku: string;
    let secondVariantGraphqlId: string;
    let defaultCurrencyCode: string;
    let stockLocationId: ID;
    let stockLocationGraphqlId: string;
    let secondChannelToken: string;
    let secondChannelDbId: ID;
    let channelAdminToken: string;

    beforeAll(async () => {
        McpPlugin.init(options);
        await server.init(testServerInit);
        await adminClient.asSuperAdmin();
        superAdminToken = adminClient.getAuthToken();
        // The suite creates more Stores, so a Shop API request names its SalesChannel
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        connection = server.app.get(TransactionalConnection);
        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        adminCtx = await server.app.get(RequestContextService).create({ apiType: 'admin' });

        const fixture = await adminClient.query(gql`
            query AdminToolFixture {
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
                    }
                }
                productVariants(options: { take: 2 }) {
                    items {
                        id
                        name
                        sku
                    }
                }
                stockLocations {
                    items {
                        id
                    }
                }
                customers(options: { take: 1 }) {
                    items {
                        emailAddress
                    }
                }
            }
        `);
        const defaultChannelId = fixture.activeScope.store.id;
        const zoneId = fixture.zones.items[0]?.id;
        productGraphqlId = fixture.products.items[0]?.id;
        variantGraphqlId = fixture.productVariants.items[0]?.id;
        variantName = fixture.productVariants.items[0]?.name;
        variantSku = fixture.productVariants.items[0]?.sku;
        secondVariantGraphqlId = fixture.productVariants.items[1]?.id;
        defaultCurrencyCode = fixture.activeScope.store.defaultMarket.currencyCode;
        stockLocationGraphqlId = fixture.stockLocations.items[0]?.id;
        seededCustomerEmail = fixture.customers.items[0]?.emailAddress;
        if (
            !productGraphqlId ||
            !zoneId ||
            !seededCustomerEmail ||
            !variantGraphqlId ||
            !secondVariantGraphqlId ||
            !stockLocationGraphqlId
        ) {
            throw new Error(`Missing seeded fixtures: ${JSON.stringify(fixture)}`);
        }
        productId = idStrategy.decodeId(productGraphqlId);
        variantId = idStrategy.decodeId(variantGraphqlId);
        stockLocationId = idStrategy.decodeId(stockLocationGraphqlId);

        const secondStore = await createStore(adminClient, {
            code: SECOND_CHANNEL_CODE,
            token: 'admin-tools-second-channel-token',
            defaultLanguageCode: fixture.activeScope.store.defaultLanguageCode,
            currencyCode: fixture.activeScope.store.defaultMarket.currencyCode,
            pricesIncludeTax: false,
            defaultShippingZoneId: zoneId,
            defaultTaxZoneId: zoneId,
        });
        secondChannelToken = secondStore.token;
        secondChannelDbId = idStrategy.decodeId(secondStore.storeId);

        const adminApiUrl = `${baseUrl()}/${config.apiOptions.adminApiPath ?? 'admin-api'}`;
        // A limited administrator (ReadCustomer only) proves permission filtering and call-time rejection.
        limitedAdminToken = await provisionLimitedAdmin(adminClient, defaultChannelId, adminApiUrl);
        // An administrator who may read channels, but only holds a role in the default channel. It can
        // call the channel tools, so it proves they are scoped to the caller's own channels.
        channelAdminToken = await provisionLimitedAdmin(
            adminClient,
            defaultChannelId,
            adminApiUrl,
            READ_CHANNEL_ADMIN,
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /** Runs a fresh admin OAuth flow (a new grant) and returns its access token. */
    async function adminAccessToken(consentToken: string = superAdminToken): Promise<string> {
        const flow = await runAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            superAdminToken: consentToken,
            // The grant is in the default Store, whose Market prices the catalog: with several
            // Stores a grant which names none is global, and has no prices
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        return flow.access_token;
    }

    async function createDraftOrder(): Promise<{ graphqlId: string; id: ID }> {
        // An Order is in a Store: the default one
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const result = await adminClient
            .query(gql`
                mutation {
                    createDraftOrder {
                        id
                        state
                    }
                }
            `)
            .finally(() => adminClient.setSalesChannelToken(null));
        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        return { graphqlId: result.createDraftOrder.id, id: idStrategy.decodeId(result.createDraftOrder.id) };
    }

    async function orderState(graphqlId: string): Promise<string> {
        const result = await adminClient.query(
            gql`
                query OrderState($id: ID!) {
                    order(id: $id) {
                        id
                        state
                    }
                }
            `,
            { id: graphqlId },
        );
        return result.order.state;
    }

    /** An order's lines with database IDs, which is what the fulfillment tool takes and answers with. */
    async function orderLines(graphqlId: string): Promise<Array<{ id: ID; quantity: number }>> {
        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        const result = await adminClient.query(
            gql`
                query OrderLinesForFulfillment($id: ID!) {
                    order(id: $id) {
                        id
                        lines {
                            id
                            quantity
                        }
                    }
                }
            `,
            { id: graphqlId },
        );
        return result.order.lines.map((line: { id: string; quantity: number }) => ({
            id: idStrategy.decodeId(line.id),
            quantity: line.quantity,
        }));
    }

    /** An order's fulfillments and their states, read straight from the Admin API. */
    async function orderFulfillments(graphqlId: string): Promise<Array<{ id: string; state: string }>> {
        const result = await adminClient.query(
            gql`
                query OrderFulfillmentsForTest($id: ID!) {
                    order(id: $id) {
                        id
                        fulfillments {
                            id
                            state
                        }
                    }
                }
            `,
            { id: graphqlId },
        );
        return result.order.fulfillments ?? [];
    }

    /**
     * Runs a real shop checkout up to `ArrangingPayment`, then records a fully-settled manual
     * payment against it via the admin `addManualPaymentToOrder` mutation. That mutation drives
     * the real payment state machine straight to `Settled` without needing a configured
     * `PaymentMethodHandler`, so the resulting order and payment are genuine, not hand-inserted rows.
     */
    async function createSettledOrder(
        quantity = 1,
        extraVariantGraphqlId?: string,
    ): Promise<{ orderId: ID; graphqlId: string; paymentId: ID }> {
        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        // A cart left active by an earlier test would otherwise be added to instead of a new one.
        await shopClient.asAnonymousUser();

        const added = await shopClient.query(
            gql`
                mutation AddItemToTestOrder($productVariantId: ID!, $quantity: Int!) {
                    addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                        ... on Order {
                            id
                        }
                        ... on ErrorResult {
                            errorCode
                            message
                        }
                    }
                }
            `,
            { productVariantId: variantGraphqlId, quantity },
        );
        const orderGraphqlId = added.addItemToOrder.id;
        if (!orderGraphqlId) {
            throw new Error(`Could not add item to order: ${JSON.stringify(added.addItemToOrder)}`);
        }

        if (extraVariantGraphqlId) {
            const second = await shopClient.query(
                gql`
                    mutation AddSecondItemToTestOrder($productVariantId: ID!, $quantity: Int!) {
                        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                            ... on Order {
                                id
                            }
                            ... on ErrorResult {
                                errorCode
                                message
                            }
                        }
                    }
                `,
                { productVariantId: extraVariantGraphqlId, quantity },
            );
            if (!second.addItemToOrder.id) {
                throw new Error(`Could not add second item: ${JSON.stringify(second.addItemToOrder)}`);
            }
        }

        await shopClient.query(
            gql`
                mutation SetCustomerForTestOrder($input: CreateCustomerInput!) {
                    setCustomerForOrder(input: $input) {
                        ... on Order {
                            id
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
                    firstName: 'Settled',
                    lastName: 'Tester',
                    emailAddress: `settled-order-${String(orderGraphqlId)}@example.test`,
                },
            },
        );

        await shopClient.query(
            gql`
                mutation SetShippingAddressForTestOrder($input: CreateAddressInput!) {
                    setOrderShippingAddress(input: $input) {
                        ... on Order {
                            id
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
                    fullName: 'Settled Tester',
                    streetLine1: '12 Test Street',
                    city: 'Testville',
                    postalCode: '12345',
                    countryCode: 'US',
                },
            },
        );

        const { eligibleShippingMethods } = await shopClient.query(gql`
            query {
                eligibleShippingMethods {
                    id
                }
            }
        `);
        await shopClient.query(
            gql`
                mutation SetShippingMethodForTestOrder($shippingMethods: [ShippingMethodSelectionInput!]!) {
                    setOrderShippingMethod(shippingMethods: $shippingMethods) {
                        ... on Order {
                            id
                        }
                        ... on ErrorResult {
                            errorCode
                            message
                        }
                    }
                }
            `,
            { shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }] },
        );

        const transitioned = await shopClient.query(
            gql`
                mutation TransitionTestOrder($state: String!) {
                    transitionOrderToState(state: $state) {
                        ... on Order {
                            id
                            state
                        }
                        ... on ErrorResult {
                            errorCode
                            message
                        }
                    }
                }
            `,
            { state: 'ArrangingPayment' },
        );
        if (transitioned.transitionOrderToState?.state !== 'ArrangingPayment') {
            throw new Error(
                `Could not transition order to ArrangingPayment: ${JSON.stringify(transitioned.transitionOrderToState)}`,
            );
        }

        const manualPayment = await adminClient.query(
            gql`
                mutation AddManualPaymentForTestOrder($input: ManualPaymentInput!) {
                    addManualPaymentToOrder(input: $input) {
                        ... on Order {
                            id
                            state
                            payments {
                                id
                                amount
                                state
                            }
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
                    orderId: orderGraphqlId,
                    method: 'test-manual-payment',
                    transactionId: 'test-tx',
                    metadata: {},
                },
            },
        );
        const resultOrder = manualPayment.addManualPaymentToOrder;
        if (!resultOrder?.payments?.length) {
            throw new Error(`Could not add manual payment: ${JSON.stringify(resultOrder)}`);
        }
        const payment = resultOrder.payments[resultOrder.payments.length - 1];
        return {
            orderId: idStrategy.decodeId(orderGraphqlId),
            graphqlId: orderGraphqlId,
            paymentId: idStrategy.decodeId(payment.id),
        };
    }

    it('lists exactly the built-in admin tools for a superadmin grant', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });

        expect(response.status).toBe(200);
        expect(
            response.body.result.tools
                .map((tool: { name: string }) => tool.name)
                .sort((a: string, b: string) => a.localeCompare(b)),
        ).toEqual(adminToolNames);
    });

    it('advertises optional confirm on exactly the destructive admin tools (wire schema)', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });
        const tools = response.body.result.tools as Array<{
            name: string;
            inputSchema: {
                properties?: Record<string, { type?: string; description?: string }>;
                required?: string[];
            };
            outputSchema?: unknown;
            _meta?: Record<string, unknown>;
        }>;

        const withConfirm = tools
            .filter(tool => tool.inputSchema?.properties?.confirm !== undefined)
            .map(tool => tool.name)
            .sort((a, b) => a.localeCompare(b));
        expect(withConfirm).toEqual(destructiveToolNames);

        for (const tool of tools.filter(candidate => destructiveToolNames.includes(candidate.name))) {
            expect(tool.inputSchema.properties?.confirm?.type).toBe('string');
            expect(tool.inputSchema.required ?? []).not.toContain('confirm');
            // The registry injects this field, so the input schema snapshot does not cover it.
            expect(tool.inputSchema.properties?.confirm?.description).toBe(
                'Omit on the first call: it does not run the tool, and returns a preview and a ' +
                    'consent digest. After the user approves the preview, call again with the same ' +
                    'arguments and this set to that digest.',
            );
            // Its first result is `incomplete`, which a declared output schema would not describe.
            expect(tool.outputSchema).toBeUndefined();
        }

        const listOrders = tools.find(tool => tool.name === 'list_orders');
        expect(listOrders?.inputSchema.properties?.confirm).toBeUndefined();
    });

    it("carries each tool's search keywords in its _meta", async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });
        const cancelOrder = (response.body.result.tools as Array<{ name: string; _meta?: any }>).find(
            tool => tool.name === 'cancel_order',
        );
        const declared = adminToolMetadata.find(metadata => metadata.name === 'cancel_order')?.keywords;
        expect(declared?.length).toBeGreaterThan(0);
        expect(cancelOrder?._meta?.['vendure.io/keywords']).toEqual(declared);
    });

    it('get_order returns the same order shape as the order list', async () => {
        const token = await adminAccessToken();
        const { orderId } = await createSettledOrder();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_order', { id: orderId }, 1), {
            token,
        });

        expect(response.body.result.isError).toBeUndefined();
        const order = (response.body.result.structuredContent as { order: Record<string, unknown> }).order;
        expect(String(order.id)).toBe(String(orderId));
        expect(Array.isArray(order.shippingLines)).toBe(true);
        expect(order).toHaveProperty('couponCodes');
        expect(order).toHaveProperty('discounts');
        const singleLine = (order.lines as Array<{ productVariant: Record<string, unknown> }>)[0];
        // A line names its variant and nothing more: the variant's current price is not what the
        // line was sold at, which is on the line itself as linePriceWithTax.
        expect(singleLine.productVariant).toEqual({
            id: expect.anything(),
            name: variantName,
            sku: variantSku,
        });

        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId } });

        const listed = await postMcp(
            baseUrl(),
            'admin',
            callTool('list_orders', { filter: { code: { eq: stored.code } } }, 2),
            { token },
        );
        expect(listed.body.result.isError).toBeUndefined();
        const listedLine = listed.body.result.structuredContent.items[0].lines[0];
        expect(String(listedLine.productVariant.id)).toBe(String(variantId));
        expect(listedLine.productVariant).toEqual(singleLine.productVariant);
    });

    it('get_order finds by id or code, validates its input, and explains misses', async () => {
        const token = await adminAccessToken();
        const { orderId } = await createSettledOrder();
        const stored = await connection
            .getRepository(adminCtx, Order)
            .findOneOrFail({ where: { id: orderId } });

        const byCode = await postMcp(baseUrl(), 'admin', callTool('get_order', { code: stored.code }, 1), {
            token,
        });
        expect(byCode.body.result.isError).toBeUndefined();
        expect(String(byCode.body.result.structuredContent.order.id)).toBe(String(orderId));

        const both = await postMcp(
            baseUrl(),
            'admin',
            callTool('get_order', { id: orderId, code: stored.code }, 2),
            { token },
        );
        expect(both.body.result.isError).toBe(true);
        expect(both.body.result.content[0].text).toContain('exactly one of id or code');

        const neither = await postMcp(baseUrl(), 'admin', callTool('get_order', {}, 3), { token });
        expect(neither.body.result.isError).toBe(true);
        expect(neither.body.result.content[0].text).toContain('exactly one of id or code');

        const byId = await postMcp(baseUrl(), 'admin', callTool('get_order', { id: 999999 }, 4), { token });
        expect(byId.body.result.isError).toBeUndefined();
        expect(byId.body.result.structuredContent).toEqual({
            order: null,
            message: 'No order with id 999999',
        });

        const missingCode = await postMcp(
            baseUrl(),
            'admin',
            callTool('get_order', { code: 'NO-SUCH-CODE' }, 5),
            { token },
        );
        expect(missingCode.body.result.isError).toBeUndefined();
        expect(missingCode.body.result.structuredContent).toEqual({
            order: null,
            message: 'No order with code NO-SUCH-CODE',
        });
    });

    it("get_order carries the order's shipping and billing addresses", async () => {
        const token = await adminAccessToken();
        const { orderId } = await createSettledOrder();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_order', { id: orderId }, 1), {
            token,
        });

        expect(response.body.result.isError).toBeUndefined();
        const order = response.body.result.structuredContent.order;
        expect(order.shippingAddress).toMatchObject({
            fullName: 'Settled Tester',
            streetLine1: '12 Test Street',
            city: 'Testville',
            postalCode: '12345',
            countryCode: 'US',
        });
        expect(order.billingAddress).toBeNull();
    });

    it("sorts the order list on request and returns each order's dates", async () => {
        const token = await adminAccessToken();
        const earlier = await createDraftOrder();
        const later = await createDraftOrder();

        // Two orders created a moment apart share the same createdAt to the second, so nothing
        // could tell them apart in a sorted list. Give them placed dates a day apart instead,
        // which is also the field the tool sorts by when the caller asks for no sort.
        await connection
            .getRepository(adminCtx, Order)
            .update(earlier.id, { orderPlacedAt: new Date('2026-01-01T00:00:00.000Z') });
        await connection
            .getRepository(adminCtx, Order)
            .update(later.id, { orderPlacedAt: new Date('2026-01-02T00:00:00.000Z') });

        const listWith = async (args: Record<string, unknown>, id: number) => {
            const response = await postMcp(baseUrl(), 'admin', callTool('list_orders', args, id), {
                token,
            });
            expect(response.body.result.isError).toBeUndefined();
            return (response.body.result.structuredContent as { items: Array<{ id: ID }> }).items;
        };
        const positionOf = (items: Array<{ id: ID }>, id: ID) =>
            items.findIndex(item => String(item.id) === String(id));

        // No sort arguments: the tool defaults to the most recently placed order first. Before this
        // default existed the query ran with no ORDER BY at all and returned an arbitrary page.
        const defaulted = await listWith({ limit: 100 }, 1);
        expect(positionOf(defaulted, later.id)).toBeLessThan(positionOf(defaulted, earlier.id));

        const oldestFirst = await listWith({ sortBy: 'orderPlacedAt', sortDirection: 'ASC', limit: 100 }, 2);
        expect(positionOf(oldestFirst, earlier.id)).toBeLessThan(positionOf(oldestFirst, later.id));

        const placed = defaulted[positionOf(defaulted, later.id)] as {
            createdAt?: string;
            updatedAt?: string;
            orderPlacedAt?: string | null;
        };
        expect(placed.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(placed.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(placed.orderPlacedAt).toBe('2026-01-02T00:00:00.000Z');
    });

    /**
     * Calls a list tool and returns its envelope. The filter tests below all need the same three
     * lines, and each one gets a fresh grant so it does not depend on any other test's token.
     */
    async function listFiltered<T>(
        tool: string,
        args: Record<string, unknown>,
    ): Promise<{ items: T[]; total: number }> {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', callTool(tool, args, 1), { token });
        expect(response.body.result.isError).toBeUndefined();
        return response.body.result.structuredContent as { items: T[]; total: number };
    }

    it('list_customers finds one customer by email address, and answers an empty page for an unknown one', async () => {
        const found = await listFiltered<{ emailAddress: string }>('list_customers', {
            filter: { emailAddress: { eq: seededCustomerEmail } },
        });
        expect(found.items).toHaveLength(1);
        expect(found.items[0].emailAddress).toBe(seededCustomerEmail);
        expect(found.total).toBe(1);

        const missing = await listFiltered<{ emailAddress: string }>('list_customers', {
            filter: { emailAddress: { eq: 'nobody-at-all@example.test' } },
        });
        expect(missing.items).toEqual([]);
        expect(missing.total).toBe(0);
    });

    it('list_orders leaves unplaced carts out by default and includes them when asked', async () => {
        const cart = await createDraftOrder();
        await connection.getRepository(adminCtx, Order).update(cart.id, { active: true });

        const byDefault = await listFiltered<{ id: ID }>('list_orders', { limit: 100 });
        expect(byDefault.items.map(order => String(order.id))).not.toContain(String(cart.id));

        const carts = await listFiltered<{ id: ID; active: boolean }>('list_orders', {
            limit: 100,
            filter: { active: { eq: true } },
        });
        expect(carts.items.map(order => String(order.id))).toContain(String(cart.id));
        expect(carts.items.every(order => order.active)).toBe(true);
    });

    it('list_orders filters on the date an order was placed', async () => {
        const earlier = await createDraftOrder();
        const later = await createDraftOrder();
        // Draft orders have no orderPlacedAt of their own, so the dates are written directly, the
        // same way the sort test above does it.
        await connection
            .getRepository(adminCtx, Order)
            .update(earlier.id, { orderPlacedAt: new Date('2026-01-01T00:00:00.000Z') });
        await connection
            .getRepository(adminCtx, Order)
            .update(later.id, { orderPlacedAt: new Date('2026-01-02T00:00:00.000Z') });

        const placedAfter = await listFiltered<{ id: ID }>('list_orders', {
            limit: 100,
            filter: { orderPlacedAt: { after: '2026-01-01T12:00:00.000Z' } },
        });
        const ids = placedAfter.items.map(order => String(order.id));
        expect(ids).toContain(String(later.id));
        expect(ids).not.toContain(String(earlier.id));
    });

    it('list_products finds the product a variant SKU belongs to', async () => {
        const bySku = await listFiltered<{ slug: string }>('list_products', {
            filter: { sku: { contains: 'SHIRT-L' } },
        });
        // The fixture shirt has three variants and only one of them carries this SKU, so a product
        // must not come back once per matching variant either.
        expect(bySku.items).toHaveLength(1);
        expect(bySku.items[0].slug).toBe('test-shirt');
    });

    /** The fixture shirt's `priceRange` as `list_products` answers it. */
    async function shirtPriceRange() {
        const listed = await listFiltered<{ priceRange: unknown }>('list_products', {
            filter: { slug: { eq: 'test-shirt' } },
        });
        expect(listed.items).toHaveLength(1);
        return listed.items[0].priceRange;
    }

    it('list_products items carry a price range over the variants, with tax', async () => {
        // The fixture prices the shirt's sizes at 500.00, 600.00 and 700.00 net and the channel's
        // tax zone adds 20%, so the range runs from the Small to the Large size with tax.
        expect(await shirtPriceRange()).toEqual({
            min: 60000,
            minDecimal: '600.00',
            max: 84000,
            maxDecimal: '840.00',
            currencyCode: defaultCurrencyCode,
        });
    });

    it('list_products counts disabled variants in the price range, so staff see the whole catalog', async () => {
        const large = await adminClient.query(gql`
            query LargeShirtVariant {
                productVariants(options: { filter: { sku: { eq: "SHIRT-L" } } }) {
                    items {
                        id
                    }
                }
            }
        `);
        const setLargeEnabled = (enabled: boolean) =>
            adminClient.query(
                gql`
                    mutation SetLargeShirtEnabled($input: [UpdateProductVariantInput!]!) {
                        updateProductVariants(input: $input) {
                            id
                        }
                    }
                `,
                { input: [{ id: large.productVariants.items[0].id, enabled }] },
            );
        await setLargeEnabled(false);
        try {
            // The Large size is the one at 840.00; the shop range stops at 720.00 without it.
            expect(await shirtPriceRange()).toMatchObject({ min: 60000, max: 84000 });
        } finally {
            await setLargeEnabled(true);
        }
    });

    it('list_orders refuses a page size or a filter value its schema does not allow', async () => {
        const token = await adminAccessToken();
        const refusal = async (args: Record<string, unknown>, id: number) => {
            const response = await postMcp(baseUrl(), 'admin', callTool('list_orders', args, id), { token });
            expect(response.body.result.isError).toBe(true);
            return response.body.result.content[0].text as string;
        };

        // A limit of 0 used to reach core, which reads a falsy take as "no limit" and returned the
        // whole table; 101 used to come back as the raw error.list-query-limit-exceeded key.
        expect(await refusal({ limit: 0 }, 1)).toContain('limit');
        expect(await refusal({ limit: 101 }, 2)).toContain('limit');
        expect(await refusal({ offset: -1 }, 3)).toContain('offset');
        // Only the operators the tool advertises are accepted, and a date has to be ISO 8601.
        expect(await refusal({ filter: { state: { regex: 'x' } } }, 4)).toContain('regex');
        expect(await refusal({ filter: { orderPlacedAt: { after: 'yesterday' } } }, 5)).toContain('after');
    });

    it('filters tools a caller lacks permission for and rejects them at call time', async () => {
        const token = await adminAccessToken(limitedAdminToken);
        const listed = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });
        const names = (listed.body.result.tools as Array<{ name: string }>).map(tool => tool.name);
        expect(names).toContain('list_customers');
        expect(names).toContain('get_customer');
        expect(names).not.toContain('list_orders');
        expect(names).not.toContain('create_product');
        // Any logged-in admin can list their own covered stores for scope switching, while store creation
        // and settings-level tools remain hidden from an admin who only reads customers.
        expect(names).toContain('list_stores');
        expect(names).not.toContain('create_store');
        expect(names).not.toContain('list_zones');
        // Customer groups need ReadCustomerGroup, which this administrator does not hold, even though
        // it may read customers.
        expect(names).not.toContain('list_customer_groups');

        // list_orders was filtered out of the exposed set, so it is not callable: the SDK rejects it
        // as an unknown tool, with a top-level JSON-RPC error and no tool result. The registry's own
        // permission check, which answers with an isError result instead, is covered by the registry
        // unit spec and by the discovery-mode execute_tool test below.
        const denied = await postMcp(baseUrl(), 'admin', callTool('list_orders', {}, 2), { token });
        expect(denied.body.error).toBeDefined();
        expect(denied.body.result).toBeUndefined();
    });

    it('list_stores returns every store to a superadmin grant', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', callTool('list_stores', {}, 1), { token });

        expect(response.body.result.isError).toBeUndefined();
        const listed = response.body.result.structuredContent as {
            items: Array<{ code: string }>;
            total: number;
        };
        expect(listed.items.map(store => store.code)).toContain(SECOND_CHANNEL_CODE);
        expect(listed.total).toBe(listed.items.length);
    });

    it('list_stores returns only the stores the caller holds a role in', async () => {
        const token = await adminAccessToken(channelAdminToken);
        const response = await postMcp(baseUrl(), 'admin', callTool('list_stores', {}, 1), { token });

        expect(response.body.result.isError).toBeUndefined();
        const listed = response.body.result.structuredContent as {
            items: Array<{ code: string }>;
            total: number;
        };
        // The role was created against the default store only, so the second store — and its
        // token — must not reach this caller.
        expect(listed.items.map(store => store.code)).not.toContain(SECOND_CHANNEL_CODE);
        expect(listed.total).toBe(1);
    });

    it('set_active_store refuses a store the caller holds no role in', async () => {
        const token = await adminAccessToken(channelAdminToken);
        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('set_active_store', { token: secondChannelToken }, 1),
            { token },
        );

        expect(response.body.result.isError).toBe(true);
        // The refusal happens before the write, so the grant still points at the store it was issued for.
        const grant = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
            where: { accessTokenHash: lookupHash(token) },
        });
        expect(String(grant.channelId)).not.toBe(String(secondChannelDbId));
    });

    it('set_active_store writes the grant row and changes the active store for later calls', async () => {
        const token = await adminAccessToken();

        // The seeded product is on the default store, so it is visible before switching stores.
        const before = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: productId }, 1), {
            token,
        });
        expect(before.body.result.structuredContent.product).toMatchObject({ id: productId });

        const switched = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('set_active_store', { token: secondChannelToken }, 2),
            { token },
        );
        expect(switched.body.result.isError).toBeUndefined();
        expect(switched.body.result.structuredContent.store).toMatchObject({ token: secondChannelToken });

        const grant = await connection.getRepository(adminCtx, McpOauthGrant).findOneOrFail({
            where: { accessTokenHash: lookupHash(token) },
        });
        expect(String(grant.channelId)).toBe(String(secondChannelDbId));

        // Later calls run on the newly-selected store, where the seeded product is not assigned.
        const after = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: productId }, 3), {
            token,
        });
        expect(after.body.result.structuredContent).toEqual({ product: null });
    });

    it('runs a create-customer flow and returns an ErrorResult union as a failed call', async () => {
        const token = await adminAccessToken();

        const created = await postMcp(
            baseUrl(),
            'admin',
            callTool(
                'create_customer',
                { input: { firstName: 'Ada', lastName: 'Lovelace', emailAddress: 'ada@example.test' } },
                1,
            ),
            { token },
        );
        expect(created.body.result.isError).toBeUndefined();
        expect(created.body.result.structuredContent.customer).toMatchObject({
            emailAddress: 'ada@example.test',
        });

        // Creating a registered account for an email that already has a user returns an ErrorResult,
        // which the tool hands back intact so the caller sees the reason it failed.
        const conflict = await postMcp(
            baseUrl(),
            'admin',
            callTool(
                'create_customer',
                {
                    input: { firstName: 'Dup', lastName: 'Licate', emailAddress: seededCustomerEmail },
                },
                2,
            ),
            { token },
        );
        expect(conflict.body.result.isError).toBe(true);
        expect(conflict.body.result.structuredContent).toMatchObject({
            errorCode: 'EMAIL_ADDRESS_CONFLICT_ERROR',
        });
    });

    it('get_product returns the variants whose IDs the stock and variant tools take', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: productId }, 1), {
            token,
        });

        expect(response.body.result.isError).toBeUndefined();
        const product = response.body.result.structuredContent.product as {
            variants: Array<{
                id: ID;
                sku: string;
                enabled: boolean;
                priceDecimal: string;
                stockOnHand: number;
            }>;
            optionGroups: unknown[];
        };
        expect(product.variants.length).toBeGreaterThan(0);
        // The fixture gives every variant 100 on hand.
        expect(product.variants[0]).toMatchObject({
            id: expect.anything(),
            sku: expect.any(String),
            enabled: expect.any(Boolean),
            priceDecimal: expect.any(String),
            stockOnHand: 100,
        });
        // This seeded product has a single variant with no options, so it has no option groups. The
        // test below reads the seeded shirt, which does have them.
        expect(product.optionGroups).toEqual([]);
    });

    it('get_product pages through a product with more variants than one answer returns', async () => {
        const token = await adminAccessToken();
        const listed = await postMcp(
            baseUrl(),
            'admin',
            callTool('list_products', { filter: { slug: { eq: 'test-shirt' } } }, 1),
            { token },
        );
        const shirt = (listed.body.result.structuredContent.items as Array<{ id: ID }>)[0];
        expect(shirt).toBeDefined();
        const get = async (args: Record<string, unknown>, requestId: number) => {
            const response = await postMcp(baseUrl(), 'admin', callTool('get_product', args, requestId), {
                token,
            });
            expect(response.body.result.isError).toBeUndefined();
            return response.body.result.structuredContent.product;
        };

        const all = await get({ id: shirt.id }, 2);
        const variantCount = all.variants.length as number;
        expect(variantCount).toBeGreaterThan(1);
        expect(all.variantTotal).toBe(variantCount);
        expect(all.hasMoreVariants).toBe(false);

        const skipped = await get({ id: shirt.id, variantOffset: 1 }, 3);
        expect(skipped.variants).toHaveLength(variantCount - 1);
        expect(skipped.variantTotal).toBe(variantCount);
        expect(skipped.hasMoreVariants).toBe(false);

        const past = await get({ id: shirt.id, variantOffset: variantCount }, 4);
        expect(past.variants).toEqual([]);
        expect(past.variantTotal).toBe(variantCount);
        expect(past.hasMoreVariants).toBe(false);
    });

    it('get_product says what an id argument must be when the value is neither a string nor a number', async () => {
        const token = await adminAccessToken();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: true }, 1), {
            token,
        });

        expect(response.body.result.isError).toBe(true);
        expect(response.body.result.content[0].text).toContain(
            'id: must be a Vendure entity id (a string or a number)',
        );
    });

    it('get_product returns option groups with the option IDs create_variant takes', async () => {
        const token = await adminAccessToken();
        const listed = await postMcp(
            baseUrl(),
            'admin',
            callTool('list_products', { filter: { slug: { eq: 'test-shirt' } } }, 1),
            { token },
        );
        const shirt = (listed.body.result.structuredContent.items as Array<{ id: ID }>)[0];
        expect(shirt).toBeDefined();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: shirt.id }, 2), {
            token,
        });
        expect(response.body.result.isError).toBeUndefined();
        const optionGroups = response.body.result.structuredContent.product.optionGroups as Array<{
            id: ID;
            code: string;
            name: string;
            options: Array<{ id: ID; code: string; name: string }>;
        }>;
        expect(optionGroups.length).toBeGreaterThan(0);
        expect(optionGroups[0]).toMatchObject({
            id: expect.anything(),
            code: expect.any(String),
            name: expect.any(String),
        });
        expect(optionGroups[0].options.length).toBeGreaterThan(0);
        expect(optionGroups[0].options[0]).toMatchObject({
            id: expect.anything(),
            code: expect.any(String),
            name: expect.any(String),
        });
    });

    it('get_product shows a disabled variant, which an administrator has to be able to find', async () => {
        const token = await adminAccessToken();
        const setEnabled = (enabled: boolean, requestId: number) =>
            postMcp(
                baseUrl(),
                'admin',
                callTool('update_variant', { id: variantId, input: { enabled } }, requestId),
                { token },
            );

        const disabled = await setEnabled(false, 1);
        expect(disabled.body.result.isError).toBeUndefined();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: productId }, 2), {
            token,
        });
        const variants = response.body.result.structuredContent.product.variants as Array<{
            id: ID;
            enabled: boolean;
        }>;
        expect(variants.find(variant => String(variant.id) === String(variantId))).toMatchObject({
            enabled: false,
        });

        // Put the variant back, so the disabled state does not leak into later tests.
        const restored = await setEnabled(true, 3);
        expect(restored.body.result.isError).toBeUndefined();
    });

    it('reads stock levels for a variant through get_stock_levels', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', callTool('get_stock_levels', { variantId }, 1), {
            token,
        });
        expect(response.body.result.isError).toBeUndefined();
        const stockLevels = response.body.result.structuredContent.stockLevels as Array<{
            stockOnHand: number;
            stockAllocated: number;
            stockLocationId: ID;
            stockLocationName: string;
        }>;
        expect(Array.isArray(stockLevels)).toBe(true);
        // The seeded variant carries stock at the default location (stockOnHand 100 in the fixture CSV),
        // so its level for that location is present and shaped as a stock-level record.
        const atLocation = stockLevels.find(
            level => String(level.stockLocationId) === String(stockLocationId),
        );
        expect(atLocation).toEqual({
            stockLocationId: expect.anything(),
            stockLocationName: expect.any(String),
            stockOnHand: expect.any(Number),
            stockAllocated: expect.any(Number),
        });
        // The raw StockLevel row is not handed back, so a caller sees only the figures and the
        // location id that adjust_stock takes.
        expect(atLocation).not.toHaveProperty('createdAt');
        expect(atLocation).not.toHaveProperty('productVariantId');
        expect(atLocation).not.toHaveProperty('stockLocation');
    });

    it('lists the stock reservations of a variant and releases one when confirmed', async () => {
        const token = await adminAccessToken();
        const stockReservationService = server.app.get(StockReservationService);
        const variants = connection.getRepository(adminCtx, ProductVariant);
        // MySQL and MariaDB store the time without milliseconds.
        const expiresAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 60 * 60 * 1000);
        // The seeded variants do not track inventory, and an untracked variant never reserves.
        await variants.update(variantId, { trackInventory: GlobalFlag.TRUE });
        try {
            await stockReservationService.holdStock(adminCtx, {
                holder: 'mcp-e2e-hold',
                expiresAt,
                lines: [{ productVariantId: variantId, quantity: 2 }],
            });
        } finally {
            await variants.update(variantId, { trackInventory: GlobalFlag.FALSE });
        }
        const listReservations = async (id: number) => {
            const res = await postMcp(
                baseUrl(),
                'admin',
                callTool('list_stock_reservations', { variantId }, id),
                { token },
            );
            expect(res.body.result.isError).toBeUndefined();
            return res.body.result.structuredContent.stockReservations as Array<{ id: ID }>;
        };

        const listed = await listReservations(1);
        expect(listed).toEqual([
            {
                id: expect.anything(),
                quantity: 2,
                expiresAt: expiresAt.toISOString(),
                sellerId: null,
                orderId: null,
                orderLineId: null,
                holder: 'mcp-e2e-hold',
            },
        ]);

        const released = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('release_stock_reservation', { id: listed[0].id }, 2),
            { token },
        );
        expect(released.body.result.isError).toBeUndefined();
        expect(await listReservations(3)).toEqual([]);
    });

    it('adjust_stock applies the delta to stock on hand when confirmed', async () => {
        const token = await adminAccessToken();
        const readOnHand = async () => {
            const res = await postMcp(baseUrl(), 'admin', callTool('get_stock_levels', { variantId }, 1), {
                token,
            });
            const levels = res.body.result.structuredContent.stockLevels as Array<{
                stockOnHand: number;
                stockLocationId: ID;
            }>;
            return (
                levels.find(level => String(level.stockLocationId) === String(stockLocationId))
                    ?.stockOnHand ?? 0
            );
        };

        const before = await readOnHand();
        const adjustmentsBefore = await connection
            .getRepository(adminCtx, StockAdjustment)
            .count({ where: { productVariant: { id: variantId } } });
        const delta = 7;

        const adjusted = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('adjust_stock', { variantId, locationId: stockLocationId, delta }, 2),
            { token },
        );
        expect(adjusted.body.result.isError).toBeUndefined();
        const returned = adjusted.body.result.structuredContent.stockLevels as Array<{
            stockOnHand: number;
            stockAllocated: number;
            stockLocationId: ID;
            stockLocationName: string;
        }>;
        const returnedAtLocation = returned.find(
            level => String(level.stockLocationId) === String(stockLocationId),
        );
        // Both stock tools answer with the same shape, so an agent can read one and write the other
        // without reshaping anything.
        expect(returnedAtLocation).toEqual({
            stockLocationId: expect.anything(),
            stockLocationName: expect.any(String),
            stockOnHand: before + delta,
            stockAllocated: expect.any(Number),
        });
        // A fresh read confirms the change persisted, not just that the response echoed it.
        expect(await readOnHand()).toBe(before + delta);

        // The change is recorded as a stock movement, as it would be if an administrator made the same
        // adjustment in the dashboard, so it does not bypass the inventory history.
        const adjustments = await connection.getRepository(adminCtx, StockAdjustment).find({
            where: { productVariant: { id: variantId } },
            order: { id: 'ASC' },
        });
        expect(adjustments.length).toBe(adjustmentsBefore + 1);
        expect(adjustments[adjustments.length - 1]).toMatchObject({
            quantity: delta,
            stockLocationId,
        });
    });

    // #5652 — on a database with row locks, concurrent adjustments must each apply their delta rather
    // than overwrite one another with a stock figure read before the other committed.
    it('adjust_stock applies every delta of concurrent calls', async () => {
        const token = await adminAccessToken();
        const stockOnHand = async () =>
            (
                await connection
                    .getRepository(adminCtx, StockLevel)
                    .findOneOrFail({ where: { productVariantId: variantId, stockLocationId } })
            ).stockOnHand;
        const before = await stockOnHand();
        const calls = 5;

        try {
            const responses = await Promise.all(
                Array.from({ length: calls }, (_, i) =>
                    postMcpConfirmed(
                        baseUrl(),
                        'admin',
                        callTool('adjust_stock', { variantId, locationId: stockLocationId, delta: 1 }, i + 1),
                        { token },
                    ),
                ),
            );

            for (const response of responses) {
                expect(response.body.result.isError).toBeUndefined();
            }
            expect(await stockOnHand()).toBe(before + calls);
        } finally {
            // Put the stock back, so the adjustments do not leak into later tests.
            const delta = before - (await stockOnHand());
            if (delta !== 0) {
                await postMcpConfirmed(
                    baseUrl(),
                    'admin',
                    callTool('adjust_stock', { variantId, locationId: stockLocationId, delta }, calls + 1),
                    { token },
                );
            }
        }
    });

    // #5652 — a fulfilment which commits while adjust_stock runs must not be overwritten by it. SQLite
    // and SQL.js have no row locks and run one write transaction at a time, so this needs a real database.
    it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
        'adjust_stock keeps the sale of a fulfilment which commits while it runs',
        async () => {
            const token = await adminAccessToken();
            const variants = connection.getRepository(adminCtx, ProductVariant);
            const stockLevel = () =>
                connection
                    .getRepository(adminCtx, StockLevel)
                    .findOneOrFail({ where: { productVariantId: variantId, stockLocationId } });
            // The seeded variants do not track inventory, and a fulfilment of an untracked variant
            // writes no sale, so there would be nothing for adjust_stock to overwrite.
            await variants.update(variantId, { trackInventory: GlobalFlag.TRUE });
            try {
                const { graphqlId } = await createSettledOrder(2);
                const lines = await orderLines(graphqlId);
                const before = await stockLevel();

                // The fulfilment writes its sale and then stays open, so adjust_stock starts while the
                // sale is not yet committed.
                const fulfilled = deferred();
                const fulfilmentMayCommit = deferred();
                const fulfilment = connection.withTransaction(
                    await server.app.get(RequestContextService).create({ apiType: 'admin' }),
                    async txCtx => {
                        const result = await server.app.get(OrderService).createFulfillment(txCtx, {
                            lines: lines.map(line => ({ orderLineId: line.id, quantity: line.quantity })),
                            handler: {
                                code: manualFulfillmentHandler.code,
                                arguments: [
                                    { name: 'method', value: 'Test Carrier' },
                                    { name: 'trackingCode', value: '' },
                                ],
                            },
                        });
                        expect(result).toHaveProperty('id');
                        fulfilled.resolve();
                        await fulfilmentMayCommit.promise;
                    },
                );
                await fulfilled.promise;

                const adjusted = postMcpConfirmed(
                    baseUrl(),
                    'admin',
                    callTool('adjust_stock', { variantId, locationId: stockLocationId, delta: 5 }, 1),
                    { token },
                );
                // There is no signal for "blocked inside the database", so a fixed wait gives the call
                // time to reach its read of the stock level before the fulfilment commits.
                await new Promise(resolve => setTimeout(resolve, 1000));
                fulfilmentMayCommit.resolve();
                await fulfilment;
                const response = await adjusted;

                expect(response.body.result.isError).toBeUndefined();
                const after = await stockLevel();
                // The sale released the 2 allocated units, which shows the fulfilment really moved stock.
                expect(after.stockAllocated).toBe(before.stockAllocated - 2);
                // Without the locked read the call read the stock level from before the sale and wrote
                // that figure plus 5, so the 2 units the fulfilment took came back.
                expect(after.stockOnHand).toBe(before.stockOnHand - 2 + 5);

                // Undo the adjustment, so the changed stock does not leak into later tests.
                await postMcpConfirmed(
                    baseUrl(),
                    'admin',
                    callTool('adjust_stock', { variantId, locationId: stockLocationId, delta: -5 }, 2),
                    { token },
                );
            } finally {
                await variants.update(variantId, { trackInventory: GlobalFlag.FALSE });
            }
        },
    );

    // #5652 — the first stock at a location has no StockLevel row to lock yet. On Postgres a locked read
    // which waited does not return a row inserted while it waited, and on MySQL and MariaDB core's write
    // looks the row up in the transaction's snapshot. A concurrent first adjustment at that location must
    // still apply its delta to the figure the other one committed.
    it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
        'adjust_stock keeps a concurrent first adjustment at a location without stock',
        async () => {
            const token = await adminAccessToken();
            // A location of the default Store, in which the grant adjusts stock
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { createStockLocation } = await adminClient
                .query(gql`
                    mutation {
                        createStockLocation(input: { name: "adjust-stock-new-location" }) {
                            id
                        }
                    }
                `)
                .finally(() => adminClient.setSalesChannelToken(null));
            const newLocationId = getIdStrategy(server.app.get(ConfigService)).decodeId(
                createStockLocation.id,
            );
            try {
                // A Dashboard user sets the first stock at the location to 3 and has not committed yet.
                const adjustedElsewhere = deferred();
                const elsewhereMayCommit = deferred();
                const elsewhere = connection.withTransaction(
                    await server.app.get(RequestContextService).create({ apiType: 'admin' }),
                    async txCtx => {
                        await server.app.get(ProductVariantService).update(txCtx, [
                            {
                                id: variantId,
                                stockLevels: [{ stockLocationId: newLocationId, stockOnHand: 3 }],
                            },
                        ]);
                        adjustedElsewhere.resolve();
                        await elsewhereMayCommit.promise;
                    },
                );
                await adjustedElsewhere.promise;

                const adjusted = postMcpConfirmed(
                    baseUrl(),
                    'admin',
                    callTool('adjust_stock', { variantId, locationId: newLocationId, delta: 1 }, 1),
                    { token },
                );
                // See the fulfilment test above for why a fixed wait.
                await new Promise(resolve => setTimeout(resolve, 1000));
                elsewhereMayCommit.resolve();
                await elsewhere;
                const response = await adjusted;

                expect(response.body.result.isError).toBeUndefined();
                const level = await connection.getRepository(adminCtx, StockLevel).findOneOrFail({
                    where: { productVariantId: variantId, stockLocationId: newLocationId },
                });
                // On Postgres the call otherwise started from 0 and set the stock to 1, losing the 3. On
                // MySQL and MariaDB core otherwise tried to insert the row again and the call failed.
                expect(level.stockOnHand).toBe(4);
            } finally {
                // Removing the location removes its stock levels, so they do not leak into later tests.
                await adminClient.query(
                    gql`
                        mutation DeleteNewStockLocation($id: ID!) {
                            deleteStockLocation(input: { id: $id }) {
                                result
                            }
                        }
                    `,
                    { id: createStockLocation.id },
                );
            }
        },
    );

    it('get_stock_levels refuses a variant that is not in the active store', async () => {
        const token = await adminAccessToken();
        // The seeded variant belongs to the default channel only, so once this grant is switched to the
        // second channel the variant is out of scope for it.
        const switched = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('set_active_store', { token: secondChannelToken }, 1),
            { token },
        );
        expect(switched.body.result.isError).toBeUndefined();

        const response = await postMcp(baseUrl(), 'admin', callTool('get_stock_levels', { variantId }, 2), {
            token,
        });

        expect(response.body.result.isError).toBe(true);
        expect(response.body.result.content[0].text).toContain(
            `Product variant ${String(variantId)} is not available in the active store.`,
        );
    });

    // #5626 — an entity id may be sent as a string, as MCP clients and models often do
    it('adjust_stock accepts the ids as strings', async () => {
        const token = await adminAccessToken();
        const stockLevel = () =>
            connection
                .getRepository(adminCtx, StockLevel)
                .findOneOrFail({ where: { productVariantId: variantId, stockLocationId } });
        const before = await stockLevel();

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool(
                'adjust_stock',
                {
                    variantId: String(variantId),
                    locationId: String(stockLocationId),
                    delta: 2,
                },
                1,
            ),
            { token },
        );
        try {
            expect(response.body.result.isError).toBeUndefined();
            expect((await stockLevel()).stockOnHand).toBe(before.stockOnHand + 2);
        } finally {
            // Undo the adjustment, so the changed stock does not leak into later tests.
            if (response.body.result && !response.body.result.isError) {
                await postMcpConfirmed(
                    baseUrl(),
                    'admin',
                    callTool('adjust_stock', { variantId, locationId: stockLocationId, delta: -2 }, 2),
                    { token },
                );
            }
        }
    });

    // #5626 — an entity id may be sent as a string, as MCP clients and models often do
    it('update_variant accepts the id as a string', async () => {
        const token = await adminAccessToken();
        try {
            const response = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_variant', { id: String(variantId), input: { enabled: false } }, 1),
                { token },
            );

            expect(response.body.result.isError).toBeUndefined();
            const variant = await connection
                .getRepository(adminCtx, ProductVariant)
                .findOneOrFail({ where: { id: variantId } });
            expect(variant.enabled).toBe(false);
        } finally {
            // Put the variant back, so the disabled state does not leak into later tests. The numeric id
            // works even when the string id does not.
            const restored = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_variant', { id: variantId, input: { enabled: true } }, 2),
                { token },
            );
            expect(restored.body.result?.isError).toBeUndefined();
        }
    });

    it('adjust_stock refuses a stock location that does not exist', async () => {
        const token = await adminAccessToken();
        const stockLevel = () =>
            connection
                .getRepository(adminCtx, StockLevel)
                .findOneOrFail({ where: { productVariantId: variantId, stockLocationId } });
        const before = await stockLevel();

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('adjust_stock', { variantId, locationId: 99999, delta: -5 }, 1),
            { token },
        );

        // An id nobody recognises has to come back as a mistake the caller can correct, rather than as
        // the generic failure an unhandled database error would produce.
        expect(response.body.result.isError).toBe(true);
        expect(response.body.result.content[0].text).toContain(
            'Stock location 99999 is not available in the active store.',
        );
        expect((await stockLevel()).stockOnHand).toBe(before.stockOnHand);
    });

    it('refund_order defaults to the first Settled payment and refunds its full remainder', async () => {
        const token = await adminAccessToken();
        const { orderId, paymentId } = await createSettledOrder();
        const paymentBefore = await connection
            .getRepository(adminCtx, Payment)
            .findOneOrFail({ where: { id: paymentId } });

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('refund_order', { id: orderId }, 1),
            { token },
        );

        expect(response.body.result.isError).toBeUndefined();
        // The answer is the refund in the same style as every other money-bearing result. A manual
        // payment has no handler to settle the refund, so core leaves it Pending.
        expect(response.body.result.structuredContent.refund).toMatchObject({
            state: 'Pending',
            total: paymentBefore.amount,
            currencyCode: defaultCurrencyCode,
            paymentId,
        });
        // A DB-level check that the payment was actually refunded, not just that the response echoed it.
        const paymentAfter = await connection
            .getRepository(adminCtx, Payment)
            .findOneOrFail({ where: { id: paymentId }, relations: { refunds: true } });
        expect(paymentAfter.refunds.reduce((sum, r) => sum + r.total, 0)).toBe(paymentBefore.amount);
    });

    it('refund_order defaults to the remaining refundable amount, not the order total, after a partial refund', async () => {
        const token = await adminAccessToken();
        const { orderId, paymentId } = await createSettledOrder();
        const paymentBefore = await connection
            .getRepository(adminCtx, Payment)
            .findOneOrFail({ where: { id: paymentId } });
        const partialAmount = Math.floor(paymentBefore.amount / 2);

        const partial = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('refund_order', { id: orderId, paymentId, amount: partialAmount }, 1),
            { token },
        );
        expect(partial.body.result.isError).toBeUndefined();
        expect(partial.body.result.structuredContent.refund).toMatchObject({ total: partialAmount });

        // Calling again with only the order id must default to the REMAINDER. Before the fix, the
        // default fell back to the order total, which now exceeds what's left on the payment, so
        // core would reject the call instead of refunding the rest.
        const remainder = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('refund_order', { id: orderId }, 2),
            { token },
        );
        expect(remainder.body.result.isError).toBeUndefined();
        expect(remainder.body.result.structuredContent.refund).toMatchObject({
            total: paymentBefore.amount - partialAmount,
        });

        const paymentAfter = await connection
            .getRepository(adminCtx, Payment)
            .findOneOrFail({ where: { id: paymentId }, relations: { refunds: true } });
        expect(paymentAfter.refunds.reduce((sum, r) => sum + r.total, 0)).toBe(paymentBefore.amount);
    });

    it('refund_order shows an earlier refund under the payment and names it when nothing is left to refund', async () => {
        const token = await adminAccessToken();
        const { orderId, paymentId } = await createSettledOrder();

        const first = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('refund_order', { id: orderId, reason: 'Damaged in transit' }, 1),
            { token },
        );
        expect(first.body.result.isError).toBeUndefined();
        const refund = first.body.result.structuredContent.refund;

        // Reading the order back shows the refund, so an agent can see the payment is spent before
        // trying to refund it again.
        const read = await postMcp(baseUrl(), 'admin', callTool('get_order', { id: orderId }, 2), { token });
        const payment = read.body.result.structuredContent.order.payments[0];
        expect(String(payment.id)).toBe(String(paymentId));
        expect(payment.refunds).toEqual([
            {
                id: refund.id,
                state: refund.state,
                total: refund.total,
                totalDecimal: refund.totalDecimal,
                reason: 'Damaged in transit',
            },
        ]);

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('refund_order', { id: orderId }, 3),
            { token },
        );
        expect(response.body.result.isError).toBe(true);
        expect(response.body.result.structuredContent).toMatchObject({
            __typename: 'RefundPaymentIdMissingError',
            errorCode: 'REFUND_PAYMENT_ID_MISSING_ERROR',
            message:
                `Payment ${String(paymentId)} has no refundable amount left: ${String(refund.totalDecimal)} of ` +
                `${String(payment.amountDecimal)} already refunded (${String(refund.state)}).`,
        });
    });

    it('create_fulfillment fulfills every line by default, including multi-line orders', async () => {
        const token = await adminAccessToken();
        const { orderId, graphqlId } = await createSettledOrder(1, secondVariantGraphqlId);
        const lines = await orderLines(graphqlId);

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('create_fulfillment', { id: orderId, method: 'Test Carrier' }, 1),
            { token },
        );

        expect(response.body.result.isError).toBeUndefined();
        expect(response.body.result.structuredContent.fulfillment).toEqual({
            id: expect.anything(),
            state: 'Pending',
            method: 'Test Carrier',
            trackingCode: '',
            lines: lines.map(line => ({ orderLineId: line.id, quantity: line.quantity })),
        });
        // Core creates the fulfillment in Pending, and the order only follows once the fulfillment
        // itself reaches Shipped. So the order is still exactly where it was.
        expect(response.body.result.structuredContent.order.state).toBe('PaymentSettled');
        expect(await orderState(graphqlId)).toBe('PaymentSettled');
    });

    // Core's createFulfillment takes no order id: it works out which orders to fulfill from the line
    // ids alone. Without this check, naming order A and passing a line of order B would fulfill B
    // while the answer showed A.
    it('create_fulfillment refuses a line that belongs to another order, and fulfills neither', async () => {
        const token = await adminAccessToken();
        const orderA = await createSettledOrder();
        const orderB = await createSettledOrder();
        const [lineOfB] = await orderLines(orderB.graphqlId);

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool(
                'create_fulfillment',
                {
                    id: orderA.orderId,
                    method: 'Test Carrier',
                    lines: [{ orderLineId: lineOfB.id, quantity: 1 }],
                },
                1,
            ),
            { token },
        );

        expect(response.body.result.isError).toBe(true);
        expect(response.body.result.content[0].text).toContain(String(lineOfB.id));
        expect(response.body.result.content[0].text).toContain(String(orderA.orderId));
        expect(await orderFulfillments(orderA.graphqlId)).toEqual([]);
        expect(await orderFulfillments(orderB.graphqlId)).toEqual([]);
    });

    it('create_fulfillment refuses a zero or negative quantity before core sees it', async () => {
        const token = await adminAccessToken();
        const { orderId, graphqlId } = await createSettledOrder();
        const [line] = await orderLines(graphqlId);
        const salesBefore = await connection.getRepository(adminCtx, Sale).count();

        for (const quantity of [-1, 0]) {
            const response = await postMcpConfirmed(
                baseUrl(),
                'admin',
                callTool(
                    'create_fulfillment',
                    {
                        id: orderId,
                        method: 'Test Carrier',
                        lines: [{ orderLineId: line.id, quantity }],
                    },
                    1,
                ),
                { token },
            );

            expect(response.body.result.isError).toBe(true);
            expect(response.body.result.content[0].text).toContain('quantity');
        }
        // A negative quantity used to reach core, which wrote a Sale stock movement for it.
        expect(await orderFulfillments(graphqlId)).toEqual([]);
        expect(await connection.getRepository(adminCtx, Sale).count()).toBe(salesBefore);
    });

    it('create_fulfillment without lines takes only what an earlier fulfillment left', async () => {
        const token = await adminAccessToken();
        const { orderId, graphqlId } = await createSettledOrder(2);
        const [line] = await orderLines(graphqlId);
        expect(line.quantity).toBe(2);

        const half = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool(
                'create_fulfillment',
                {
                    id: orderId,
                    method: 'Test Carrier',
                    lines: [{ orderLineId: line.id, quantity: 1 }],
                },
                1,
            ),
            { token },
        );
        expect(half.body.result.isError).toBeUndefined();
        expect(half.body.result.structuredContent.fulfillment.lines).toEqual([
            { orderLineId: line.id, quantity: 1 },
        ]);

        const rest = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('create_fulfillment', { id: orderId, method: 'Test Carrier' }, 2),
            { token },
        );
        expect(rest.body.result.isError).toBeUndefined();
        expect(rest.body.result.structuredContent.fulfillment.lines).toEqual([
            { orderLineId: line.id, quantity: 1 },
        ]);
        // Nothing is left, so the default line selection is empty and core says so.
        const nothingLeft = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('create_fulfillment', { id: orderId, method: 'Test Carrier' }, 3),
            { token },
        );
        expect(nothingLeft.body.result.isError).toBe(true);
        expect(nothingLeft.body.result.structuredContent).toMatchObject({
            __typename: 'EmptyOrderLineSelectionError',
            errorCode: 'EMPTY_ORDER_LINE_SELECTION_ERROR',
        });
    });

    it('create_fulfillment with state Shipped ships a fully fulfilled order', async () => {
        const token = await adminAccessToken();
        const { orderId, graphqlId } = await createSettledOrder();

        const response = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool('create_fulfillment', { id: orderId, method: 'Test Carrier', state: 'Shipped' }, 1),
            { token },
        );

        expect(response.body.result.isError).toBeUndefined();
        expect(response.body.result.structuredContent.fulfillment.state).toBe('Shipped');
        // Core's own follow-on transition, read back from the order the tool answers with.
        expect(response.body.result.structuredContent.order.state).toBe('Shipped');
        expect(await orderState(graphqlId)).toBe('Shipped');
    });

    it('get_order and list_orders both carry the fulfillments of an order', async () => {
        const token = await adminAccessToken();
        const { orderId, graphqlId } = await createSettledOrder();
        const [line] = await orderLines(graphqlId);

        const created = await postMcpConfirmed(
            baseUrl(),
            'admin',
            callTool(
                'create_fulfillment',
                { id: orderId, method: 'Test Carrier', trackingCode: 'TRACK-002' },
                1,
            ),
            { token },
        );
        expect(created.body.result.isError).toBeUndefined();
        const expected = {
            id: created.body.result.structuredContent.fulfillment.id,
            state: 'Pending',
            method: 'Test Carrier',
            trackingCode: 'TRACK-002',
            lines: [{ orderLineId: line.id, quantity: line.quantity }],
        };

        const single = await postMcp(baseUrl(), 'admin', callTool('get_order', { id: orderId }, 2), {
            token,
        });
        expect(single.body.result.isError).toBeUndefined();
        expect(single.body.result.structuredContent.order.fulfillments).toEqual([expected]);

        const listed = await postMcp(
            baseUrl(),
            'admin',
            callTool(
                'list_orders',
                { filter: { code: { eq: created.body.result.structuredContent.order.code } } },
                3,
            ),
            { token },
        );
        expect(listed.body.result.isError).toBeUndefined();
        expect(listed.body.result.structuredContent.items[0].fulfillments).toEqual([expected]);
    });

    describe('catalog, customer and order writes', () => {
        let assetIds: ID[];
        let customerGroupId: ID;
        let emptyProductId: ID;
        let secondCustomerEmail: string;
        let seededCustomerId: ID;

        beforeAll(async () => {
            const idStrategy = getIdStrategy(server.app.get(ConfigService));

            // The shared test data ships no assets, so `update_product` has nothing to
            // attach until two exist. They are created through AssetService rather than through
            // `upload_asset`, so that test does not depend on the tool it sits next to.
            const assetService = server.app.get(AssetService);
            assetIds = [];
            for (const name of ['mcp-asset-a.png', 'mcp-asset-b.png']) {
                const created = await assetService.createFromFileStream(
                    Readable.from(PIXEL_PNG),
                    name,
                    adminCtx,
                );
                // createFromFileStream answers either the Asset or a MimeTypeError.
                if (!('id' in created)) {
                    throw new Error(`Could not create asset fixture: ${JSON.stringify(created)}`);
                }
                assetIds.push(created.id);
            }

            const customers = await adminClient.query(gql`
                query AdminWriteToolCustomer {
                    customers(options: { take: 1 }) {
                        items {
                            id
                        }
                    }
                }
            `);
            const seededCustomerGraphqlId = customers.customers.items[0]?.id;
            if (!seededCustomerGraphqlId) {
                throw new Error('Expected at least one seeded customer');
            }
            seededCustomerId = idStrategy.decodeId(seededCustomerGraphqlId);

            // A second customer of this describe's own, so the email-conflict case below has an
            // address that genuinely belongs to someone else and does not depend on which other
            // tests in this file have run.
            secondCustomerEmail = `conflict-target-${Math.random().toString(36).slice(2)}@example.test`;
            await adminClient.query(
                gql`
                    mutation CreateConflictTargetCustomer($input: CreateCustomerInput!) {
                        createCustomer(input: $input) {
                            __typename
                            ... on Customer {
                                id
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
                        firstName: 'Conflict',
                        lastName: 'Target',
                        emailAddress: secondCustomerEmail,
                    },
                },
            );

            const group = await adminClient.query(
                gql`
                    mutation CreateMcpCustomerGroup($input: CreateCustomerGroupInput!) {
                        createCustomerGroup(input: $input) {
                            id
                        }
                    }
                `,
                { input: { name: 'MCP tool group', customerIds: [] } },
            );
            customerGroupId = idStrategy.decodeId(group.createCustomerGroup.id);

            // A product with no variants yet. `create_variant` cannot be tested against the seeded
            // product: that product already has a variant with no options, and a second variant with
            // no options would be a duplicate option combination, which Vendure refuses.
            const emptyProduct = await adminClient.query(
                gql`
                    mutation CreateEmptyProductForVariantTool($input: CreateProductInput!) {
                        createProduct(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        enabled: true,
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'MCP Variant Host',
                                slug: `mcp-variant-host-${Math.random().toString(36).slice(2, 8)}`,
                                description: '',
                            },
                        ],
                    },
                },
            );
            emptyProductId = idStrategy.decodeId(emptyProduct.createProduct.id);
        }, TEST_SETUP_TIMEOUT_MS);

        it('list_products pages through the catalog', async () => {
            const token = await adminAccessToken();

            // The catalog size is read from an unpaged call rather than hardcoded: other tests in
            // this file create products, so a fixed number would break as they are added.
            const all = await postMcp(baseUrl(), 'admin', callTool('list_products', {}, 1), { token });
            expect(all.body.result.isError).toBeUndefined();
            const catalog = all.body.result.structuredContent as {
                items: Array<{ id: ID; name: string }>;
                total: number;
                hasMore: boolean;
            };
            expect(catalog.total).toBeGreaterThan(1);
            expect(catalog.items).toHaveLength(catalog.total);
            expect(catalog.hasMore).toBe(false);

            const first = await postMcp(baseUrl(), 'admin', callTool('list_products', { limit: 1 }, 2), {
                token,
            });
            const firstPage = first.body.result.structuredContent as {
                items: Array<{ id: ID; name: string }>;
                total: number;
                hasMore: boolean;
            };
            expect(firstPage.items).toHaveLength(1);
            expect(firstPage.total).toBe(catalog.total);
            expect(firstPage.hasMore).toBe(true);

            const last = await postMcp(
                baseUrl(),
                'admin',
                callTool('list_products', { limit: 1, offset: catalog.total - 1 }, 3),
                { token },
            );
            const lastPage = last.body.result.structuredContent as {
                items: Array<{ id: ID; name: string }>;
                hasMore: boolean;
            };
            expect(lastPage.items[0].id).not.toBe(firstPage.items[0].id);
            expect(lastPage.hasMore).toBe(false);
        });

        it('update_customer changes the stored customer, and reports an email conflict as an error', async () => {
            const token = await adminAccessToken();

            const updated = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'update_customer',
                    { id: seededCustomerId, input: { firstName: 'Renamed', phoneNumber: '555-0100' } },
                    1,
                ),
                { token },
            );

            expect(updated.body.result.isError).toBeUndefined();
            expect(updated.body.result.structuredContent.customer).toMatchObject({
                firstName: 'Renamed',
                phoneNumber: '555-0100',
            });
            const stored = await connection
                .getRepository(adminCtx, Customer)
                .findOneByOrFail({ id: seededCustomerId });
            expect(stored.firstName).toBe('Renamed');

            // Moving this customer onto another customer's email address returns a typed Vendure
            // error result. The customer tools hand that back the way the order tools do, so the
            // call fails and the caller can read the errorCode.
            const conflict = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'update_customer',
                    { id: seededCustomerId, input: { emailAddress: secondCustomerEmail } },
                    2,
                ),
                { token },
            );
            expect(conflict.body.result.isError).toBe(true);
            expect(conflict.body.result.structuredContent).toMatchObject({
                errorCode: 'EMAIL_ADDRESS_CONFLICT_ERROR',
            });
            const afterConflict = await connection
                .getRepository(adminCtx, Customer)
                .findOneByOrFail({ id: seededCustomerId });
            expect(afterConflict.emailAddress).not.toBe(secondCustomerEmail);
        });

        it('update_product writes the new name and enabled state', async () => {
            const token = await adminAccessToken();

            const updated = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'update_product',
                    {
                        id: productId,
                        input: {
                            enabled: false,
                            translations: [{ languageCode: 'en', name: 'Renamed Test Product' }],
                        },
                    },
                    1,
                ),
                { token },
            );

            expect(updated.body.result.isError).toBeUndefined();
            expect(updated.body.result.structuredContent.product).toMatchObject({
                name: 'Renamed Test Product',
            });

            // Read back through a second tool call, so this proves a write rather than an echo.
            const read = await postMcp(baseUrl(), 'admin', callTool('get_product', { id: productId }, 2), {
                token,
            });
            expect(read.body.result.structuredContent.product.name).toBe('Renamed Test Product');

            // Put the product back, so the disabled state does not leak into later tests.
            await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'update_product',
                    {
                        id: productId,
                        input: {
                            enabled: true,
                            translations: [{ languageCode: 'en', name: 'Test Product' }],
                        },
                    },
                    3,
                ),
                { token },
            );
        });

        it('update_product refuses a custom field it may not write', async () => {
            const token = await adminAccessToken();
            const update = (customFields: Record<string, unknown>, id: number) =>
                postMcp(
                    baseUrl(),
                    'admin',
                    callTool('update_product', { id: productId, input: { customFields } }, id),
                    { token },
                );

            // The plugin refuses internal fields.
            const internal = await update({ internalCode: 'ops-1' }, 1);
            expect(internal.body.result.isError).toBe(true);
            expect(internal.body.result.content[0].text).toContain('internalCode');

            // Core's validator, which the plugin calls, refuses readonly fields.
            const readonly = await update({ lockedCode: 'locked' }, 2);
            expect(readonly.body.result.isError).toBe(true);
            expect(readonly.body.result.content[0].text).toContain('lockedCode');
        });

        it('get_product returns a custom field written by update_product', async () => {
            const token = await adminAccessToken();
            try {
                const updated = await postMcp(
                    baseUrl(),
                    'admin',
                    callTool(
                        'update_product',
                        { id: productId, input: { customFields: { material: 'Matte' } } },
                        1,
                    ),
                    { token },
                );
                expect(updated.body.result.isError).toBeUndefined();

                const read = await postMcp(
                    baseUrl(),
                    'admin',
                    callTool('get_product', { id: productId }, 2),
                    { token },
                );
                expect(read.body.result.isError).toBeUndefined();
                expect(read.body.result.structuredContent.product.customFields).toMatchObject({
                    material: 'Matte',
                });
            } finally {
                await connection.getRepository(adminCtx, Product).update(productId, {
                    customFields: { material: null },
                });
            }
        });

        // #5656 — a tool returns the custom fields its caller may read
        it('get_product returns the custom fields, but not an internal one', async () => {
            const token = await adminAccessToken();
            const translation = { base: { id: productId }, languageCode: LanguageCode.en };
            await connection.getRepository(adminCtx, Product).update(productId, {
                customFields: {
                    internalCode: 'X-1',
                    lockedCode: 'L-1',
                    material: 'Oak',
                    margin: 40,
                    bundleVariantId: variantId,
                    launchedAt: new Date('2026-01-02T03:04:05.000Z'),
                    restockDates: [new Date('2026-02-01T00:00:00.000Z')],
                },
            });
            await connection
                .getRepository(adminCtx, ProductTranslation)
                .update(translation, { customFields: { tagline: 'Sit well' } });
            try {
                const response = await postMcp(
                    baseUrl(),
                    'admin',
                    callTool('get_product', { id: productId }, 1),
                    { token },
                );

                expect(response.body.result.isError).toBeUndefined();
                expect(response.body.result.structuredContent.product.customFields).toEqual({
                    lockedCode: 'L-1',
                    material: 'Oak',
                    tagline: 'Sit well',
                    margin: 40,
                    bundleVariantId: variantId,
                    launchedAt: '2026-01-02T03:04:05.000Z',
                    restockDates: ['2026-02-01T00:00:00.000Z'],
                });
            } finally {
                await connection.getRepository(adminCtx, Product).update(productId, {
                    customFields: {
                        internalCode: null,
                        lockedCode: null,
                        material: null,
                        margin: null,
                        bundleVariantId: null,
                        launchedAt: null,
                        restockDates: null,
                    },
                });
                await connection
                    .getRepository(adminCtx, ProductTranslation)
                    .update(translation, { customFields: { tagline: null } });
            }
        });

        // #5656 — a custom field with requiresPermission is returned only to a caller who holds it
        it('get_customer returns a permission-gated custom field only to a caller with the permission', async () => {
            const read = async (token: string) => {
                const response = await postMcp(
                    baseUrl(),
                    'admin',
                    callTool('get_customer', { id: seededCustomerId }, 1),
                    { token },
                );
                expect(response.body.result.isError).toBeUndefined();
                return response.body.result.structuredContent.customer.customFields;
            };
            await connection.getRepository(adminCtx, Customer).update(seededCustomerId, {
                customFields: { loyaltyTier: 'Gold', creditLimit: 500 },
            });
            try {
                expect(await read(await adminAccessToken())).toEqual({
                    loyaltyTier: 'Gold',
                    creditLimit: 500,
                });
                // This administrator may read customers, but does not hold ReadSettings.
                expect(await read(await adminAccessToken(limitedAdminToken))).toEqual({
                    loyaltyTier: 'Gold',
                });
            } finally {
                await connection.getRepository(adminCtx, Customer).update(seededCustomerId, {
                    customFields: { loyaltyTier: null, creditLimit: null },
                });
            }
        });

        it('update_variant writes the new price and SKU', async () => {
            const token = await adminAccessToken();

            const updated = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_variant', { id: variantId, input: { price: 4242, sku: 'MCP-SKU-1' } }, 1),
                { token },
            );

            expect(updated.body.result.isError).toBeUndefined();
            expect(updated.body.result.structuredContent.variant).toMatchObject({
                sku: 'MCP-SKU-1',
                price: 4242,
            });

            const stored = await connection
                .getRepository(adminCtx, ProductVariant)
                .findOneByOrFail({ id: variantId });
            expect(stored.sku).toBe('MCP-SKU-1');
        });

        it('update_variant refuses stockOnHand and leaves stock to adjust_stock', async () => {
            const token = await adminAccessToken();

            const refused = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_variant', { id: variantId, input: { stockOnHand: 5 } }, 1),
                { token },
            );

            expect(refused.body.result.isError).toBe(true);
            expect(refused.body.result.content[0].text).toContain('stockOnHand');
        });

        it('create_variant adds a variant to an existing product', async () => {
            const token = await adminAccessToken();
            const sku = `MCP-NEW-${Math.random().toString(36).slice(2, 8)}`;

            const created = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'create_variant',
                    {
                        productId: emptyProductId,
                        input: {
                            sku,
                            price: 1999,
                            stockOnHand: 40,
                            translations: [{ languageCode: 'en', name: 'MCP Extra Variant' }],
                        },
                    },
                    1,
                ),
                { token },
            );

            expect(created.body.result.isError).toBeUndefined();
            // `stockOnHand` in the answer is what lets an agent confirm the stock it asked for was written.
            expect(created.body.result.structuredContent.variant).toMatchObject({
                sku,
                name: 'MCP Extra Variant',
                stockOnHand: 40,
            });

            const stored = await connection
                .getRepository(adminCtx, ProductVariant)
                .findOneOrFail({ where: { sku }, relations: { product: true } });
            expect(String(stored.product.id)).toBe(String(emptyProductId));
        });

        it('create_variant refuses a fractional price and an unknown trackInventory value', async () => {
            const token = await adminAccessToken();
            const create = (input: Record<string, unknown>, id: number) =>
                postMcp(
                    baseUrl(),
                    'admin',
                    callTool(
                        'create_variant',
                        {
                            productId: emptyProductId,
                            input: {
                                sku: `MCP-REFUSED-${id}`,
                                translations: [{ languageCode: 'en', name: 'MCP Refused Variant' }],
                                ...input,
                            },
                        },
                        id,
                    ),
                    { token },
                );

            // A price is a whole number of minor units, so 19.99 would have been stored as 19.
            const fractionalPrice = await create({ price: 19.99 }, 1);
            expect(fractionalPrice.body.result.isError).toBe(true);
            expect(fractionalPrice.body.result.content[0].text).toContain('price');

            // trackInventory is an enum, so lower case is refused here rather than stored as an unknown value.
            const wrongCase = await create({ trackInventory: 'true' }, 2);
            expect(wrongCase.body.result.isError).toBe(true);
            expect(wrongCase.body.result.content[0].text).toContain('trackInventory');
        });

        it('update_product sets the asset list and the featured asset', async () => {
            const token = await adminAccessToken();

            const updated = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'update_product',
                    { id: productId, input: { assetIds, featuredAssetId: assetIds[1] } },
                    1,
                ),
                { token },
            );

            expect(updated.body.result.isError).toBeUndefined();
            const stored = await connection.getRepository(adminCtx, Product).findOneOrFail({
                where: { id: productId },
                relations: { assets: true, featuredAsset: true },
            });
            expect(stored.assets.map(entry => String(entry.assetId)).sort()).toEqual(
                assetIds.map(String).sort(),
            );
            expect(String(stored.featuredAsset.id)).toBe(String(assetIds[1]));
        });

        it('add_note_to_order writes a history entry against the order', async () => {
            const token = await adminAccessToken();
            const order = await createDraftOrder();

            const noted = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'add_note_to_order',
                    { id: order.id, note: 'Called the customer', isPublic: true },
                    1,
                ),
                { token },
            );

            expect(noted.body.result.isError).toBeUndefined();
            expect(noted.body.result.structuredContent.order.id).toBeDefined();
            const stored = await adminClient.query(
                gql`
                    query McpOrderNotes($id: ID!, $type: String!) {
                        order(id: $id) {
                            history(options: { filter: { type: { eq: $type } } }) {
                                items {
                                    type
                                    isPublic
                                    data
                                }
                            }
                        }
                    }
                `,
                { id: order.graphqlId, type: 'ORDER_NOTE' },
            );
            const notes = stored.order.history.items as Array<{
                isPublic: boolean;
                data: { note?: string };
            }>;
            expect(notes).toHaveLength(1);
            expect(notes[0].data.note).toBe('Called the customer');
            // isPublic reaches the stored entry — it decides whether the shopper can read the note.
            expect(notes[0].isPublic).toBe(true);
        });

        it('add_customer_to_group puts the customer in the group', async () => {
            const token = await adminAccessToken();

            const added = await postMcp(
                baseUrl(),
                'admin',
                callTool(
                    'add_customer_to_group',
                    { customerId: seededCustomerId, groupId: customerGroupId },
                    1,
                ),
                { token },
            );

            expect(added.body.result.isError).toBeUndefined();
            // The tool holds UpdateCustomerGroup, not ReadCustomer, so the answer names the customer
            // by id and lists its groups. It carries no email address, names or phone number.
            expect(added.body.result.structuredContent).toEqual({
                customerId: seededCustomerId,
                groups: [{ id: customerGroupId, name: 'MCP tool group' }],
            });

            const members = await adminClient.query(
                gql`
                    query McpGroupMembers($id: ID!) {
                        customerGroup(id: $id) {
                            customers {
                                items {
                                    id
                                }
                            }
                        }
                    }
                `,
                { id: customerGroupId },
            );
            const idStrategy = getIdStrategy(server.app.get(ConfigService));
            const memberIds = (members.customerGroup.customers.items as Array<{ id: string }>).map(customer =>
                String(idStrategy.decodeId(customer.id)),
            );
            expect(memberIds).toContain(String(seededCustomerId));
        });

        it('add_customer_to_group refuses an unknown customer', async () => {
            const token = await adminAccessToken();

            const response = await postMcp(
                baseUrl(),
                'admin',
                callTool('add_customer_to_group', { customerId: 999999, groupId: customerGroupId }, 1),
                { token },
            );

            // Core's addCustomersToGroup drops an id it cannot resolve without saying so, which
            // would make this look like it worked.
            expect(response.body.result.isError).toBe(true);
            expect(response.body.result.content[0].text).toContain('No Customer with the id');
        });

        it('list_customer_groups returns the group id add_customer_to_group needs', async () => {
            const token = await adminAccessToken();

            const listed = await postMcp(baseUrl(), 'admin', callTool('list_customer_groups', {}, 1), {
                token,
            });

            expect(listed.body.result.isError).toBeUndefined();
            const result = listed.body.result.structuredContent as {
                items: Array<{ id: ID; name: string }>;
                total: number;
            };
            expect(result.total).toBeGreaterThanOrEqual(1);
            expect(result.items.find(group => String(group.id) === String(customerGroupId))).toMatchObject({
                name: 'MCP tool group',
            });
        });

        it('update_order_state gates the transition behind confirm, then performs it', async () => {
            const token = await adminAccessToken();
            const order = await createDraftOrder();

            const preview = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_order_state', { id: order.id, state: 'Cancelled' }, 1),
                { token },
            );
            expect(preview.body.result.isError).toBeUndefined();
            const digest = consentDigestOf(preview);
            expect(preview.body.result.structuredContent).toEqual({
                status: 'incomplete',
                preview: expect.stringMatching(
                    new RegExp(
                        `^Move order \\S+ \\(id ${order.id}, state Draft, .*\\) from Draft to Cancelled\\.$`,
                    ),
                ),
                needs: [
                    {
                        kind: 'consent',
                        consent: 'confirm',
                        description: expect.stringMatching(/^Approve this destructive action: Move order /),
                        digest,
                        preview: preview.body.result.structuredContent.preview,
                    },
                ],
            });
            expect(await orderState(order.graphqlId)).toBe('Draft');

            // The old boolean confirmation is refused.
            const legacy = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_order_state', { id: order.id, state: 'Cancelled', confirm: true }, 2),
                { token },
            );
            expect(legacy.body.result.isError).toBe(true);
            expect(legacy.body.result.content[0].text).toMatch(/"confirm" must be the consent digest/);
            // So is the digest for another target.
            const otherTarget = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_order_state', { id: order.id, state: 'AddingItems', confirm: digest }, 3),
                { token },
            );
            expect(otherTarget.body.result.structuredContent.status).toBe('incomplete');
            expect(await orderState(order.graphqlId)).toBe('Draft');

            const confirmed = await postMcp(
                baseUrl(),
                'admin',
                callTool('update_order_state', { id: order.id, state: 'Cancelled', confirm: digest }, 4),
                { token },
            );
            expect(confirmed.body.result.isError).toBeUndefined();
            expect(confirmed.body.result.structuredContent.order.state).toBe('Cancelled');
            expect(await orderState(order.graphqlId)).toBe('Cancelled');
        });

        describe('upload_asset', () => {
            let fileServer: Awaited<ReturnType<typeof startAssetFileServer>>;

            beforeAll(async () => {
                fileServer = await startAssetFileServer();
            });

            afterAll(async () => {
                await fileServer.close();
            });

            const assetRepo = () => connection.getRepository(adminCtx, Asset);

            /** Calls the tool over HTTP the way an MCP client does, with a fresh admin grant. */
            async function callUploadAsset(args: Record<string, unknown>, consentToken?: string) {
                const token = await adminAccessToken(consentToken ?? superAdminToken);
                return postMcp(baseUrl(), 'admin', callTool('upload_asset', args, 1), { token });
            }

            it('stores the asset and answers with the stored asset, not the entity', async () => {
                const fetchesBefore = fileServer.requestCount('/pixel.png');
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset({ url: `${fileServer.baseUrl}/pixel.png` });

                expect(response.body.result.isError).toBeUndefined();
                const asset = response.body.result.structuredContent.asset;
                // The fields McpToolSerializerService picks, and nothing else. The Asset entity
                // itself cannot be sent: it carries `translations`, each translation points back
                // at an Asset, and JSON.stringify refuses that loop.
                expect(Object.keys(asset).sort()).toEqual([
                    'fileSize',
                    'focalPoint',
                    'height',
                    'id',
                    'mimeType',
                    'name',
                    'preview',
                    'source',
                    'type',
                    'width',
                ]);
                expect(asset).toMatchObject({ name: 'pixel.png', mimeType: 'image/png', type: 'IMAGE' });
                expect(asset.source).toContain('pixel');
                expect(asset.preview).toContain('pixel');
                // `width`, `height` and `fileSize` go unasserted on purpose: the testing asset
                // storage strategy answers every read with a fixed 48x48 placeholder, so those
                // three describe the placeholder rather than the uploaded file.

                expect(fileServer.requestCount('/pixel.png')).toBe(fetchesBefore + 1);
                expect(await assetRepo().count()).toBe(countBefore + 1);
                const [newest] = await assetRepo().find({ order: { id: 'DESC' }, take: 1 });
                expect(newest.source).toBe(asset.source);
            });

            // #5661 — as for an Asset created with the createAssets mutation, subscribers learn of the new Asset
            it('publishes an AssetEvent for the created asset, and none for a refused upload', async () => {
                const event = firstValueFrom(server.app.get(EventBus).ofType(AssetEvent).pipe(timeout(5000)));

                // Refused before the asset is stored, so the first event must belong to the next upload.
                const refused = await callUploadAsset({ url: `${fileServer.baseUrl}/notes.txt` });
                const response = await callUploadAsset({ url: `${fileServer.baseUrl}/pixel.png?event=1` });

                expect(refused.body.result.isError).toBe(true);
                expect(response.body.result.isError).toBeUndefined();
                const published = await event;
                expect(published.type).toBe('created');
                expect(String(published.entity.id)).toBe(
                    String(response.body.result.structuredContent.asset.id),
                );
            });

            it('names the asset from the URL path and drops the query string', async () => {
                const response = await callUploadAsset({ url: `${fileServer.baseUrl}/pixel.png?v=2` });

                expect(response.body.result.isError).toBeUndefined();
                expect(response.body.result.structuredContent.asset.name).toBe('pixel.png');
            });

            it('refuses a file type the store does not permit, and stores nothing', async () => {
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset({ url: `${fileServer.baseUrl}/notes.txt` });

                expect(response.body.result.isError).toBe(true);
                expect(response.body.result.content[0].text).toBe(
                    'Unsupported asset file type for "notes.txt": text/plain',
                );
                expect(await assetRepo().count()).toBe(countBefore);
            });

            it('answers a source URL that 404s with the fixed message, and stores nothing', async () => {
                const fetchesBefore = fileServer.requestCount('/gone.png');
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset({ url: `${fileServer.baseUrl}/gone.png` });

                expect(response.body.result.isError).toBe(true);
                expect(response.body.result.content[0].text).toBe(UNFETCHABLE_URL_MESSAGE);
                // Exactly one request: the plugin makes none of its own, and the strategy's retries
                // re-await the promise it already settled rather than asking again. A further request
                // would skip the address check the strategy makes before it fetches.
                expect(fileServer.requestCount('/gone.png')).toBe(fetchesBefore + 1);
                expect(await assetRepo().count()).toBe(countBefore);
            });

            it('does not follow a redirect, and stores nothing', async () => {
                // The import strategy refuses anything that is not a 200, redirects included: a
                // redirect target would otherwise be fetched without the address check that keeps
                // this tool off private networks.
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset({ url: `${fileServer.baseUrl}${REDIRECT_PATH}` });

                expect(response.body.result.isError).toBe(true);
                expect(response.body.result.content[0].text).toBe(UNFETCHABLE_URL_MESSAGE);
                expect(await assetRepo().count()).toBe(countBefore);
            });

            it('refuses a URL that is not http or https, and stores nothing', async () => {
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset({ url: 'file:///etc/passwd' });

                // A UserInputError is caller-safe, so its own message comes back rather than the
                // generic internal-failure text.
                expect(response.body.result.isError).toBe(true);
                expect(response.body.result.content[0].text).toContain(
                    'Unsupported asset URL scheme (only http and https URLs are allowed)',
                );
                expect(await assetRepo().count()).toBe(countBefore);
            });

            it('is not callable by an administrator without CreateAsset, and stores nothing', async () => {
                // Direct mode leaves an unpermitted tool out of the exposed set, so the SDK
                // rejects the call as an unknown tool before the registry sees it: a top-level
                // JSON-RPC error and no tool result. The registry's own permission check is a
                // separate path, covered for every tool by the tests above.
                const countBefore = await assetRepo().count();

                const response = await callUploadAsset(
                    { url: `${fileServer.baseUrl}/pixel.png` },
                    limitedAdminToken,
                );

                expect(response.body.error).toBeDefined();
                expect(response.body.result).toBeUndefined();
                expect(await assetRepo().count()).toBe(countBefore);
            });
        });
    });
});

describe('MCP built-in admin tools (discovery mode)', () => {
    const options: McpPluginOptions = {
        toolExposure: 'discovery',
        oauth: { tokenSecret: TOKEN_SECRET },
        // The per-user budget is off for the reason given in the direct-mode suite above.
        rateLimits: { oauthIp: false, perUser: { rpm: 0 } },
    };
    const config = mergeConfig(testConfig(), { plugins: [McpPlugin.init(options)] });
    const { server, adminClient } = createTestEnvironment(config);
    const baseUrl = () => `http://localhost:${config.apiOptions.port}`;

    let superAdminToken: string;
    let limitedAdminToken: string;

    beforeAll(async () => {
        McpPlugin.init(options);
        await server.init(testServerInit);
        await adminClient.asSuperAdmin();
        superAdminToken = adminClient.getAuthToken();
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        limitedAdminToken = await provisionLimitedAdmin(
            adminClient,
            activeScope.store.id,
            `${baseUrl()}/${config.apiOptions.adminApiPath ?? 'admin-api'}`,
        );
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function adminAccessToken(): Promise<string> {
        const flow = await runAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            superAdminToken,
        });
        return flow.access_token;
    }

    async function createDraftOrder(): Promise<ID> {
        const result = await adminClient.query(gql`
            mutation {
                createDraftOrder {
                    id
                }
            }
        `);
        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        return idStrategy.decodeId(result.createDraftOrder.id);
    }

    it('exposes exactly the two discovery meta-tools (single execute_tool)', async () => {
        const token = await adminAccessToken();
        const response = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });
        expect(response.body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
            'execute_tool',
            'search_tools',
        ]);
    });

    it('gates a destructive tool via execute_tool, then runs it with the consent digest', async () => {
        const token = await adminAccessToken();
        const orderId = await createDraftOrder();

        const preview = await postMcp(
            baseUrl(),
            'admin',
            callTool('execute_tool', { name: 'cancel_order', arguments: { id: orderId } }, 1),
            { token },
        );
        expect(preview.body.result.isError).toBeUndefined();
        expect(preview.body.result.structuredContent).toMatchObject({ status: 'incomplete' });
        expect(preview.body.result.content[0].text).toContain('call "execute_tool" again for "cancel_order"');

        const confirmed = await postMcp(
            baseUrl(),
            'admin',
            withConsent(
                callTool('execute_tool', { name: 'cancel_order', arguments: { id: orderId } }, 2),
                consentDigestOf(preview) ?? '',
            ),
            { token },
        );
        expect(confirmed.body.result.isError).toBe(true);
        // Through the discovery funnel too, the digest reaches the real cancelOrder: an empty draft
        // has no lines to cancel, so the concrete EmptyOrderLineSelectionError union comes back — not
        // the confirmation gate.
        expect(confirmed.body.result.structuredContent).toMatchObject({
            __typename: 'EmptyOrderLineSelectionError',
            errorCode: 'EMPTY_ORDER_LINE_SELECTION_ERROR',
        });
    });

    // search_tools is the only way an agent finds anything in discovery mode, which is the mode for
    // hosts with a small tool cap. If it ignored permissions it would advertise tools every call
    // would then refuse. Direct mode's equivalent assertion is
    // 'filters tools a caller lacks permission for and rejects them at call time' above.
    it('search_tools omits the tools the calling administrator has no permission for', async () => {
        const superAdminSearch = await postMcp(
            baseUrl(),
            'admin',
            callTool('search_tools', { query: 'customers orders', limit: 50 }, 1),
            { token: await adminAccessToken() },
        );
        const superAdminNames = (
            superAdminSearch.body.result.structuredContent.tools as Array<{ name: string }>
        ).map(tool => tool.name);
        // The comparison is what makes this test mean something: the same query must reach both
        // tools for a superadmin, or the limited administrator's missing result proves nothing.
        expect(superAdminNames).toContain('list_customers');
        expect(superAdminNames).toContain('list_orders');

        const limitedFlow = await runAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            superAdminToken: limitedAdminToken,
        });
        const limitedSearch = await postMcp(
            baseUrl(),
            'admin',
            callTool('search_tools', { query: 'customers orders', limit: 50 }, 2),
            { token: limitedFlow.access_token },
        );
        expect(limitedSearch.body.result.isError).toBeUndefined();
        const limitedNames = (
            limitedSearch.body.result.structuredContent.tools as Array<{ name: string }>
        ).map(tool => tool.name);
        // ReadCustomer is held, ReadOrder is not.
        expect(limitedNames).toContain('list_customers');
        expect(limitedNames).not.toContain('list_orders');
    });

    it('rejects an unpermitted tool at call time through the execute_tool funnel (defense-in-depth)', async () => {
        // The single execute_tool meta-tool routes every call through the registry funnel, which
        // re-checks permissions even for tools the caller was never shown — so a ReadCustomer-only
        // grant is denied list_orders with an isError result, not silently allowed.
        const flow = await runAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            superAdminToken: limitedAdminToken,
        });
        const denied = await postMcp(
            baseUrl(),
            'admin',
            callTool('execute_tool', { name: 'list_orders', arguments: {} }, 1),
            { token: flow.access_token },
        );
        expect(denied.body.result.isError).toBe(true);
        expect(denied.body.result.content[0].text).toMatch(/permission/i);
    });
});

/**
 * Hides one customer from every query and refuses any tool that needs ReadCustomerGroup.
 *
 * The hidden id is stored per request context in a WeakMap, as real strategies do. A query made
 * with a context that `prepareAccessControl` never saw finds nothing there and is not filtered.
 */
class HideOneCustomerStrategy extends DefaultEntityAccessControlStrategy {
    hiddenCustomerId: ID | undefined;
    private hiddenIdByCtx = new WeakMap<RequestContext, ID>();

    async canAccess(ctx: RequestContext, permissions: Permission[]): Promise<boolean> {
        if (permissions.includes(Permission.ReadCustomerGroup)) {
            return false;
        }
        return super.canAccess(ctx, permissions);
    }

    prepareAccessControl(ctx: RequestContext): Promise<void> {
        if (this.hiddenCustomerId != null) {
            this.hiddenIdByCtx.set(ctx, this.hiddenCustomerId);
        }
        return Promise.resolve();
    }

    applyAccessControl(
        qb: SelectQueryBuilder<VendureEntity>,
        entityType: new (...args: any[]) => VendureEntity,
        ctx: RequestContext,
    ): void {
        const hiddenId = this.hiddenIdByCtx.get(ctx);
        if (entityType === Customer && hiddenId != null) {
            qb.andWhere(`${qb.alias}.id != :aclHiddenCustomerId`, { aclHiddenCustomerId: hiddenId });
        }
    }
}

describe('MCP built-in admin tools (entity access control strategy)', () => {
    const strategy = new HideOneCustomerStrategy();
    const options: McpPluginOptions = {
        oauth: { tokenSecret: TOKEN_SECRET },
        // The per-user budget is off for the reason given in the direct-mode suite above.
        rateLimits: { oauthIp: false, perUser: { rpm: 0 } },
    };
    const config = mergeConfig(testConfig(), {
        authOptions: { entityAccessControlStrategy: strategy },
        plugins: [McpPlugin.init(options)],
    });
    const { server, adminClient } = createTestEnvironment(config);
    const baseUrl = () => `http://localhost:${config.apiOptions.port}`;

    let connection: TransactionalConnection;
    let visibleCustomerId: ID;
    let hiddenCustomerId: ID;
    let token: string;

    beforeAll(async () => {
        McpPlugin.init(options);
        await server.init(testServerInit);
        await adminClient.asSuperAdmin();
        connection = server.app.get(TransactionalConnection);
        const idStrategy = getIdStrategy(server.app.get(ConfigService));

        const createCustomer = async (lastName: string): Promise<ID> => {
            const { createCustomer: created } = await adminClient.query(
                gql`
                    mutation CreateAccessControlCustomer($input: CreateCustomerInput!) {
                        createCustomer(input: $input) {
                            ... on Customer {
                                id
                            }
                        }
                    }
                `,
                {
                    input: {
                        firstName: 'Access',
                        lastName,
                        emailAddress: `${lastName.toLowerCase()}-${Math.random().toString(36).slice(2)}@example.test`,
                    },
                },
            );
            return idStrategy.decodeId(created.id);
        };
        visibleCustomerId = await createCustomer('Visible');
        hiddenCustomerId = await createCustomer('Hidden');
        strategy.hiddenCustomerId = hiddenCustomerId;

        const flow = await runAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            superAdminToken: adminClient.getAuthToken(),
        });
        token = flow.access_token;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function storedLastName(customerId: ID): Promise<string> {
        const customer = await connection.rawConnection
            .getRepository(Customer)
            .findOneByOrFail({ id: customerId });
        return customer.lastName;
    }

    it('hides a tool that canAccess refuses from tools/list, so it cannot be called', async () => {
        const listed = await postMcp(baseUrl(), 'admin', rpc('tools/list', {}, 1), { token });
        const names = (listed.body.result.tools as Array<{ name: string }>).map(tool => tool.name);
        expect(names).toContain('list_customers');
        expect(names).not.toContain('list_customer_groups');

        // The SDK only knows the listed tools, so it rejects this call as an unknown tool before
        // the registry sees it. The registry's own refusal is covered by its unit spec.
        const refused = await postMcp(baseUrl(), 'admin', callTool('list_customer_groups', {}, 2), {
            token,
        });
        expect(refused.body.error).toBeDefined();
        expect(refused.body.result).toBeUndefined();
    });

    it('filters the rows a readonly tool returns', async () => {
        const response = await postMcp(
            baseUrl(),
            'admin',
            callTool('list_customers', { filter: { firstName: { eq: 'Access' } } }, 1),
            { token },
        );
        expect(response.body.result.isError).toBeUndefined();
        const ids = (response.body.result.structuredContent.items as Array<{ id: ID }>).map(item =>
            String(item.id),
        );
        expect(ids).toContain(String(visibleCustomerId));
        expect(ids).not.toContain(String(hiddenCustomerId));
    });

    it('filters the rows a writing tool can load, so it cannot change a hidden customer', async () => {
        const allowed = await postMcp(
            baseUrl(),
            'admin',
            callTool('update_customer', { id: visibleCustomerId, input: { lastName: 'Renamed' } }, 1),
            { token },
        );
        expect(allowed.body.result.isError).toBeUndefined();
        expect(await storedLastName(visibleCustomerId)).toBe('Renamed');

        const refused = await postMcp(
            baseUrl(),
            'admin',
            callTool('update_customer', { id: hiddenCustomerId, input: { lastName: 'Renamed' } }, 2),
            { token },
        );
        expect(refused.body.result.isError).toBe(true);
        expect(refused.body.result.content[0].text).toMatch(/No Customer with the id/);
        expect(await storedLastName(hiddenCustomerId)).toBe('Hidden');
    });
});
