import { Query, Resolver } from '@nestjs/graphql';
import { Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    ChannelService,
    ConfigService,
    Ctx,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    removeLegacyChannelTables,
    RequestContext,
    TransactionalConnection,
    VendureConfig,
    VendurePlugin,
} from '@vendure/core';
import {
    AcceptedDifference,
    acceptGlobalWidening,
    acceptProductsLeavingStorefront,
    BehaviourSnapshot,
    captureBehaviour,
    compareBehaviour,
    RehearsalPlan,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import {
    DEFAULT,
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
} from '../fixtures/v3-channels';
import { rewindChannelsToV3, runGeneratedV4Statements } from '../utils/channels-v3';
import { currencyMarketCode } from '../utils/currency-market';

const silent = { info: () => undefined, warn: () => undefined };

/** The number of products on the first page of a storefront */
export const FIRST_PAGE = 20;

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
 * them, for the `readScope` option of the rehearsal plan. The Shop API has no query for them.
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

/**
 * The rehearsal plan of a loaded fixture: every Channel token, with the Markets of its further
 * currencies; every Administrator and API key; and the buyer of each order, who puts the products
 * of their orders in that Channel into a cart.
 */
export function fixturePlan(fixture: FixtureDefinition, loaded: LoadedFixture): RehearsalPlan {
    const extraCurrencies = new Map(
        (fixture.channels ?? []).map(c => [c.code, Object.keys(c.extraCurrencies ?? {})]),
    );
    const buyers = new Map<string, { token: string; emailAddress: string; productSlugs: Set<string> }>();
    for (const order of fixture.orders ?? []) {
        const key = `${order.channel} ${order.emailAddress}`;
        const buyer = buyers.get(key) ?? {
            token: order.channel,
            emailAddress: order.emailAddress,
            productSlugs: new Set<string>(),
        };
        order.products.forEach(slug => buyer.productSlugs.add(slug));
        buyers.set(key, buyer);
    }
    return {
        tokens: Object.fromEntries(
            Object.entries(loaded.channels).map(([code, { token }]) => [
                code,
                {
                    token,
                    marketCodes: (extraCurrencies.get(code) ?? []).map(currency =>
                        currencyMarketCode(currency, code === DEFAULT ? DEFAULT_CHANNEL_CODE : code),
                    ),
                },
            ]),
        ),
        admins: Object.fromEntries(
            (fixture.admins ?? []).map(({ name }) => [
                name,
                { emailAddress: `${name}@example.com`, password: 'test' },
            ]),
        ),
        apiKeys: loaded.apiKeys,
        buyers: [...buyers.values()].map(buyer => ({
            ...buyer,
            password: 'test',
            productSlugs: [...buyer.productSlugs],
        })),
        readScope: true,
        firstPage: FIRST_PAGE,
    };
}

/**
 * The server caches sessions, with their permissions, and the Store mirror of each token. Clear
 * them after the data changes underneath the server, before the next snapshot.
 */
export async function clearServerCaches(loaded: LoadedFixture) {
    await loaded.server.app.get(ConfigService).authOptions.sessionCacheStrategy.clear?.();
    loaded.server.app.get(ChannelService).clearStoreCaches();
}

/**
 * Takes the fixture's data back to v3 and runs the v4 data migration as a generated migration
 * does: `prepareChannelsMigration()`, the generated statements, `migrateChannelsFromV3()` and
 * `removeLegacyChannelTables()`.
 */
export async function migrateFixtureFromV3(
    fixture: FixtureDefinition,
    loaded: LoadedFixture,
    queryRunner: QueryRunner,
) {
    await rewindChannelsToV3(queryRunner);
    await prepareChannelsMigration(queryRunner);
    await runGeneratedV4Statements(queryRunner);
    await migrateChannelsFromV3(queryRunner, { log: silent, poolForChannel: fixturePools(fixture) });
    await removeLegacyChannelTables(queryRunner, { log: silent });
    await clearServerCaches(loaded);
}

/**
 * The differences which the migration makes on purpose, with its default options:
 *
 * - `'global'` widening: the Administrators with order permissions on the v3 default Channel get
 *   global role assignments, so they see in every Store what the SuperAdmin sees.
 * - The default Store no longer lists a product which the migration gives to another Store of its
 *   Seller: in v3 the default Channel had every product.
 */
export async function acceptedDifferences(
    fixture: FixtureDefinition,
    queryRunner: QueryRunner,
): Promise<AcceptedDifference[]> {
    const widened = (fixture.admins ?? [])
        .filter(a => a.channels.includes(DEFAULT) && a.permissions.includes(Permission.ReadOrder))
        .map(a => `admin:${a.name}`);
    return [
        acceptGlobalWidening(widened),
        acceptProductsLeavingStorefront(DEFAULT, await productsOfOtherStoresOfDefaultSeller(queryRunner)),
    ];
}

function productsOfOtherStoresOfDefaultSeller(queryRunner: QueryRunner): Promise<string[]> {
    return productsOfOtherStores(queryRunner, '=');
}

/**
 * The slugs of the products owned by a Store other than the default one, whose Seller is (`=`)
 * or is not (`<>`) the default Store's. A Store has its Channel's id, and the Channel has the
 * Seller.
 */
async function productsOfOtherStores(queryRunner: QueryRunner, seller: '=' | '<>'): Promise<string[]> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ slug: string }> = await queryRunner.query(
        `SELECT t.${esc('slug')} AS ${esc('slug')}
         FROM ${esc('product')} p
         JOIN ${esc('product_translation')} t ON t.${esc('baseId')} = p.${esc('id')}
         JOIN ${esc('channel')} s ON s.${esc('id')} = p.${esc('ownerStoreId')}
         JOIN ${esc('channel')} d ON d.${esc('code')} = '${DEFAULT_CHANNEL_CODE}'
         WHERE s.${esc('id')} <> d.${esc('id')} AND s.${esc('sellerId')} ${seller} d.${esc('sellerId')}`,
    );
    return [...new Set(rows.map(r => r.slug))];
}

/**
 * A difference of the multivendor fixture until Seller detection lands: the migration makes each
 * Seller Channel a Store which owns the Seller's products, and the marketplace's default Store
 * still lists them, but has no price for them, so they can't be bought there.
 *
 * TODO(v4-channels P9-1): with Seller detection, a pure Seller's token opens a SalesChannel of
 * the marketplace Store with an ONLY assortment, and the products keep their price. Drop this
 * then, and assert that case.
 */
export async function acceptSellerProductsWithoutPrice(
    queryRunner: QueryRunner,
): Promise<AcceptedDifference> {
    const slugs = await productsOfOtherStores(queryRunner, '<>');
    return {
        name: 'Seller products have no price in the marketplace Store (until Seller detection)',
        matches: ({ probe, path }) => {
            if (probe === 'storefronts') {
                return (
                    path[0] === DEFAULT &&
                    path[1] === 'products' &&
                    slugs.includes(path[2]) &&
                    path.length > 4
                );
            }
            return (
                probe === 'buyerPays' &&
                path[0].startsWith(`${DEFAULT} `) &&
                (path[1] === 'subTotal' || (path[1] === 'lines' && slugs.includes(path[2])))
            );
        },
    };
}

/**
 * Removes every role assignment of the Administrator, as a broken migration which loses one
 * would. It checks that the rehearsal notices a lost permission.
 */
async function dropRoleAssignments(queryRunner: QueryRunner, emailAddress: string) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await queryRunner.query(
        `DELETE FROM ${esc('role_assignment')} WHERE ${esc('userId')} IN
            (SELECT ${esc('id')} FROM ${esc('user')} WHERE ${esc('identifier')} = '${emailAddress}')`,
    );
}

/**
 * The full migration rehearsal. For each fixture it captures the four behaviour probes of
 * `@vendure/testing` (which orders each Administrator and API key sees, what a buyer pays, where
 * an export sends each order and which storefront each token opens), takes the data back to v3,
 * migrates it with `migrateChannelsFromV3()`, captures again and compares. Any difference fails,
 * but for those of {@link acceptedDifferences}.
 *
 * The "before" side is v4 code reading data in the v3 shape under the Channel shim, not a v3
 * server.
 *
 * @param config the result of `testConfig()` of the calling spec file
 */
export function rehearsalSuite(
    fixtures: FixtureDefinition[],
    config: Required<VendureConfig>,
    options: { accepted?: (queryRunner: QueryRunner) => Promise<AcceptedDifference[]> } = {},
) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let plan: RehearsalPlan;
        let before: BehaviourSnapshot;
        let after: BehaviourSnapshot;

        beforeAll(async () => {
            loaded = await loadFixture(
                {
                    ...fixture,
                    name: `${fixture.name}_rehearsal`,
                    config: {
                        ...fixture.config,
                        plugins: [...(fixture.config?.plugins ?? []), RehearsalScopePlugin],
                    },
                },
                config,
            );
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            plan = fixturePlan(fixture, loaded);
            before = await captureBehaviour(loaded, plan);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('fixture: each probe sees something', () => {
            const visible = Object.values(before.visibleOrders ?? {}).flatMap(byToken =>
                Object.values(byToken),
            );
            expect(visible.some(codes => codes !== 'forbidden' && codes.length > 0)).toBe(true);
            expect(Object.keys(before.orderDestinations ?? {}).length).toBe(
                (fixture.orders ?? []).length +
                    (fixture.orders ?? []).reduce(
                        (n, order) => n + new Set(Object.values(order.sellers ?? {})).size,
                        0,
                    ),
            );
            for (const [buyer, pays] of Object.entries(before.buyerPays ?? {})) {
                expect(
                    Object.values(pays.lines).every(line => /^\d+\/\d+$/.test(line)),
                    buyer,
                ).toBe(true);
            }
            for (const [name, storefront] of Object.entries(before.storefronts ?? {})) {
                expect(storefront.scope?.store, name).not.toBeNull();
                expect(storefront.scope?.market, name).not.toBeNull();
                expect(storefront.scope?.salesChannel, name).not.toBeNull();
                expect(storefront.totalItems, name).toBeGreaterThan(0);
                // The whole catalog is on the first page, so a product which drops out is not
                // replaced by one of the next page
                expect(storefront.totalItems, name).toBeLessThanOrEqual(FIRST_PAGE);
            }
        });

        it('behaves the same after migrateChannelsFromV3()', async () => {
            await migrateFixtureFromV3(fixture, loaded, queryRunner);
            after = await captureBehaviour(loaded, plan);

            const comparison = compareBehaviour(before, after, {
                accepted: [
                    ...(await acceptedDifferences(fixture, queryRunner)),
                    ...((await options.accepted?.(queryRunner)) ?? []),
                ],
            });
            expect(comparison.differences).toEqual([]);
            expect(
                comparison.accepted.map(d => `${d.acceptedAs}: ${d.probe} ${d.path.join(' / ')}`),
            ).toMatchSnapshot();
        });

        // A broken migration, which loses the role assignments of one Administrator, is noticed
        it('reports an Administrator who lost their role assignments', async () => {
            const admin = (fixture.admins ?? []).find(
                a => !a.channels.includes(DEFAULT) && a.permissions.includes(Permission.ReadOrder),
            );
            if (!admin) {
                return;
            }
            await dropRoleAssignments(queryRunner, `${admin.name}@example.com`);
            await clearServerCaches(loaded);
            const broken = await captureBehaviour(loaded, { ...plan, probes: ['visibleOrders'] });

            const { differences } = compareBehaviour({ visibleOrders: after.visibleOrders }, broken);
            expect(differences.length).toBeGreaterThan(0);
            expect(
                differences.every(d => d.probe === 'visibleOrders' && d.path[0] === `admin:${admin.name}`),
            ).toBe(true);
        });
    });
}
