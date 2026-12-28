import { Query, Resolver } from '@nestjs/graphql';
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_SALES_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
import {
    Ctx,
    Market,
    mergeConfig,
    Order,
    OrderService,
    PluginCommonModule,
    RequestContext,
    RequestContextService,
    SalesChannel,
    SalesChannelService,
    Store,
    StoreService,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import {
    createSalesChannel as addSalesChannel,
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { In } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createPromotionDocument,
    createRoleDocument,
    deletePromotionDocument,
    deleteStoreDocument,
    deleteMarketDocument,
    deleteSalesChannelDocument,
    getCustomerListDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveOrderDocument,
    setOrderMarketDocument,
} from './graphql/shop-definitions';
import { createAdminWithRole } from './utils/admin-with-role';
import { expectRejects } from './utils/expect-rejects';
import { createSellerDocument } from './utils/marketplace-fixture';
import { sellerScope, storeScope } from './utils/role-scope';
import { updateStoreDocument } from './utils/store-catalog-listing';
/** The code of the Store, Market and SalesChannel which Vendure creates on a new install. */
const DEFAULT_STORE_CODE = 'default-store';

/** Reports the Store, Market and SalesChannel of the request's context. */
@Resolver()
class ActiveSalesChannelResolver {
    @Query()
    activeSalesChannelProbe(@Ctx() ctx: RequestContext) {
        return {
            storeId: ctx.store?.id,
            marketCode: ctx.market?.code,
            salesChannelId: ctx.salesChannel?.id,
            salesChannelCode: ctx.salesChannel?.code,
        };
    }
}

const probeSchema = gql`
    type ActiveSalesChannelProbe {
        storeId: ID
        marketCode: String
        salesChannelId: ID
        salesChannelCode: String
    }
    extend type Query {
        activeSalesChannelProbe: ActiveSalesChannelProbe!
    }
`;

@VendurePlugin({
    imports: [PluginCommonModule],
    shopApiExtensions: { schema: probeSchema, resolvers: [ActiveSalesChannelResolver] },
    adminApiExtensions: { schema: probeSchema, resolvers: [ActiveSalesChannelResolver] },
})
class ActiveSalesChannelProbePlugin {}

const probeDocument = gql`
    query ActiveSalesChannelProbe {
        activeSalesChannelProbe {
            storeId
            marketCode
            salesChannelId
            salesChannelCode
        }
    }
`;

type Probe = {
    activeSalesChannelProbe: {
        storeId: string;
        marketCode: string | null;
        salesChannelId: string;
        salesChannelCode: string;
    };
};

const salesChannelFragment = graphql(`
    fragment SalesChannelFields on SalesChannel {
        id
        storeId
        code
        token
        isDefault
        defaultMarket {
            id
            code
        }
        allowedMarkets {
            id
            code
        }
    }
`);

const salesChannelsDocument = graphql(
    `
        query SalesChannels($storeId: ID, $allStores: Boolean, $options: SalesChannelListOptions) {
            salesChannels(storeId: $storeId, allStores: $allStores, options: $options) {
                items {
                    ...SalesChannelFields
                }
                totalItems
            }
        }
    `,
    [salesChannelFragment],
);

const salesChannelDefaultsDocument = graphql(`
    query SalesChannelDefaults($options: SalesChannelListOptions) {
        salesChannels(allStores: true, options: $options) {
            items {
                storeId
                isDefault
            }
        }
    }
`);

const storeIdsDocument = graphql(`
    query SalesChannelStoreIds {
        stores {
            items {
                id
            }
        }
    }
`);

const salesChannelDocument = graphql(
    `
        query SalesChannel($id: ID!) {
            salesChannel(id: $id) {
                ...SalesChannelFields
            }
        }
    `,
    [salesChannelFragment],
);

const createSalesChannelDocument = graphql(
    `
        mutation CreateSalesChannel($input: CreateSalesChannelInput!) {
            createSalesChannel(input: $input) {
                ...SalesChannelFields
            }
        }
    `,
    [salesChannelFragment],
);

const updateSalesChannelDocument = graphql(
    `
        mutation UpdateSalesChannel($input: UpdateSalesChannelInput!) {
            updateSalesChannel(input: $input) {
                ...SalesChannelFields
            }
        }
    `,
    [salesChannelFragment],
);

const availableMarketsDocument = shopGraphql(`
    query AvailableMarkets {
        activeScope {
            market {
                code
            }
            salesChannel {
                allowedMarkets {
                    code
                }
            }
            availableMarkets {
                code
            }
        }
    }
`);

const customerOrderMarketsDocument = shopGraphql(`
    query CustomerOrderMarkets {
        activeCustomer {
            orders {
                items {
                    id
                    market {
                        code
                        isDefault
                    }
                }
            }
        }
    }
`);

const orderMarketDocument = shopGraphql(`
    query OrderMarket {
        activeScope {
            market {
                code
            }
        }
        activeOrder {
            currencyCode
            market {
                code
                currencyCode
            }
        }
    }
`);

/**
 * A SalesChannel is where a sale happens. A Store can have several, each with its own token,
 * which Shop API requests send in the SalesChannel token header. Each Store has a default
 * SalesChannel.
 */
describe('SalesChannels', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [ActiveSalesChannelProbePlugin] }),
    );

    let defaultStoreId: string;
    let defaultSalesChannelId: string;
    let app: { id: string; token: string };

    function probe() {
        return shopClient.query<Probe>(probeDocument).then(result => result.activeSalesChannelProbe);
    }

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

    // A failed test must not leave its headers to the next one
    afterEach(() => {
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        shopClient.setHeader(DEFAULT_SALES_CHANNEL_TOKEN_KEY, null);
        shopClient.setHeader('vendure-token', null);
        shopClient.setMarketCode(null);
    });

    describe("a Store's default SalesChannel", () => {
        it("is the Store's own SalesChannel, with the default token", async () => {
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {});
            expect(salesChannels.totalItems).toBe(1);
            const [salesChannel] = salesChannels.items;
            defaultStoreId = salesChannel.storeId;
            defaultSalesChannelId = salesChannel.id;
            expect(salesChannel).toMatchObject({
                code: DEFAULT_STORE_CODE,
                token: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                isDefault: true,
                allowedMarkets: [],
            });
            // The default SalesChannel names no Market of its own: it takes the Store's default Market
            expect(salesChannel.defaultMarket).toBeNull();
        });

        it('is listed in a global context with and without allStores while its Store is the only one', async () => {
            const { salesChannels } = await adminClient.query(salesChannelsDocument, { allStores: true });
            expect(salesChannels.totalItems).toBe(1);
            expect(salesChannels).toEqual((await adminClient.query(salesChannelsDocument, {})).salesChannels);
        });

        it('serves a Shop API request without a token while it is the only one', async () => {
            shopClient.setSalesChannelToken(null);
            expect(await probe()).toEqual({
                storeId: defaultStoreId,
                marketCode: DEFAULT_STORE_CODE,
                salesChannelId: defaultSalesChannelId,
                salesChannelCode: DEFAULT_STORE_CODE,
            });
        });

        it("can't be deleted", async () => {
            const { deleteSalesChannel } = await adminClient.query(deleteSalesChannelDocument, {
                id: defaultSalesChannelId,
            });
            expect(deleteSalesChannel.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteSalesChannel.message).toContain('default SalesChannel of its Store');
        });
    });

    describe('a further SalesChannel', () => {
        it("is created in the context's Store with the Store's default Market", async () => {
            const { createSalesChannel } = await adminClient.query(createSalesChannelDocument, {
                input: { code: 'app', token: 'app-token' },
            });
            app = createSalesChannel;
            expect(createSalesChannel).toMatchObject({
                storeId: defaultStoreId,
                code: 'app',
                token: 'app-token',
                isDefault: false,
                allowedMarkets: [],
                defaultMarket: { code: DEFAULT_STORE_CODE },
            });
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {});
            // The list has no order of its own
            expect(
                salesChannels.items
                    .map(s => [s.code, s.isDefault] as const)
                    .sort((a, b) => a[0].localeCompare(b[0])),
            ).toEqual([
                ['app', false],
                [DEFAULT_STORE_CODE, true],
            ]);
        });

        it('loads the default Markets of a list of SalesChannels with one query', async () => {
            // Distinct Markets, so that a loader which dedupes equal ids cannot hide a query per SalesChannel
            const marketIds: string[] = [];
            for (const code of ['batch-a', 'batch-b', 'batch-c']) {
                const { id } = await createMarket(adminClient, {
                    code,
                    currencyCode: CurrencyCode.USD,
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                });
                marketIds.push(id);
                await adminClient.query(createSalesChannelDocument, {
                    input: { code: `batch-${code}`, defaultMarketId: id },
                });
            }
            // The entities come without their Market loaded, as a plugin reads them
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const channels = await server.app
                .get(TransactionalConnection)
                .getRepository(ctx, SalesChannel)
                .find({
                    where: { code: In(['batch-batch-a', 'batch-batch-b', 'batch-batch-c']) },
                });
            expect(channels).toHaveLength(3);
            const dataSource = server.app.get(TransactionalConnection).rawConnection as any;
            const originalLogger = dataSource.logger;
            const marketQueries: string[] = [];
            dataSource.logger = {
                logQuery: (query: string) => {
                    if (/FROM "?`?market"?`?/i.test(query)) {
                        marketQueries.push(query);
                    }
                },
                logQueryError: () => undefined,
                logQuerySlow: () => undefined,
                logSchemaBuild: () => undefined,
                logMigration: () => undefined,
                log: () => undefined,
            };
            let markets;
            try {
                markets = await Promise.all(
                    channels.map(c => server.app.get(SalesChannelService).getDefaultMarket(ctx, c)),
                );
            } finally {
                dataSource.logger = originalLogger;
            }
            expect(markets.map(m => String(m?.id)).sort()).toEqual(
                marketIds.map(id => id.replace('T_', '')).sort(),
            );
            // One query for the three Markets, not one per SalesChannel
            expect(marketQueries).toHaveLength(1);
        });

        it("can't be deleted once it is the default, also when the context read the Store before", async () => {
            const service = server.app.get(SalesChannelService);
            const connection = server.app.get(TransactionalConnection);
            const requestCtx = await server.app.get(RequestContextService).create({ apiType: 'admin' });

            await connection.withTransaction(requestCtx, async ctx => {
                const further = await connection
                    .getRepository(ctx, SalesChannel)
                    .findOneOrFail({ where: { code: 'app' } });
                const storeRepository = connection.getRepository(ctx, Store);
                const { defaultSalesChannelId: originalId } = await storeRepository.findOneByOrFail({
                    id: further.storeId,
                });
                expect(await service.isDefault(ctx, further)).toBe(false);

                await storeRepository.update(further.storeId, { defaultSalesChannelId: further.id });
                const { result } = await service.delete(ctx, further.id);
                await storeRepository.update(further.storeId, { defaultSalesChannelId: originalId });

                expect(result).toBe(DeletionResult.NOT_DELETED);
            });
        });

        it('gets a generated token when none is given', async () => {
            const { createSalesChannel } = await adminClient.query(createSalesChannelDocument, {
                input: { code: 'kiosk' },
            });
            expect(createSalesChannel.token).toMatch(/^[A-Za-z0-9]{16,}$/);
            const { deleteSalesChannel } = await adminClient.query(deleteSalesChannelDocument, {
                id: createSalesChannel.id,
            });
            expect(deleteSalesChannel.result).toBe(DeletionResult.DELETED);
        });

        it('rejects a code which the Store has, and a token which another SalesChannel has', async () => {
            await expectRejects(
                () => adminClient.query(createSalesChannelDocument, { input: { code: 'app' } }),
                'already has a SalesChannel with the code "app"',
            );
            await expectRejects(
                () =>
                    adminClient.query(createSalesChannelDocument, {
                        input: { code: 'web', token: E2E_DEFAULT_SALES_CHANNEL_TOKEN },
                    }),
                'already has the token',
            );
        });

        it('keeps a Store from taking a token which a SalesChannel has', async () => {
            await expectRejects(
                () =>
                    createStore(adminClient, {
                        code: 'clash',
                        token: 'app-token',
                        defaultLanguageCode: LanguageCode.en,
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    }),
                'already has the token',
            );
        });
    });

    describe('Shop API requests', () => {
        it('are in the SalesChannel whose token they send in the SalesChannel header', async () => {
            shopClient.setSalesChannelToken(app.token);
            expect(await probe()).toMatchObject({ storeId: defaultStoreId, salesChannelCode: 'app' });
        });

        it('do not read the vendure-token header of v3', async () => {
            shopClient.setSalesChannelToken(null);
            shopClient.setHeader('vendure-token', app.token);
            try {
                await expectRejects(
                    () => probe(),
                    `several SalesChannels, so a Shop API request must name one by its token in the "${DEFAULT_SALES_CHANNEL_TOKEN_KEY}" header`,
                );
            } finally {
                shopClient.setHeader('vendure-token', null);
            }
        });

        it('fail without a token once the Store has several SalesChannels', async () => {
            shopClient.setSalesChannelToken(null);
            await expectRejects(
                () => probe(),
                `several SalesChannels, so a Shop API request must name one by its token in the "${DEFAULT_SALES_CHANNEL_TOKEN_KEY}" header`,
            );
        });

        it('fail with a token which names no SalesChannel', async () => {
            shopClient.setSalesChannelToken('no-such-token');
            await expectRejects(
                () => probe(),
                'No SalesChannel with the token "no-such-token" could be found',
            );
        });

        it('share the active order of the Store between its SalesChannels', async () => {
            shopClient.setSalesChannelToken(app.token);
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            const order = addItemToOrder as { code?: string; message?: string };
            expect(order.message).toBeUndefined();
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder?.code).toBe(order.code);
        });
    });

    describe('allowed Markets', () => {
        let atMarketId: string;
        let pos: { id: string; token: string };

        /** The codes of the Markets of the default Store, ordered by id. Its default Market is the first. */
        async function getStoreMarketCodes(): Promise<string[]> {
            const markets = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Market)
                .find({
                    where: { store: { code: DEFAULT_STORE_CODE } },
                    order: { id: 'ASC' },
                });
            return markets.map(m => m.code);
        }

        beforeAll(async () => {
            ({ id: atMarketId } = await createMarket(adminClient, {
                code: 'at',
                currencyCode: CurrencyCode.USD,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_1',
            }));
        });

        it('default to the first allowed Market when the Store default is not allowed', async () => {
            const { createSalesChannel } = await adminClient.query(createSalesChannelDocument, {
                input: { code: 'pos', token: 'pos-token', allowedMarketIds: [atMarketId] },
            });
            pos = createSalesChannel;
            expect(createSalesChannel.allowedMarkets.map(m => m.code)).toEqual(['at']);
            expect(createSalesChannel.defaultMarket?.code).toBe('at');
        });

        it("limit the Market of a request to the SalesChannel's", async () => {
            shopClient.setSalesChannelToken(pos.token);
            expect(await probe()).toMatchObject({ salesChannelCode: 'pos', marketCode: 'at' });
            shopClient.setMarketCode(DEFAULT_STORE_CODE);
            await expectRejects(() => probe(), 'has no Market with the code "default-store"');
        });

        it('list every Market of the Store as available when there are none', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { activeScope } = await shopClient.query(availableMarketsDocument);
            expect(activeScope.salesChannel.allowedMarkets).toEqual([]);
            const codes = activeScope.availableMarkets.map(m => m.code);
            expect(codes).toEqual(expect.arrayContaining([DEFAULT_STORE_CODE, 'at']));
            expect(codes).toEqual(await getStoreMarketCodes());
            // A request may name each of them
            for (const { code } of activeScope.availableMarkets) {
                shopClient.setMarketCode(code);
                expect(await probe()).toMatchObject({ marketCode: code });
            }
        });

        it('list only themselves as available', async () => {
            shopClient.setSalesChannelToken(pos.token);
            const { activeScope } = await shopClient.query(availableMarketsDocument);
            expect(activeScope.availableMarkets.map(m => m.code)).toEqual(['at']);
        });

        it("list the SalesChannel's default Market first, whichever Market the request names", async () => {
            const { createSalesChannel } = await adminClient.query(createSalesChannelDocument, {
                input: { code: 'at-app', token: 'at-app-token', defaultMarketId: atMarketId },
            });
            try {
                shopClient.setSalesChannelToken(createSalesChannel.token);
                for (const [allowedMarketIds, others] of [
                    [[], (await getStoreMarketCodes()).filter(code => code !== 'at')],
                    [[defaultStoreId, atMarketId], [DEFAULT_STORE_CODE]],
                ]) {
                    await adminClient.query(updateSalesChannelDocument, {
                        input: { id: createSalesChannel.id, allowedMarketIds },
                    });
                    shopClient.setMarketCode(DEFAULT_STORE_CODE);
                    const { activeScope } = await shopClient.query(availableMarketsDocument);
                    expect(activeScope.market.code).toBe(DEFAULT_STORE_CODE);
                    expect(activeScope.availableMarkets.map(m => m.code)).toEqual(['at', ...others]);
                }
            } finally {
                await adminClient.query(deleteSalesChannelDocument, { id: createSalesChannel.id });
            }
        });

        // Both Markets are in USD, so the currency does not tell them apart
        it('leave a cart in its Market while requests name another, until setOrderMarket moves it', async () => {
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });

            shopClient.setMarketCode('at');
            const before = await shopClient.query(orderMarketDocument);
            expect(before.activeScope.market.code).toBe('at');
            expect(before.activeOrder).toEqual({
                currencyCode: CurrencyCode.USD,
                market: { code: DEFAULT_STORE_CODE, currencyCode: CurrencyCode.USD },
            });

            // Also through a SalesChannel which does not allow the Market of the cart
            shopClient.setSalesChannelToken(pos.token);
            const throughPos = await shopClient.query(orderMarketDocument);
            expect(throughPos.activeOrder?.market?.code).toBe(DEFAULT_STORE_CODE);

            await shopClient.query(setOrderMarketDocument, { marketCode: 'at' });
            const after = await shopClient.query(orderMarketDocument);
            expect(after.activeOrder).toEqual({
                currencyCode: CurrencyCode.USD,
                market: { code: 'at', currencyCode: CurrencyCode.USD },
            });
        });

        it('are the Markets of the Orders of a customer, or null for an Order without one', async () => {
            const { customers } = await adminClient.query(getCustomerListDocument);
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asUserWithCredentials(customers.items[0].emailAddress, 'test');
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
            const list = await shopClient.query(customerOrderMarketsDocument);
            expect(list.activeCustomer?.orders.items.map(o => o.market)).toEqual([
                { code: DEFAULT_STORE_CODE, isDefault: true },
            ]);

            // As an Order from before v4 whose Store has no Market in its currency
            const orders = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
            const orderId = Number(list.activeCustomer?.orders.items[0].id.replace('T_', ''));
            const { marketId } = await orders.findOneByOrFail({ id: orderId });
            await orders.update(orderId, { marketId: null });
            try {
                const { activeCustomer } = await shopClient.query(customerOrderMarketsDocument);
                expect(activeCustomer?.orders.items.map(o => o.market)).toEqual([null]);
            } finally {
                await orders.update(orderId, { marketId });
            }
        });

        it("forbid setOrderMarket to a Market outside the SalesChannel's allowedMarkets, allow allowed Markets, and leave Admin unrestricted", async () => {
            const { id: chMarketId } = await createMarket(adminClient, {
                code: 'ch',
                currencyCode: CurrencyCode.USD,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_1',
            });
            const { createSalesChannel: multiPos } = await adminClient.query(createSalesChannelDocument, {
                input: {
                    code: 'multi-pos',
                    token: 'multi-pos-token',
                    allowedMarketIds: [atMarketId, chMarketId],
                },
            });

            try {
                shopClient.setSalesChannelToken(multiPos.token);
                shopClient.setMarketCode(null);
                await shopClient.asAnonymousUser();
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                const order = addItemToOrder as { id: string; code?: string };
                expect(order.id).toBeDefined();

                // Switching to another Market inside allowedMarkets succeeds
                const { setOrderMarket: moved } = await shopClient.query(setOrderMarketDocument, {
                    marketCode: 'ch',
                });
                expect(moved).toMatchObject({ id: order.id, currencyCode: CurrencyCode.USD });

                // Switching to a Market outside allowedMarkets is rejected with the single service error
                await expectRejects(
                    () =>
                        shopClient.query(setOrderMarketDocument, {
                            marketCode: DEFAULT_STORE_CODE,
                        }),
                    'is not one of the allowed Markets of the SalesChannel "multi-pos"',
                );

                // Direct OrderService.setOrderMarket() call in a Shop context also enforces allowedMarkets
                const shopCtx = await server.app.get(RequestContextService).create({
                    apiType: 'shop',
                    salesChannelToken: multiPos.token,
                });
                const defaultMarket = await server.app
                    .get(StoreService)
                    .getDefaultMarket(shopCtx, shopCtx.store as Store);
                const numericOrderId = Number(order.id.replace('T_', ''));
                await expectRejects(
                    () =>
                        server.app
                            .get(OrderService)
                            .setOrderMarket(shopCtx, numericOrderId, defaultMarket.id),
                    'error.market-not-allowed-in-sales-channel',
                );

                // Admin context is unrestricted by SalesChannel.allowedMarkets
                const adminCtx = await server.app.get(RequestContextService).create({
                    apiType: 'admin',
                    salesChannelToken: multiPos.token,
                });
                const adminMoved = await server.app
                    .get(OrderService)
                    .setOrderMarket(adminCtx, numericOrderId, defaultMarket.id);
                expect('id' in adminMoved && String(adminMoved.marketId)).toBe(String(defaultMarket.id));
            } finally {
                await adminClient.query(deleteSalesChannelDocument, { id: multiPos.id });
            }
        });

        it('leave Admin API requests in any Market of the Store', async () => {
            adminClient.setSalesChannelToken(pos.token);
            adminClient.setMarketCode(DEFAULT_STORE_CODE);
            try {
                const { activeSalesChannelProbe } = await adminClient.query<Probe>(probeDocument);
                expect(activeSalesChannelProbe).toMatchObject({
                    salesChannelCode: 'pos',
                    marketCode: DEFAULT_STORE_CODE,
                });
            } finally {
                adminClient.setMarketCode(null);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        it('keep the default Market among them', async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateSalesChannelDocument, {
                        input: { id: pos.id, defaultMarketId: defaultStoreId },
                    }),
                'must be one of its allowed Markets',
            );
            const { updateSalesChannel } = await adminClient.query(updateSalesChannelDocument, {
                input: { id: pos.id, allowedMarketIds: [], defaultMarketId: defaultStoreId },
            });
            expect(updateSalesChannel.allowedMarkets).toEqual([]);
            expect(updateSalesChannel.defaultMarket?.code).toBe(DEFAULT_STORE_CODE);
            await adminClient.query(updateSalesChannelDocument, {
                input: { id: pos.id, allowedMarketIds: [atMarketId], defaultMarketId: atMarketId },
            });
        });

        it("keep a Market of the SalesChannel's from being deleted", async () => {
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: atMarketId });
            expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteMarket.message).toContain('following SalesChannels: pos');
        });

        it('are Markets of its own Store', async () => {
            const other = await createStore(adminClient, { code: 'other-store' });
            await expectRejects(
                () =>
                    adminClient.query(updateSalesChannelDocument, {
                        input: { id: pos.id, allowedMarketIds: [other.defaultMarketId] },
                    }),
                "is not a Market of the SalesChannel's Store",
            );
        });
    });

    describe('assortment', () => {
        const assortmentDocument = graphql(`
            mutation AddToSalesChannelAssortment($input: SalesChannelAssortmentInput!) {
                addToSalesChannelAssortment(input: $input) {
                    id
                    assortment
                    assortmentProductIds
                    assortmentVariantIds
                }
            }
        `);
        const removeFromAssortmentDocument = graphql(`
            mutation RemoveFromSalesChannelAssortment($input: SalesChannelAssortmentInput!) {
                removeFromSalesChannelAssortment(input: $input) {
                    id
                    assortmentProductIds
                    assortmentVariantIds
                }
            }
        `);
        const updateAssortmentDocument = graphql(`
            mutation UpdateSalesChannelAssortment($input: UpdateSalesChannelInput!) {
                updateSalesChannel(input: $input) {
                    id
                    assortment
                    assortmentProductIds
                    assortmentVariantIds
                }
            }
        `);
        const adminPurchasableDocument = graphql(`
            query VariantPurchasableInSalesChannel($id: ID!) {
                productVariant(id: $id) {
                    purchasable {
                        isPurchasable
                        reason
                    }
                }
            }
        `);
        const shopCatalogDocument = gql`
            query ShopCatalogOfSalesChannel {
                product(id: "T_1") {
                    variants {
                        id
                    }
                }
                products {
                    totalItems
                }
            }
        `;
        const activeOrderDiscountsDocument = gql`
            query ActiveOrderDiscounts {
                activeOrder {
                    discounts {
                        description
                    }
                }
            }
        `;
        let kiosk: { id: string; token: string };
        let outlet: { id: string; token: string };

        async function shopCatalog(token: string) {
            shopClient.setSalesChannelToken(token);
            const result = await shopClient.query(shopCatalogDocument);
            return {
                variantIds: result.product?.variants.map((v: { id: string }) => v.id) ?? null,
                totalItems: result.products.totalItems,
            };
        }

        beforeAll(async () => {
            kiosk = await addSalesChannel(adminClient, { code: 'kiosk', assortment: 'ONLY' });
            outlet = await addSalesChannel(adminClient, { code: 'outlet' });
        });

        it('offers nothing through an ONLY SalesChannel with an empty list', async () => {
            expect(await shopCatalog(kiosk.token)).toEqual({ variantIds: null, totalItems: 0 });
        });

        it('offers only the Products and variants of the list of an ONLY SalesChannel', async () => {
            const { addToSalesChannelAssortment } = await adminClient.query(assortmentDocument, {
                input: { salesChannelId: kiosk.id, productVariantIds: ['T_1', 'T_3'] },
            });
            expect(addToSalesChannelAssortment).toMatchObject({
                assortment: 'ONLY',
                assortmentVariantIds: ['T_1', 'T_3'],
            });
            expect(await shopCatalog(kiosk.token)).toEqual({ variantIds: ['T_1', 'T_3'], totalItems: 1 });

            // A Product stands for all its variants
            await adminClient.query(assortmentDocument, {
                input: { salesChannelId: kiosk.id, productIds: ['T_1'] },
            });
            expect((await shopCatalog(kiosk.token)).variantIds).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
            const { removeFromSalesChannelAssortment } = await adminClient.query(
                removeFromAssortmentDocument,
                { input: { salesChannelId: kiosk.id, productIds: ['T_1'] } },
            );
            expect(removeFromSalesChannelAssortment).toMatchObject({
                assortmentProductIds: [],
                assortmentVariantIds: ['T_1', 'T_3'],
            });
        });

        it('hides the Products and variants of the list of an ALL_EXCEPT SalesChannel', async () => {
            await adminClient.query(assortmentDocument, {
                input: { salesChannelId: outlet.id, productVariantIds: ['T_4'] },
            });
            expect(await shopCatalog(outlet.token)).toEqual({
                variantIds: ['T_1', 'T_2', 'T_3'],
                totalItems: 1,
            });
            // Another SalesChannel of the Store is not affected
            expect((await shopCatalog(E2E_DEFAULT_SALES_CHANNEL_TOKEN)).variantIds).toHaveLength(4);
        });

        it('gives the Admin reason NOT_IN_SALES_CHANNEL, and UNAVAILABLE to a shopper', async () => {
            adminClient.setSalesChannelToken(outlet.token);
            try {
                const { productVariant } = await adminClient.query(adminPurchasableDocument, { id: 'T_4' });
                expect(productVariant?.purchasable).toEqual({
                    isPurchasable: false,
                    reason: 'NOT_IN_SALES_CHANNEL',
                });
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
            shopClient.setSalesChannelToken(outlet.token);
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_4',
                quantity: 1,
            });
            expect(addItemToOrder).toMatchObject({
                errorCode: 'VARIANT_NOT_PURCHASABLE_ERROR',
                reason: 'UNAVAILABLE',
            });
        });

        it('empties the list when the assortment changes, as its meaning is reversed', async () => {
            const { updateSalesChannel } = await adminClient.query(updateAssortmentDocument, {
                input: { id: outlet.id, assortment: 'ONLY' },
            });
            expect(updateSalesChannel).toMatchObject({ assortment: 'ONLY', assortmentVariantIds: [] });
            expect(await shopCatalog(outlet.token)).toEqual({ variantIds: null, totalItems: 0 });
            await adminClient.query(updateAssortmentDocument, {
                input: { id: outlet.id, assortment: 'ALL_EXCEPT' },
            });
            expect((await shopCatalog(outlet.token)).variantIds).toHaveLength(4);
        });

        it("refuses a ProductVariant which is not in the Store's catalog", async () => {
            await expectRejects(
                () =>
                    adminClient.query(assortmentDocument, {
                        input: { salesChannelId: kiosk.id, productVariantIds: ['T_999'] },
                    }),
                'No ProductVariant with the id',
            );
        });

        it('lets a promotion apply through some SalesChannels only', async () => {
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    conditions: [
                        {
                            code: 'sales_channel',
                            arguments: [{ name: 'salesChannelIds', value: JSON.stringify([kiosk.id]) }],
                        },
                    ],
                    actions: [
                        {
                            code: 'order_percentage_discount',
                            arguments: [{ name: 'discount', value: '10' }],
                        },
                    ],
                    translations: [{ languageCode: LanguageCode.en, name: 'Kiosk deal' }],
                },
            });
            const discountsThrough = async (token: string) => {
                shopClient.setSalesChannelToken(token);
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
                const { activeOrder } = await shopClient.query(activeOrderDiscountsDocument);
                return activeOrder.discounts.map((d: { description: string }) => d.description);
            };
            // A draft Order made through the kiosk keeps its SalesChannel, so the discount stays
            // when an Admin request in another SalesChannel prices it again
            const addToDraft = async (orderId: string, productVariantId: string) => {
                const { addItemToDraftOrder } = await adminClient.query(
                    gql`
                        mutation AddToDraftInSalesChannel($orderId: ID!, $input: AddItemToDraftOrderInput!) {
                            addItemToDraftOrder(orderId: $orderId, input: $input) {
                                ... on Order {
                                    discounts {
                                        description
                                    }
                                }
                                ... on ErrorResult {
                                    message
                                }
                            }
                        }
                    `,
                    { orderId, input: { productVariantId, quantity: 1 } },
                );
                return addItemToDraftOrder.discounts.map((d: { description: string }) => d.description);
            };
            try {
                expect(await discountsThrough(kiosk.token)).toEqual(['Kiosk deal']);
                expect(await discountsThrough(outlet.token)).toEqual([]);

                adminClient.setSalesChannelToken(kiosk.token);
                const { createDraftOrder } = await adminClient.query(gql`
                    mutation {
                        createDraftOrder {
                            id
                        }
                    }
                `);
                expect(await addToDraft(createDraftOrder.id, 'T_1')).toEqual(['Kiosk deal']);
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                expect(await addToDraft(createDraftOrder.id, 'T_3')).toEqual(['Kiosk deal']);
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
                await adminClient.query(deletePromotionDocument, {
                    id: (createPromotion as { id: string }).id,
                });
            }
        });
    });

    describe('in other Stores', () => {
        let euStore: { storeId: string; token: string; defaultMarketId: string };

        // A request in a global context can work in every Store
        beforeAll(async () => {
            adminClient.setSalesChannelToken(null);
            euStore = await createStore(adminClient, { code: 'eu-store', currencyCode: CurrencyCode.EUR });
        });

        afterAll(() => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it("names the Store of a request by the SalesChannel's", async () => {
            const { id, token } = await addSalesChannel(adminClient, {
                storeId: euStore.storeId,
                code: 'eu-app',
            });
            const { salesChannel } = await adminClient.query(salesChannelDocument, { id });
            expect(salesChannel?.storeId).toBe(euStore.storeId);
            shopClient.setSalesChannelToken(token);
            expect(await probe()).toEqual({
                storeId: euStore.storeId,
                marketCode: 'eu-store',
                salesChannelId: id,
                salesChannelCode: 'eu-app',
            });
        });

        it('gives a Store created after a further SalesChannel a SalesChannel of its own', async () => {
            const later = await createStore(adminClient, { code: 'later-store' });
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                storeId: later.storeId,
            });
            expect(salesChannels.items.map(s => [s.code, s.token, s.isDefault])).toEqual([
                ['later-store', later.token, true],
            ]);
            shopClient.setSalesChannelToken(later.token);
            expect(await probe()).toMatchObject({ storeId: later.storeId, salesChannelCode: 'later-store' });
        });

        describe('with allStores', () => {
            const byCode = { sort: { code: 'ASC' } } as const;

            afterEach(async () => {
                adminClient.setSellerHeader(undefined);
                adminClient.setStoreHeader(undefined);
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
            });

            it('lists the SalesChannels of every Store in a global context', async () => {
                const { stores } = await adminClient.query(storeIdsDocument);
                expect(stores.items).toHaveLength(4);
                const ofEachStore: Array<[string, string]> = [];
                for (const { id: storeId } of stores.items) {
                    const { salesChannels } = await adminClient.query(salesChannelsDocument, { storeId });
                    ofEachStore.push(
                        ...salesChannels.items.map((s): [string, string] => [s.code, s.storeId]),
                    );
                }
                const { salesChannels: all } = await adminClient.query(salesChannelsDocument, {
                    allStores: true,
                    options: byCode,
                });
                expect(all.items.map(s => [s.code, s.storeId])).toEqual(
                    ofEachStore.sort((a, b) => a[0].localeCompare(b[0])),
                );
                expect(all.totalItems).toBe(ofEachStore.length);
            });

            it('reads isDefault with the same number of queries for one and for several Stores', async () => {
                const { logger } = server.app.get(TransactionalConnection).rawConnection;
                const read = async (options?: { filter: { storeId: { eq: string } } }) => {
                    const logQuery = vi.spyOn(logger, 'logQuery');
                    try {
                        const { salesChannels } = await adminClient.query(salesChannelDefaultsDocument, {
                            options,
                        });
                        return { items: salesChannels.items, queryCount: logQuery.mock.calls.length };
                    } finally {
                        logQuery.mockRestore();
                    }
                };
                await read(); // Fills the caches which outlive a request
                const ofOne = await read({ filter: { storeId: { eq: euStore.storeId } } });
                const ofAll = await read();

                expect(ofOne.items.map(s => s.storeId)).toEqual([euStore.storeId, euStore.storeId]);
                const storeIds = [...new Set(ofAll.items.map(s => s.storeId))];
                expect(storeIds).toHaveLength(4);
                // Each Store has one default SalesChannel
                expect(
                    ofAll.items
                        .filter(s => s.isDefault)
                        .map(s => s.storeId)
                        .sort(),
                ).toEqual(storeIds.sort());
                expect(ofOne.queryCount).toBeGreaterThan(0);
                expect(ofAll.queryCount).toBe(ofOne.queryCount);
            });

            it('filters, sorts and pages them as one list', async () => {
                const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                    allStores: true,
                    options: { ...byCode, filter: { code: { contains: '-store' } }, skip: 1, take: 2 },
                });
                expect(salesChannels.items.map(s => s.code)).toEqual(['eu-store', 'later-store']);
                expect(salesChannels.totalItems).toBe(4);
            });

            it('still needs a storeId in a global context without it, or when it is false', async () => {
                for (const allStores of [undefined, null, false]) {
                    await expectRejects(
                        () => adminClient.query(salesChannelsDocument, { allStores }),
                        'A SalesChannel belongs to a Store: pass a storeId in a global context',
                    );
                }
            });

            it('rejects a storeId, which contradicts it', async () => {
                await expectRejects(
                    () =>
                        adminClient.query(salesChannelsDocument, {
                            allStores: true,
                            storeId: euStore.storeId,
                        }),
                    'The arguments allStores and storeId contradict each other',
                );
            });

            it('lists only the Store of a Store context', async () => {
                adminClient.setStoreHeader(euStore.storeId);
                const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                    allStores: true,
                    options: byCode,
                });
                expect(salesChannels.items.map(s => s.code)).toEqual(['eu-app', 'eu-store']);
                expect(salesChannels.totalItems).toBe(2);
            });

            it('gives a Store administrator the SalesChannels of the Store only', async () => {
                const storeAdmin = { emailAddress: 'eu-sales-channels@test.com', password: 'test-password' };
                await createAdminWithRole(
                    adminClient,
                    storeAdmin,
                    [Permission.ReadSalesChannel],
                    [storeScope(euStore.storeId)],
                );
                await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
                const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                    allStores: true,
                    options: byCode,
                });
                expect(salesChannels.items.map(s => s.code)).toEqual(['eu-app', 'eu-store']);
                expect(salesChannels.totalItems).toBe(2);
            });

            it('refuses a Seller context, as without it', async () => {
                const { createSeller } = await adminClient.query(createSellerDocument, {
                    input: { name: 'SalesChannel Seller' },
                });
                const sellerAdmin = { emailAddress: 'seller-channels@test.com', password: 'test-password' };
                await createAdminWithRole(
                    adminClient,
                    sellerAdmin,
                    [Permission.ReadSalesChannel, Permission.ReadProduct],
                    [sellerScope(createSeller.id)],
                );
                const expectRefused = async () => {
                    for (const allStores of [undefined, true]) {
                        await expectRejects(
                            () => adminClient.query(salesChannelsDocument, { allStores }),
                            'You are not currently authorized to perform this action',
                        );
                    }
                };
                // A global administrator who acts for the Seller, then its own administrator
                adminClient.setSellerHeader(createSeller.id);
                await expectRefused();
                await adminClient.asUserWithCredentials(sellerAdmin.emailAddress, sellerAdmin.password);
                await expectRefused();
            });
        });

        it('needs a SalesChannel or Settings permission', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'no-sales-channels',
                    description: 'None',
                    permissions: [Permission.ReadOrder],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'no-sales-channels@test.com',
                    firstName: 'No',
                    lastName: 'SalesChannels',
                    password: 'test-password',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(euStore.storeId) }],
                },
            });
            await adminClient.asUserWithCredentials('no-sales-channels@test.com', 'test-password');
            adminClient.setSalesChannelToken(euStore.token);
            try {
                await expectRejects(
                    () => adminClient.query(salesChannelsDocument, {}),
                    'You are not currently authorized to perform this action',
                );
            } finally {
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();
            }
        });

        it('deletes the further SalesChannels of a Store with the Store', async () => {
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                storeId: euStore.storeId,
            });
            expect(salesChannels.totalItems).toBe(2);
            const { deleteStore } = await adminClient.query(deleteStoreDocument, { id: euStore.storeId });
            expect(deleteStore.result).toBe(DeletionResult.DELETED);
            const further = salesChannels.items.find(s => !s.isDefault);
            const { salesChannel } = await adminClient.query(salesChannelDocument, { id: further?.id ?? '' });
            expect(salesChannel).toBeNull();
        });
    });
});

/**
 * A storefront which cannot change the header of v3 yet sets the SalesChannel token key to
 * `vendure-token`.
 */
describe('SalesChannel token key set to vendure-token', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            apiOptions: { salesChannelTokenKey: 'vendure-token' },
            plugins: [ActiveSalesChannelProbePlugin],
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

    it('serves a client which sends the token in the vendure-token header', async () => {
        shopClient.setHeader('vendure-token', E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { activeSalesChannelProbe } = await shopClient.query<Probe>(probeDocument);
        expect(activeSalesChannelProbe).toMatchObject({ salesChannelCode: DEFAULT_STORE_CODE });
    });

    it('rejects a token which names no SalesChannel', async () => {
        shopClient.setHeader('vendure-token', 'no-such-token');
        await expectRejects(
            () => shopClient.query<Probe>(probeDocument),
            'No SalesChannel with the token "no-such-token" could be found',
        );
    });
});
