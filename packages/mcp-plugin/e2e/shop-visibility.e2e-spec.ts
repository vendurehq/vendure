import { INestApplicationContext } from '@nestjs/common';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    Buyer,
    BuyerVisibilityResult,
    BuyerVisibilityService,
    BuyerVisibilityStrategy,
    ConfigService,
    DeepPartial,
    EntityId,
    ID,
    mergeConfig,
    PluginCommonModule,
    ProductStore,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import { Column, Entity, Index } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { McpPlugin } from '../src/plugin';

import { callTool, postMcp } from './utils/mcp-http-client';
import { runShopAuthorizationCodeFlow } from './utils/oauth-test-client';
import { getIdStrategy, testServerInit } from './utils/test-server';

const TOKEN_SECRET = 'shop-visibility-secret-00000000000000000';
const getIssuer = () => String(McpPlugin.options.oauth?.issuer);

@Entity()
@Index('IDX_mcp_test_buyer_vis_key_variant', ['key', 'variantId'])
@Index('IDX_mcp_test_buyer_vis_variant_key', ['variantId', 'key'])
class McpTestBuyerVisibilityMember extends VendureEntity {
    constructor(input?: DeepPartial<McpTestBuyerVisibilityMember>) {
        super(input);
    }

    @Column()
    key: string;

    @EntityId()
    variantId: ID;
}

class McpTestBuyerVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'mcp-test-buyer-visibility';

    async getVisibility(_ctx: RequestContext, input: { buyer: Buyer }): Promise<BuyerVisibilityResult> {
        const customerId = await input.buyer.getCustomerId();
        const keys =
            customerId != null ? McpTestBuyerVisibilityPlugin.keys.get(String(customerId)) : undefined;
        return keys != null
            ? { unrestricted: false, keys: keys.map(key => ({ key, version: '1' })) }
            : { unrestricted: true };
    }

    getMembership() {
        return { entity: McpTestBuyerVisibilityMember, keyColumn: 'key', variantIdColumn: 'variantId' };
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [McpTestBuyerVisibilityMember],
    configuration: config => {
        config.catalogOptions.buyerVisibilityStrategies.push(new McpTestBuyerVisibilityStrategy());
        return config;
    },
})
class McpTestBuyerVisibilityPlugin {
    static keys = new Map<string, string[]>();

    static async restrictCustomer(
        app: INestApplicationContext,
        customerApiId: string,
        variantApiIds: string[],
    ): Promise<() => Promise<void>> {
        const decode = (apiId: string) =>
            app.get(ConfigService).entityOptions.entityIdStrategy?.decodeId(apiId) ?? apiId;
        const id = String(decode(customerApiId));
        const key = `mcp-customer-${id}`;
        const repo = app
            .get(TransactionalConnection)
            .rawConnection.getRepository(McpTestBuyerVisibilityMember);
        const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });
        const invalidate = () => app.get(BuyerVisibilityService).invalidate(ctx);
        await repo.delete({ key });
        if (variantApiIds.length > 0) {
            await repo.save(
                variantApiIds.map(
                    variantId => new McpTestBuyerVisibilityMember({ key, variantId: decode(variantId) }),
                ),
            );
            this.keys.set(id, [key]);
        } else {
            this.keys.set(id, []);
        }
        await invalidate();
        return async () => {
            this.keys.delete(id);
            await repo.delete({ key });
            await invalidate();
        };
    }
}

describe('MCP shop product visibility & catalog gates', () => {
    const config = mergeConfig(testConfig(), {
        plugins: [
            McpPlugin.init({
                oauth: {
                    tokenSecret: TOKEN_SECRET,
                    storefrontConsentUrl: 'https://storefront.example.com/mcp/authorize',
                },
                rateLimits: {
                    perSession: { rpm: 0 },
                    anonymousIp: false,
                    oauthIp: false,
                },
            }),
            McpTestBuyerVisibilityPlugin,
        ],
    });
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const baseUrl = () => `http://localhost:${config.apiOptions.port}`;

    let defaultStoreGqlId: string;
    let defaultMarketGqlId: string;
    let defaultSalesChannelToken: string;
    let productA: { gqlId: string; dbId: ID; slug: string; name: string; variantGqlIds: string[] };
    let productB: { gqlId: string; dbId: ID; slug: string; name: string; variantGqlIds: string[] };
    let customerGqlId: string;
    let customerEmail: string;

    beforeAll(async () => {
        await server.init(testServerInit);
        await adminClient.asSuperAdmin();

        const idStrategy = getIdStrategy(server.app.get(ConfigService));
        const fixture = await adminClient.query(gql`
            query ShopVisibilityFixture {
                activeScope {
                    store {
                        id
                        defaultMarket {
                            id
                        }
                        defaultSalesChannel {
                            token
                        }
                    }
                }
                products(options: { take: 2 }) {
                    items {
                        id
                        slug
                        name
                        variants {
                            id
                        }
                    }
                }
                customers(options: { take: 1 }) {
                    items {
                        id
                        emailAddress
                    }
                }
            }
        `);

        defaultStoreGqlId = fixture.activeScope.store.id;
        defaultMarketGqlId = fixture.activeScope.store.defaultMarket.id;
        defaultSalesChannelToken = fixture.activeScope.store.defaultSalesChannel.token;

        const [first, second] = fixture.products.items;
        productA = {
            gqlId: first.id,
            dbId: idStrategy.decodeId(first.id),
            slug: first.slug,
            name: first.name,
            variantGqlIds: first.variants.map((v: { id: string }) => v.id),
        };
        productB = {
            gqlId: second.id,
            dbId: idStrategy.decodeId(second.id),
            slug: second.slug,
            name: second.name,
            variantGqlIds: second.variants.map((v: { id: string }) => v.id),
        };
        customerGqlId = fixture.customers.items[0].id;
        customerEmail = fixture.customers.items[0].emailAddress;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        McpTestBuyerVisibilityPlugin.keys.clear();
        await server.destroy();
    });

    async function callShopTool(
        name: string,
        args: Record<string, unknown>,
        options: { token?: string; salesChannelToken?: string } = {},
    ) {
        const response = await postMcp(baseUrl(), 'shop', callTool(name, args, 1), {
            token: options.token,
            headers: options.salesChannelToken
                ? { 'vendure-sales-channel-token': options.salesChannelToken }
                : undefined,
        });
        expect(response.status).toBe(200);
        expect(response.body.result.isError).toBeUndefined();
        return response.body.result.structuredContent;
    }

    it('hides products excluded from the active Market in get_product and search_products', async () => {
        await adminClient.query(
            gql`
                mutation AddMarketExclusion($input: MarketAssortmentInput!) {
                    addToMarketAssortment(input: $input) {
                        id
                    }
                }
            `,
            { input: { marketId: defaultMarketGqlId, productIds: [productA.gqlId] } },
        );

        try {
            const byId = await callShopTool('get_product', { id: productA.dbId });
            expect(byId.product).toBeNull();

            const bySlug = await callShopTool('get_product', { slug: productA.slug });
            expect(bySlug.product).toBeNull();

            const visible = await callShopTool('get_product', { id: productB.dbId });
            expect(visible.product?.slug).toBe(productB.slug);

            const searchExcluded = await callShopTool('search_products', { query: productA.name });
            expect(
                (searchExcluded.items as Array<{ slug: string }>).some(p => p.slug === productA.slug),
            ).toBe(false);

            const searchVisible = await callShopTool('search_products', { query: productB.name });
            expect((searchVisible.items as Array<{ slug: string }>).some(p => p.slug === productB.slug)).toBe(
                true,
            );
        } finally {
            await adminClient.query(
                gql`
                    mutation RemoveMarketExclusion($input: MarketAssortmentInput!) {
                        removeFromMarketAssortment(input: $input) {
                            id
                        }
                    }
                `,
                { input: { marketId: defaultMarketGqlId, productIds: [productA.gqlId] } },
            );
        }

        const restored = await callShopTool('get_product', { id: productA.dbId });
        expect(restored.product?.slug).toBe(productA.slug);
    });

    it('hides products outside a SalesChannel ONLY assortment in get_product and search_products', async () => {
        const { createSalesChannel } = await adminClient.query(
            gql`
                mutation CreateRestrictedSalesChannel($input: CreateSalesChannelInput!) {
                    createSalesChannel(input: $input) {
                        id
                        token
                    }
                }
            `,
            {
                input: {
                    storeId: defaultStoreGqlId,
                    code: 'mcp-restricted-sc',
                    token: 'mcp-restricted-sc-token',
                    defaultMarketId: defaultMarketGqlId,
                    assortment: 'ONLY',
                },
            },
        );
        await adminClient.query(
            gql`
                mutation AddProductBToAssortment($input: SalesChannelAssortmentInput!) {
                    addToSalesChannelAssortment(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    salesChannelId: createSalesChannel.id,
                    productIds: [productB.gqlId],
                },
            },
        );

        const restrictedToken: string = createSalesChannel.token;

        const hiddenById = await callShopTool(
            'get_product',
            { id: productA.dbId },
            { salesChannelToken: restrictedToken },
        );
        expect(hiddenById.product).toBeNull();

        const hiddenBySlug = await callShopTool(
            'get_product',
            { slug: productA.slug },
            { salesChannelToken: restrictedToken },
        );
        expect(hiddenBySlug.product).toBeNull();

        const allowed = await callShopTool(
            'get_product',
            { id: productB.dbId },
            { salesChannelToken: restrictedToken },
        );
        expect(allowed.product?.slug).toBe(productB.slug);

        const searchAll = await callShopTool('search_products', {}, { salesChannelToken: restrictedToken });
        const slugs = (searchAll.items as Array<{ slug: string }>).map(p => p.slug);
        expect(slugs).toContain(productB.slug);
        expect(slugs).not.toContain(productA.slug);
    });

    it('enforces BuyerVisibilityStrategy in get_product and search_products for authenticated buyers', async () => {
        shopClient.setSalesChannelToken(defaultSalesChannelToken);
        await shopClient.asUserWithCredentials(customerEmail, 'test');
        const customerSessionToken = shopClient.getAuthToken();
        const flow = await runShopAuthorizationCodeFlow({
            baseUrl: baseUrl(),
            issuer: getIssuer(),
            vendureAuthToken: customerSessionToken,
            salesChannelToken: defaultSalesChannelToken,
        });

        const clearOnlyB = await McpTestBuyerVisibilityPlugin.restrictCustomer(
            server.app,
            customerGqlId,
            productB.variantGqlIds,
        );
        try {
            const hiddenById = await callShopTool(
                'get_product',
                { id: productA.dbId },
                { token: flow.access_token },
            );
            expect(hiddenById.product).toBeNull();

            const hiddenBySlug = await callShopTool(
                'get_product',
                { slug: productA.slug },
                { token: flow.access_token },
            );
            expect(hiddenBySlug.product).toBeNull();

            const visible = await callShopTool(
                'get_product',
                { id: productB.dbId },
                { token: flow.access_token },
            );
            expect(visible.product?.slug).toBe(productB.slug);

            const search = await callShopTool('search_products', {}, { token: flow.access_token });
            const slugs = (search.items as Array<{ slug: string }>).map(p => p.slug);
            expect(slugs).toContain(productB.slug);
            expect(slugs).not.toContain(productA.slug);
        } finally {
            await clearOnlyB();
        }

        const clearNone = await McpTestBuyerVisibilityPlugin.restrictCustomer(server.app, customerGqlId, []);
        try {
            const hiddenB = await callShopTool(
                'get_product',
                { id: productB.dbId },
                { token: flow.access_token },
            );
            expect(hiddenB.product).toBeNull();
        } finally {
            await clearNone();
        }
    });

    // v4 channels review #16: a Store lists a Product without a row there, such as a global Product
    // in an ALL_EXCEPT Store. The storeListingStatus filter of search_products reads it as LISTED.
    it('search_products finds a Product which the Store lists without a row', async () => {
        const repo = server.app.get(TransactionalConnection).rawConnection.getRepository(ProductStore);
        const storeId = getIdStrategy(server.app.get(ConfigService)).decodeId(defaultStoreGqlId);
        const row = await repo.findOneBy({ productId: productA.dbId, storeId });
        await repo.delete({ productId: productA.dbId, storeId });
        expect(await repo.countBy({ productId: productA.dbId, storeId })).toBe(0);
        try {
            const byId = await callShopTool('get_product', { id: productA.dbId });
            expect(byId.product?.slug).toBe(productA.slug);

            const search = await callShopTool('search_products', { query: productA.name });
            expect((search.items as Array<{ slug: string }>).some(p => p.slug === productA.slug)).toBe(true);
        } finally {
            if (row) {
                await repo.save(row);
            }
        }
    });
});
