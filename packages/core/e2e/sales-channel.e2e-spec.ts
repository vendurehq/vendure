import { Query, Resolver } from '@nestjs/graphql';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    DEFAULT_CHANNEL_TOKEN_KEY,
    DEFAULT_SALES_CHANNEL_TOKEN_KEY,
} from '@vendure/common/lib/shared-constants';
import { Ctx, mergeConfig, PluginCommonModule, RequestContext, VendurePlugin } from '@vendure/core';
import {
    createSalesChannel as addSalesChannel,
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
    deleteChannelDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, getActiveOrderDocument } from './graphql/shop-definitions';

async function expectRejects(operation: () => Promise<unknown>, message: string) {
    await expect(operation()).rejects.toThrow(message);
}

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
        query SalesChannels($storeId: ID) {
            salesChannels(storeId: $storeId) {
                items {
                    ...SalesChannelFields
                }
                totalItems
            }
        }
    `,
    [salesChannelFragment],
);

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

const deleteSalesChannelDocument = graphql(`
    mutation DeleteSalesChannel($id: ID!) {
        deleteSalesChannel(id: $id) {
            result
            message
        }
    }
`);

const deleteMarketDocument = graphql(`
    mutation DeleteMarketOfSalesChannel($id: ID!) {
        deleteMarket(id: $id) {
            result
            message
        }
    }
`);

/**
 * A SalesChannel is where a sale happens. A Store can have several, each with its own token,
 * which Shop API requests send in the SalesChannel token header (`vendure-token` stays as an
 * alias). Part of the v4 Channel redesign: while Channel exists, each Store's default SalesChannel
 * mirrors its Channel and has the Channel's token.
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
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setHeader(DEFAULT_CHANNEL_TOKEN_KEY, null);
        shopClient.setMarketCode(null);
    });

    describe("a Store's default SalesChannel", () => {
        it('is the SalesChannel of the Channel, with its token', async () => {
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {});
            expect(salesChannels.totalItems).toBe(1);
            const [salesChannel] = salesChannels.items;
            defaultStoreId = salesChannel.storeId;
            defaultSalesChannelId = salesChannel.id;
            expect(salesChannel).toMatchObject({
                code: '__default_channel__',
                token: E2E_DEFAULT_CHANNEL_TOKEN,
                isDefault: true,
                allowedMarkets: [],
            });
            expect(salesChannel.defaultMarket?.code).toBe('__default_channel__');
        });

        it('serves a Shop API request without a token while it is the only one', async () => {
            shopClient.setChannelToken(null);
            expect(await probe()).toEqual({
                storeId: defaultStoreId,
                marketCode: '__default_channel__',
                salesChannelId: defaultSalesChannelId,
                salesChannelCode: '__default_channel__',
            });
        });

        it("can't change its code or token, which are the Channel's", async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateSalesChannelDocument, {
                        input: { id: defaultSalesChannelId, token: 'other-token' },
                    }),
                'are those of its Channel',
            );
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
                defaultMarket: { code: '__default_channel__' },
            });
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {});
            expect(salesChannels.items.map(s => [s.code, s.isDefault])).toEqual([
                ['__default_channel__', true],
                ['app', false],
            ]);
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
                        input: { code: 'web', token: E2E_DEFAULT_CHANNEL_TOKEN },
                    }),
                'already has the token',
            );
        });

        it('keeps a Channel from taking its code or token', async () => {
            await expectRejects(
                () =>
                    adminClient.query(createChannelDocument, {
                        input: {
                            code: 'clash',
                            token: 'app-token',
                            defaultLanguageCode: LanguageCode.en,
                            defaultCurrencyCode: CurrencyCode.USD,
                            pricesIncludeTax: false,
                            defaultShippingZoneId: 'T_1',
                            defaultTaxZoneId: 'T_1',
                        },
                    }),
                'already has the token',
            );
            await expectRejects(
                () =>
                    adminClient.query(updateChannelDocument, {
                        input: { id: defaultStoreId, code: 'app' },
                    }),
                'already has a SalesChannel with the code "app"',
            );
        });
    });

    describe('Shop API requests', () => {
        it('are in the SalesChannel whose token they send in the SalesChannel header', async () => {
            shopClient.setChannelToken(app.token);
            expect(await probe()).toMatchObject({ storeId: defaultStoreId, salesChannelCode: 'app' });
        });

        it('accept the token in the deprecated vendure-token header', async () => {
            shopClient.setChannelToken(null);
            shopClient.setHeader(DEFAULT_CHANNEL_TOKEN_KEY, app.token);
            expect(await probe()).toMatchObject({ salesChannelCode: 'app' });
            // The SalesChannel header wins
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            expect(await probe()).toMatchObject({ salesChannelCode: '__default_channel__' });
        });

        it('fail without a token once the Store has several SalesChannels', async () => {
            shopClient.setChannelToken(null);
            await expectRejects(
                () => probe(),
                `has several SalesChannels, so a Shop API request must name one by its token in the "${DEFAULT_SALES_CHANNEL_TOKEN_KEY}" header`,
            );
        });

        it('fail with a token which names no SalesChannel and no Channel', async () => {
            shopClient.setChannelToken('no-such-token');
            await expectRejects(() => probe(), 'No Channel with the token "no-such-token" could be found');
        });

        it('share the active order of the Store between its SalesChannels', async () => {
            shopClient.setChannelToken(app.token);
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            const order = addItemToOrder as { code?: string; message?: string };
            expect(order.message).toBeUndefined();
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder?.code).toBe(order.code);
        });
    });

    describe('allowed Markets', () => {
        let atMarketId: string;
        let pos: { id: string; token: string };

        beforeAll(async () => {
            ({ id: atMarketId } = await createMarket(adminClient, {
                code: 'at',
                currencyCode: CurrencyCode.USD,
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
            shopClient.setChannelToken(pos.token);
            expect(await probe()).toMatchObject({ salesChannelCode: 'pos', marketCode: 'at' });
            shopClient.setMarketCode('__default_channel__');
            await expectRejects(() => probe(), 'has no Market with the code "__default_channel__"');
        });

        it('leave Admin API requests in any Market of the Store', async () => {
            adminClient.setChannelToken(pos.token);
            adminClient.setMarketCode('__default_channel__');
            try {
                const { activeSalesChannelProbe } = await adminClient.query<Probe>(probeDocument);
                expect(activeSalesChannelProbe).toMatchObject({
                    salesChannelCode: 'pos',
                    marketCode: '__default_channel__',
                });
            } finally {
                adminClient.setMarketCode(null);
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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
            expect(updateSalesChannel.defaultMarket?.code).toBe('__default_channel__');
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

    describe('in other Stores', () => {
        let euStore: { storeId: string; token: string; defaultMarketId: string };

        beforeAll(async () => {
            euStore = await createStore(adminClient, { code: 'eu-store', currencyCode: CurrencyCode.EUR });
        });

        it("names the Store of a request by the SalesChannel's", async () => {
            const { id, token } = await addSalesChannel(adminClient, {
                storeId: euStore.storeId,
                code: 'eu-app',
            });
            const { salesChannel } = await adminClient.query(salesChannelDocument, { id });
            expect(salesChannel?.storeId).toBe(euStore.storeId);
            shopClient.setChannelToken(token);
            expect(await probe()).toEqual({
                storeId: euStore.storeId,
                marketCode: 'eu-store',
                salesChannelId: id,
                salesChannelCode: 'eu-app',
            });
        });

        it('gives a Channel created after a further SalesChannel a SalesChannel of its own', async () => {
            const later = await createStore(adminClient, { code: 'later-store' });
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                storeId: later.storeId,
            });
            expect(salesChannels.items.map(s => [s.code, s.token, s.isDefault])).toEqual([
                ['later-store', later.token, true],
            ]);
            shopClient.setChannelToken(later.token);
            expect(await probe()).toMatchObject({ storeId: later.storeId, salesChannelCode: 'later-store' });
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
                    roleAssignments: [{ roleId: createRole.id, channelId: euStore.storeId }],
                },
            });
            await adminClient.asUserWithCredentials('no-sales-channels@test.com', 'test-password');
            adminClient.setChannelToken(euStore.token);
            try {
                await expectRejects(
                    () => adminClient.query(salesChannelsDocument, {}),
                    'You are not currently authorized to perform this action',
                );
            } finally {
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.asSuperAdmin();
            }
        });

        it('deletes the further SalesChannels of a Store with its Channel', async () => {
            const { salesChannels } = await adminClient.query(salesChannelsDocument, {
                storeId: euStore.storeId,
            });
            expect(salesChannels.totalItems).toBe(2);
            const { deleteChannel } = await adminClient.query(deleteChannelDocument, { id: euStore.storeId });
            expect(deleteChannel.result).toBe(DeletionResult.DELETED);
            const further = salesChannels.items.find(s => !s.isDefault);
            const { salesChannel } = await adminClient.query(salesChannelDocument, { id: further?.id ?? '' });
            expect(salesChannel).toBeNull();
        });
    });
});
