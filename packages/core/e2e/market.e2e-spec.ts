import { Query, Resolver } from '@nestjs/graphql';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { Ctx, mergeConfig, PluginCommonModule, RequestContext, VendurePlugin } from '@vendure/core';
import {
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
    createRoleDocument,
    deleteChannelDocument,
    getCountryListDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';

async function expectRejects(operation: () => Promise<unknown>, message: string) {
    await expect(operation()).rejects.toThrow(message);
}

/** Reports the Market and currency of the request's context. */
@Resolver()
class ActiveMarketResolver {
    @Query()
    activeMarketProbe(@Ctx() ctx: RequestContext) {
        return { id: ctx.market?.id, code: ctx.market?.code, currencyCode: ctx.currencyCode };
    }
}

const probeSchema = gql`
    type ActiveMarketProbe {
        id: ID
        code: String
        currencyCode: String
    }
    extend type Query {
        activeMarketProbe: ActiveMarketProbe!
    }
`;

@VendurePlugin({
    imports: [PluginCommonModule],
    shopApiExtensions: { schema: probeSchema, resolvers: [ActiveMarketResolver] },
    adminApiExtensions: { schema: probeSchema, resolvers: [ActiveMarketResolver] },
})
class ActiveMarketProbePlugin {}

const activeMarketDocument = gql`
    query ActiveMarketProbe {
        activeMarketProbe {
            id
            code
            currencyCode
        }
    }
`;

const marketFragment = graphql(`
    fragment MarketFields on Market {
        id
        storeId
        code
        isDefault
        currencyCode
        defaultLanguageCode
        availableLanguageCodes
        pricesIncludeTax
        taxCountryCode
        defaultTaxZone {
            id
        }
        defaultShippingZone {
            id
        }
        countries {
            id
            code
        }
    }
`);

const marketsDocument = graphql(
    `
        query Markets($storeId: ID, $options: MarketListOptions) {
            markets(storeId: $storeId, options: $options) {
                items {
                    ...MarketFields
                }
                totalItems
            }
        }
    `,
    [marketFragment],
);

const marketDocument = graphql(
    `
        query Market($id: ID!) {
            market(id: $id) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const createMarketDocument = graphql(
    `
        mutation CreateMarket($input: CreateMarketInput!) {
            createMarket(input: $input) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const updateMarketDocument = graphql(
    `
        mutation UpdateMarket($input: UpdateMarketInput!) {
            updateMarket(input: $input) {
                ...MarketFields
            }
        }
    `,
    [marketFragment],
);

const getChannelDocument = graphql(`
    query MarketChannel($id: ID!) {
        channel(id: $id) {
            id
            code
            pricesIncludeTax
        }
    }
`);

const deleteMarketDocument = graphql(`
    mutation DeleteMarket($id: ID!) {
        deleteMarket(id: $id) {
            result
            message
        }
    }
`);

const createZoneDocument = graphql(`
    mutation CreateZoneForMarket($input: CreateZoneInput!) {
        createZone(input: $input) {
            id
        }
    }
`);

const deleteZoneDocument = graphql(`
    mutation DeleteZoneOfMarket($id: ID!) {
        deleteZone(id: $id) {
            result
            message
        }
    }
`);

const shopProductsDocument = gql`
    query MarketProducts {
        products(options: { take: 1 }) {
            items {
                id
                variants {
                    currencyCode
                }
            }
        }
    }
`;

/**
 * A Store sells into Markets: regions with one currency each. Part of the v4 Channel redesign:
 * while Channel exists, each Channel's Store has a default Market which mirrors the Channel, and
 * further Markets are created with the Market API. Prices and taxes don't read the Market yet.
 */
describe('Markets', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { plugins: [ActiveMarketProbePlugin] }),
    );
    const storeAdmin = { emailAddress: 'market-admin@test.com', password: 'test-password' };

    let countryIds: Record<string, string>;
    let defaultStoreId: string;
    let defaultMarketId: string;
    let euStore: { storeId: string; token: string; defaultMarketId: string };
    let atMarketId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { countries } = await adminClient.query(getCountryListDocument, {});
        countryIds = Object.fromEntries(countries.items.map(c => [c.code, c.id]));
        euStore = await createStore(adminClient, {
            code: 'eu-store',
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // A failed test must not leave its Market header to the next one
    afterEach(() => {
        shopClient.setMarketCode(null);
        adminClient.setMarketCode(null);
    });

    describe("a Store's default Market", () => {
        it('is the Market of the Channel, with its id and settings', async () => {
            const { markets } = await adminClient.query(marketsDocument, {});
            expect(markets.totalItems).toBe(1);
            const [market] = markets.items;
            defaultStoreId = market.storeId;
            defaultMarketId = market.id;
            expect(market.isDefault).toBe(true);
            expect(market.id).toBe(market.storeId);
            expect(market.code).toBe('__default_channel__');
            expect(market.currencyCode).toBe(CurrencyCode.USD);
        });

        it('is the default Market of a Store which createStore() made', async () => {
            const { markets } = await adminClient.query(marketsDocument, { storeId: euStore.storeId });
            expect(markets.items.map(m => [m.id, m.isDefault, m.currencyCode])).toEqual([
                [euStore.defaultMarketId, true, CurrencyCode.EUR],
            ]);
        });

        it('writes its settings to the Channel, which writes them to the Market', async () => {
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: { id: euStore.defaultMarketId, pricesIncludeTax: false, taxCountryCode: 'GB' },
            });
            expect(updateMarket.pricesIncludeTax).toBe(false);
            expect(updateMarket.taxCountryCode).toBe('GB');
            const { channel } = await adminClient.query(getChannelDocument, { id: euStore.storeId });
            expect(channel?.pricesIncludeTax).toBe(false);
        });

        it("can't change its code, which is the Channel's", async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: euStore.defaultMarketId, code: 'renamed' },
                    }),
                "The code of a Store's default Market is the code of its Channel",
            );
        });

        it("can't be deleted", async () => {
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, {
                id: euStore.defaultMarketId,
            });
            expect(deleteMarket.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteMarket.message).toContain('is the default Market of its Store');
        });
    });

    describe('CRUD in a global context', () => {
        it('creates a Market in the given Store', async () => {
            const { createMarket: market } = await adminClient.query(createMarketDocument, {
                input: {
                    storeId: euStore.storeId,
                    code: 'at',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    taxCountryCode: 'AT',
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                    countryIds: [countryIds.AT],
                },
            });
            atMarketId = market.id;
            expect(market).toEqual(
                expect.objectContaining({
                    storeId: euStore.storeId,
                    code: 'at',
                    isDefault: false,
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    availableLanguageCodes: [LanguageCode.en],
                    taxCountryCode: 'AT',
                    defaultTaxZone: { id: 'T_1' },
                    countries: [{ id: countryIds.AT, code: 'AT' }],
                }),
            );
        });

        it('lists the Markets of the Store', async () => {
            const { markets } = await adminClient.query(marketsDocument, {
                storeId: euStore.storeId,
                options: { sort: { code: 'ASC' } },
            });
            expect(markets.items.map(m => m.code)).toEqual(['at', 'eu-store']);
        });

        it('rejects a code which the Store already has', async () => {
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: euStore.storeId,
                            code: 'at',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                        },
                    }),
                'The Store already has a Market with the code "at"',
            );
        });

        it('allows the same code in another Store', async () => {
            const market = await createMarket(adminClient, {
                storeId: defaultStoreId,
                code: 'at',
                currencyCode: CurrencyCode.EUR,
            });
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: market.id });
            expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        });

        it('rejects an unknown tax country and a language which is not available', async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: atMarketId, taxCountryCode: 'XX' },
                    }),
                'The taxCountryCode "XX" is not the code of a country',
            );
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: atMarketId, availableLanguageCodes: [LanguageCode.ja] },
                    }),
                'The language "ja" is not one of the available languages',
            );
        });

        it('updates a Market which is not the default', async () => {
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: {
                    id: atMarketId,
                    code: 'austria',
                    countryIds: [countryIds.AT, countryIds.GB],
                    pricesIncludeTax: false,
                },
            });
            expect(updateMarket.code).toBe('austria');
            expect(updateMarket.pricesIncludeTax).toBe(false);
            expect(updateMarket.countries.map(c => c.code).sort()).toEqual(['AT', 'GB']);
            // The Channel keeps its own settings
            const { channel } = await adminClient.query(getChannelDocument, { id: euStore.storeId });
            expect(channel?.code).toBe('eu-store');
            await adminClient.query(updateMarketDocument, { input: { id: atMarketId, code: 'at' } });
        });

        // The Channel's code is its Market's code, so it must be free among the Store's Markets
        it('rejects a Channel code which another Market of its Store has', async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateChannelDocument, {
                        input: { id: euStore.storeId, code: 'at' },
                    }),
                'The Store already has a Market with the code "at"',
            );
            const { channel } = await adminClient.query(getChannelDocument, { id: euStore.storeId });
            expect(channel?.code).toBe('eu-store');
        });

        it("lists the default Channel's Store without a storeId", async () => {
            const { markets } = await adminClient.query(marketsDocument, {});
            expect(markets.items.map(m => m.id)).toEqual([defaultMarketId]);
        });
    });

    describe('Market resolution', () => {
        it("uses the Store's default Market without a Market header", async () => {
            shopClient.setChannelToken(euStore.token);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(euStore.defaultMarketId);
        });

        it('uses the Market which the header names', async () => {
            shopClient.setChannelToken(euStore.token);
            shopClient.setMarketCode('at');
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe).toEqual({ id: atMarketId, code: 'at', currencyCode: CurrencyCode.EUR });
            // Catalog queries work in the second Market (the new Store lists no products yet)
            const { products } = await shopClient.query(shopProductsDocument);
            expect(products.items).toEqual([]);
            shopClient.setMarketCode(null);
        });

        it('rejects a code which names no Market of the Store', async () => {
            shopClient.setChannelToken(euStore.token);
            shopClient.setMarketCode('ch');
            await expectRejects(
                () => shopClient.query(activeMarketDocument),
                'The Store "eu-store" has no Market with the code "ch"',
            );
            shopClient.setMarketCode(null);
        });

        it("rejects the code of another Store's Market", async () => {
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            shopClient.setMarketCode('at');
            await expectRejects(
                () => shopClient.query(activeMarketDocument),
                'has no Market with the code "at"',
            );
            shopClient.setMarketCode(null);
        });

        it('uses the only Market of a Store without a header', async () => {
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(defaultMarketId);
        });

        it('resolves the Market of Admin API requests too', async () => {
            adminClient.setChannelToken(euStore.token);
            adminClient.setMarketCode('at');
            const { activeMarketProbe } = await adminClient.query(activeMarketDocument);
            expect(activeMarketProbe.id).toBe(atMarketId);
            adminClient.setMarketCode(null);
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    describe('in a Store context', () => {
        beforeAll(async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'market-manager',
                    description: 'Manages Markets',
                    permissions: [
                        Permission.ReadMarket,
                        Permission.CreateMarket,
                        Permission.UpdateMarket,
                        Permission.DeleteMarket,
                    ],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: storeAdmin.emailAddress,
                    firstName: 'Market',
                    lastName: 'Admin',
                    password: storeAdmin.password,
                    roleAssignments: [{ roleId: createRole.id, channelId: euStore.storeId }],
                },
            });
            await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
            adminClient.setChannelToken(euStore.token);
        });

        afterAll(async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();
        });

        it("lists the Markets of the context's Store", async () => {
            const { markets } = await adminClient.query(marketsDocument, {});
            expect(markets.items.map(m => m.id).sort()).toEqual([atMarketId, euStore.defaultMarketId].sort());
        });

        it("can't read a Market of another Store", async () => {
            const { market } = await adminClient.query(marketDocument, { id: defaultMarketId });
            expect(market).toBeNull();
            await expectRejects(
                () => adminClient.query(marketsDocument, { storeId: defaultStoreId }),
                'You are not currently authorized to perform this action',
            );
        });

        it("creates, updates and deletes a Market in the context's Store", async () => {
            const { createMarket: de } = await adminClient.query(createMarketDocument, {
                input: {
                    code: 'de',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    countryIds: [countryIds.GB],
                },
            });
            expect(de.storeId).toBe(euStore.storeId);
            const { updateMarket } = await adminClient.query(updateMarketDocument, {
                input: { id: de.id, taxCountryCode: 'GB' },
            });
            expect(updateMarket.taxCountryCode).toBe('GB');
            const { deleteMarket } = await adminClient.query(deleteMarketDocument, { id: de.id });
            expect(deleteMarket.result).toBe(DeletionResult.DELETED);
        });

        it("can't create a Market in another Store", async () => {
            await expectRejects(
                () =>
                    adminClient.query(createMarketDocument, {
                        input: {
                            storeId: defaultStoreId,
                            code: 'other',
                            currencyCode: CurrencyCode.EUR,
                            defaultLanguageCode: LanguageCode.en,
                            pricesIncludeTax: true,
                        },
                    }),
                'You are not currently authorized to perform this action',
            );
        });

        it("can't update or delete a Market of another Store", async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: defaultMarketId, pricesIncludeTax: true },
                    }),
                'No Market with the id',
            );
            await expectRejects(
                () => adminClient.query(deleteMarketDocument, { id: defaultMarketId }),
                'No Market with the id',
            );
        });

        it("needs UpdateChannel to change the Store's default Market", async () => {
            await expectRejects(
                () =>
                    adminClient.query(updateMarketDocument, {
                        input: { id: euStore.defaultMarketId, pricesIncludeTax: true },
                    }),
                'You are not currently authorized to perform this action',
            );
        });
    });

    describe('permissions', () => {
        it('needs a Market or Settings permission', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code: 'no-markets', description: 'No Markets', permissions: [Permission.ReadOrder] },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'no-markets@test.com',
                    firstName: 'No',
                    lastName: 'Markets',
                    password: 'test-password',
                    roleAssignments: [{ roleId: createRole.id, channelId: euStore.storeId }],
                },
            });
            await adminClient.asUserWithCredentials('no-markets@test.com', 'test-password');
            adminClient.setChannelToken(euStore.token);
            try {
                await expectRejects(
                    () => adminClient.query(marketsDocument, {}),
                    'You are not currently authorized to perform this action',
                );
            } finally {
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.asSuperAdmin();
            }
        });
    });

    describe('with other entities', () => {
        it("can't delete a Zone which is a Market's default zone", async () => {
            const { createZone } = await adminClient.query(createZoneDocument, {
                input: { name: 'Alps', memberIds: [countryIds.AT] },
            });
            await adminClient.query(updateMarketDocument, {
                input: { id: atMarketId, defaultShippingZoneId: createZone.id },
            });
            const { deleteZone } = await adminClient.query(deleteZoneDocument, { id: createZone.id });
            expect(deleteZone.result).toBe(DeletionResult.NOT_DELETED);
            expect(deleteZone.message).toContain('following Markets: at');
        });

        it('gives a Channel created after a further Market a Market of its own', async () => {
            const later = await createStore(adminClient, {
                code: 'later-store',
                currencyCode: CurrencyCode.GBP,
            });
            const { markets } = await adminClient.query(marketsDocument, { storeId: later.storeId });
            expect(markets.items.map(m => [m.id, m.code, m.isDefault])).toEqual([
                [later.defaultMarketId, 'later-store', true],
            ]);
            shopClient.setChannelToken(later.token);
            const { activeMarketProbe } = await shopClient.query(activeMarketDocument);
            expect(activeMarketProbe).toEqual({
                id: later.defaultMarketId,
                code: 'later-store',
                currencyCode: CurrencyCode.GBP,
            });
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        it('deletes the further Markets of a Store with its Channel', async () => {
            const { deleteChannel } = await adminClient.query(deleteChannelDocument, { id: euStore.storeId });
            expect(deleteChannel.result).toBe(DeletionResult.DELETED);
            const { market } = await adminClient.query(marketDocument, { id: atMarketId });
            expect(market).toBeNull();
        });
    });
});
