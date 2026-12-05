import { Query, Resolver } from '@nestjs/graphql';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    ChannelService,
    Ctx,
    migrateChannelsToStores,
    migrateStoreCatalog,
    RequestContext,
    TransactionalConnection,
    VendureConfig,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import { DEFAULT, FixtureDefinition, LoadedFixture, loadFixture } from '../fixtures/v3-channels';

import { rewindStoreCatalogToV3 } from './store-catalog-migration-suite';

const silent = { info: () => undefined, warn: () => undefined };

/** The number of products on the first page of a storefront */
const FIRST_PAGE = 20;

@Resolver()
class RehearsalScopeResolver {
    @Query()
    rehearsalScope(@Ctx() ctx: RequestContext) {
        return {
            store: ctx.store?.code ?? null,
            market: ctx.market?.code ?? null,
            salesChannel: ctx.salesChannel?.code ?? null,
            currencyCode: ctx.currencyCode,
            languageCode: ctx.languageCode,
        };
    }
}

/**
 * Gives the Store, Market and SalesChannel which the request opens, as the request context has
 * them. The Shop API has no query for them.
 */
@VendurePlugin({
    shopApiExtensions: {
        schema: gql`
            type RehearsalScope {
                store: String
                market: String
                salesChannel: String
                currencyCode: String!
                languageCode: String!
            }
            extend type Query {
                rehearsalScope: RehearsalScope!
            }
        `,
        resolvers: [RehearsalScopeResolver],
    },
})
export class RehearsalScopePlugin {}

const storefrontDocument = gql`
    query RehearsalStorefront($take: Int!) {
        rehearsalScope {
            store
            market
            salesChannel
            currencyCode
            languageCode
        }
        products(options: { take: $take, sort: { id: ASC } }) {
            totalItems
            items {
                slug
                variants {
                    sku
                    currencyCode
                    price
                    priceWithTax
                    purchasable {
                        isPurchasable
                        reason
                    }
                }
            }
        }
    }
`;

interface Storefront {
    rehearsalScope: Record<
        'store' | 'market' | 'salesChannel' | 'currencyCode' | 'languageCode',
        string | null
    >;
    products: {
        totalItems: number;
        items: Array<{
            slug: string;
            variants: Array<{
                sku: string;
                currencyCode: string;
                price: number | null;
                priceWithTax: number | null;
                purchasable: { isPurchasable: boolean; reason: string | null };
            }>;
        }>;
    };
}

/** What the storefront of each Channel token shows to an anonymous shopper, keyed by Channel code */
export type StorefrontView = Record<string, Storefront>;

/** Opens the storefront of every Channel token of the fixture, as an anonymous shopper. */
export async function readStorefronts(loaded: LoadedFixture): Promise<StorefrontView> {
    const { shopClient } = loaded;
    await shopClient.asAnonymousUser();
    const view: StorefrontView = {};
    for (const code of Object.keys(loaded.channels).sort((a, b) => a.localeCompare(b))) {
        shopClient.setChannelToken(loaded.channels[code].token);
        view[code] = await shopClient.query<Storefront>(storefrontDocument, { take: FIRST_PAGE });
    }
    return view;
}

/**
 * The phase-6 partial migration rehearsal "which storefront each token opens". For every Channel
 * token of each fixture it records the Store, Market and SalesChannel that the token opens, and
 * the first products page with its prices, then takes the database back to the v3 catalog and
 * runs the v4 migration helpers of the Store mirror and the catalog. Any difference fails, but for
 * those of the default Store which {@link expectedDefaultStorefront} expects.
 *
 * The prices have no migration helper of their own yet: the base lists which the fixture wrote
 * are kept, so a price differs only when the migrated catalog lists the variant differently.
 *
 * @param config the result of `testConfig()` of the calling spec file
 */
export function storefrontRehearsalSuite(fixtures: FixtureDefinition[], config: Required<VendureConfig>) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let before: StorefrontView;

        beforeAll(async () => {
            loaded = await loadFixture(
                {
                    ...fixture,
                    name: `${fixture.name}_tokens`,
                    config: {
                        ...fixture.config,
                        plugins: [...(fixture.config?.plugins ?? []), RehearsalScopePlugin],
                    },
                },
                config,
            );
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            before = await readStorefronts(loaded);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('each token opens a Store, Market and SalesChannel, and products with prices', () => {
            for (const [code, storefront] of Object.entries(before)) {
                const { rehearsalScope, products } = storefront;
                expect(rehearsalScope.store, code).not.toBeNull();
                expect(rehearsalScope.market, code).not.toBeNull();
                expect(rehearsalScope.salesChannel, code).not.toBeNull();
                expect(products.totalItems, code).toBeGreaterThan(0);
                // The whole catalog is on the first page, so a product which drops out is not
                // replaced by one of the next page
                expect(products.totalItems, code).toBeLessThanOrEqual(FIRST_PAGE);
            }
        });

        it('each token opens the same storefront after the migration', async () => {
            await rewindStoreCatalogToV3(queryRunner);
            await migrateChannelsToStores(queryRunner, { log: silent });
            await migrateStoreCatalog(queryRunner, { log: silent });
            // The server caches the Store mirror of each token
            loaded.server.app.get(ChannelService).clearStoreCaches();

            const after = await readStorefronts(loaded);
            const expected: StorefrontView = {
                ...before,
                [DEFAULT]: await expectedDefaultStorefront(queryRunner, before[DEFAULT]),
            };
            expect(Object.keys(after)).toEqual(Object.keys(expected));
            for (const code of Object.keys(expected)) {
                expect(after[code], `the storefront of "${code}"`).toEqual(expected[code]);
            }
        });
    });
}

/**
 * What the default Store's storefront shows after the migration. In v3 the default Channel has
 * every product, also those which the migration gives to another Store:
 *
 * - A product owned by another Store of the default Store's Seller is no longer shown, as
 *   `expectViewsAsBefore()` of the catalog migration expects.
 * - A product owned by a Store of another Seller is still listed, but has no price: a Store-owned
 *   product is priced from its owner's base list or the Store's own, and the fixture wrote the
 *   default Channel's prices to the global list.
 */
async function expectedDefaultStorefront(queryRunner: QueryRunner, before: Storefront): Promise<Storefront> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const owners: Array<{ slug: string; ownerSeller: unknown; ownerCode: string | null }> =
        await queryRunner.query(
            `SELECT t.${esc('slug')} AS ${esc('slug')}, c.${esc('code')} AS ${esc('ownerCode')},
                c.${esc('sellerId')} AS ${esc('ownerSeller')}
             FROM ${esc('product')} p
             JOIN ${esc('product_translation')} t ON t.${esc('baseId')} = p.${esc('id')}
             LEFT JOIN ${esc('channel')} c ON c.${esc('id')} = p.${esc('ownerStoreId')}`,
        );
    const [defaultChannel]: Array<{ sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('sellerId')} AS ${esc('sellerId')} FROM ${esc('channel')} WHERE ${esc('code')} = '${DEFAULT_CHANNEL_CODE}'`,
    );
    const ownerOf = new Map(owners.map(o => [o.slug, o]));
    const ownedBy = (slug: string, sameSeller: boolean) => {
        const owner = ownerOf.get(slug);
        return (
            owner?.ownerCode != null &&
            owner.ownerCode !== DEFAULT_CHANNEL_CODE &&
            (String(owner.ownerSeller) === String(defaultChannel.sellerId)) === sameSeller
        );
    };
    const items = before.products.items
        .filter(item => !ownedBy(item.slug, true))
        .map(item =>
            ownedBy(item.slug, false)
                ? {
                      ...item,
                      // TODO(v4-channels P2-4): the price helper moves the default Channel's prices to the default Store's base list, so these keep their price.
                      variants: item.variants.map(variant => ({
                          ...variant,
                          price: null,
                          priceWithTax: null,
                          purchasable: { isPurchasable: false, reason: 'UNAVAILABLE' },
                      })),
                  }
                : item,
        );
    return {
        ...before,
        products: {
            totalItems: before.products.totalItems - (before.products.items.length - items.length),
            items,
        },
    };
}
