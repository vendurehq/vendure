import { Query, Resolver } from '@nestjs/graphql';
import { Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import {
    ApiKey,
    ChannelService,
    ConfigService,
    Ctx,
    mergeConfig,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    removeLegacyChannelTables,
    RequestContext,
    RoleAssignment,
    TransactionalConnection,
    User,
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
    stableJson,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { EntityManager, QueryRunner } from 'typeorm';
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
    // What a variant of the storefront shows without a price, by the path below the SKU
    const unpriced: Record<string, unknown> = {
        price: null,
        priceWithTax: null,
        'purchasable/isPurchasable': false,
        'purchasable/reason': 'UNAVAILABLE',
    };
    return {
        name: 'Seller products have no price in the marketplace Store (until Seller detection)',
        matches: (difference, { before, after }) => {
            const { probe, path } = difference;
            if (probe === 'storefronts') {
                const field = path.slice(4).join('/');
                return (
                    path[0] === DEFAULT &&
                    path[1] === 'products' &&
                    slugs.includes(path[2]) &&
                    field in unpriced &&
                    stableJson(difference.after) === stableJson(unpriced[field])
                );
            }
            if (probe !== 'buyerPays' || !path[0].startsWith(`${DEFAULT} `)) {
                return false;
            }
            if (path[1] === 'lines') {
                // A priced line which can no longer be bought
                return (
                    path.length === 3 &&
                    slugs.includes(path[2]) &&
                    PRICED.test(String(difference.before)) &&
                    difference.after === 'VARIANT_NOT_PURCHASABLE_ERROR'
                );
            }
            // The subtotal of a cart which held a Seller product is that of the lines still bought
            const cart = Object.keys(before.buyerPays?.[path[0]]?.lines ?? {});
            const linesAfter = after.buyerPays?.[path[0]]?.lines ?? {};
            return (
                path[1] === 'subTotal' &&
                path.length === 2 &&
                cart.some(slug => slugs.includes(slug)) &&
                difference.after === sumOfPricedLines(linesAfter)
            );
        },
    };
}

/** A line price of the `buyerPays` probe: `'<unitPrice>/<unitPriceWithTax>'` */
const PRICED = /^(\d+)\/(\d+)$/;

/** The subtotal of a cart with one of each priced line, as the probe writes it, or '' for none. */
function sumOfPricedLines(lines: Record<string, string>): string {
    const prices = Object.values(lines)
        .map(line => PRICED.exec(line))
        .filter((match): match is RegExpExecArray => !!match);
    if (!prices.length) {
        return '';
    }
    const sum = (index: number) => prices.reduce((total, match) => total + Number(match[index]), 0);
    return `${sum(1)}/${sum(2)}`;
}

/** An Administrator or an API key of the fixture, as the actors of the `visibleOrders` probe name it. */
interface FixtureActor {
    actor: string;
    find: (manager: EntityManager) => Promise<ID>;
}

function adminActor(name: string): FixtureActor {
    return {
        actor: `admin:${name}`,
        find: async manager =>
            (await manager.findOneByOrFail(User, { identifier: `${name}@example.com` })).id,
    };
}

function apiKeyActor(name: string): FixtureActor {
    return {
        actor: `apiKey:${name}`,
        find: async manager => {
            const keys = await manager.find(ApiKey, { relations: { translations: true } });
            const key = keys.find(k => k.translations.some(t => t.name === name));
            if (!key) {
                throw new Error(`No API key "${name}"`);
            }
            return key.userId;
        },
    };
}

/**
 * Removes every role assignment of the actor, as a broken migration which loses them would, and
 * returns a function which puts them back and checks that they are back.
 */
async function dropRoleAssignments(queryRunner: QueryRunner, actor: FixtureActor) {
    const { manager } = queryRunner;
    const userId = await actor.find(manager);
    const rows = await manager.find(RoleAssignment, { where: { userId } });
    expect(rows.length, actor.actor).toBeGreaterThan(0);
    await manager.delete(RoleAssignment, { userId });
    return async () => {
        await manager.insert(RoleAssignment, rows);
        expect(await manager.count(RoleAssignment, { where: { userId } }), actor.actor).toBe(rows.length);
    };
}

/**
 * The actors which a broken migration drops, one at a time: an Administrator of a Store other
 * than the default one, an Administrator of the default Channel (whom the migration widens), and
 * an API key. `undefined` where the fixture has none which can read orders.
 */
function droppedActors(fixture: FixtureDefinition): Array<[string, FixtureActor | undefined]> {
    const readsOrders = (a: { permissions: Permission[] }) => a.permissions.includes(Permission.ReadOrder);
    const admins = fixture.admins ?? [];
    const storeAdmin = admins.find(a => readsOrders(a) && !a.channels.includes(DEFAULT));
    const defaultAdmin = admins.find(a => readsOrders(a) && a.channels.includes(DEFAULT));
    const apiKey = (fixture.apiKeys ?? []).find(readsOrders);
    return [
        ['a Store Administrator', storeAdmin && adminActor(storeAdmin.name)],
        ['a default Channel Administrator', defaultAdmin && adminActor(defaultAdmin.name)],
        ['an API key', apiKey && apiKeyActor(apiKey.name)],
    ];
}

/** A value for the snapshot of the accepted differences: order codes are random, so a list is counted. */
function snapshotValue(value: unknown): string {
    return Array.isArray(value) ? `${value.length} order(s)` : stableJson(value);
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
        let accepted: AcceptedDifference[];

        // Loads the fixture, captures, migrates and captures again, so that every test below
        // reads a migrated database, whichever of them runs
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
                // The API keys of the plan sign in with their header
                mergeConfig(config, { authOptions: { tokenMethod: ['bearer', 'api-key'] } }),
            );
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            plan = fixturePlan(fixture, loaded);
            before = await captureBehaviour(loaded, plan);
            await migrateFixtureFromV3(fixture, loaded, queryRunner);
            after = await captureBehaviour(loaded, plan);
            accepted = await acceptedDifferences(fixture, queryRunner);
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
            // Every actor which may read orders reads them with some token, so that losing its
            // role assignments shows. The catalog Administrators read none, before and after.
            const actors = [
                ...(fixture.admins ?? []).map(a => ({
                    actor: `admin:${a.name}`,
                    permissions: a.permissions,
                })),
                ...(fixture.apiKeys ?? []).map(k => ({
                    actor: `apiKey:${k.name}`,
                    permissions: k.permissions,
                })),
            ];
            for (const { actor, permissions } of actors) {
                const views = Object.values(before.visibleOrders?.[actor] ?? {});
                expect(
                    views.some(codes => codes !== 'forbidden'),
                    actor,
                ).toBe(permissions.includes(Permission.ReadOrder));
            }
            const orderCodes = new Set(
                Object.values(before.orderDestinations ?? {}).flatMap(byCode => Object.keys(byCode)),
            );
            expect(orderCodes.size).toBe(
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
                expect(pays.subTotal, buyer).toMatch(/^\d+\/\d+$/);
            }
            for (const [name, storefront] of Object.entries(before.storefronts ?? {})) {
                expect(storefront.scope?.store, name).not.toBeNull();
                expect(storefront.scope?.market, name).not.toBeNull();
                expect(storefront.scope?.salesChannel, name).not.toBeNull();
                // The Market of `'<token> <marketCode>'`, rather than the token's default one
                const [, marketCode] = name.split(' ');
                if (marketCode) {
                    expect(storefront.scope?.market, name).toBe(marketCode);
                }
                expect(storefront.totalItems, name).toBeGreaterThan(0);
                // The whole catalog is on the first page, so a product which drops out is not
                // replaced by one of the next page
                expect(storefront.totalItems, name).toBeLessThanOrEqual(FIRST_PAGE);
            }
        });

        it('behaves the same after migrateChannelsFromV3()', async () => {
            const comparison = compareBehaviour(before, after, {
                accepted: [...accepted, ...((await options.accepted?.(queryRunner)) ?? [])],
            });
            expect(comparison.differences).toEqual([]);
            expect(
                comparison.accepted.map(
                    d =>
                        `${d.acceptedAs}: ${d.probe} ${d.path.join(' / ')}: ` +
                        `${snapshotValue(d.before)} -> ${snapshotValue(d.after)}`,
                ),
            ).toMatchSnapshot();
        });

        // A broken migration, which loses the role assignments of one actor, is noticed: the
        // orders that actor sees differ from before the migration, and nothing else does
        for (const [label, dropped] of droppedActors(fixture)) {
            if (!dropped) {
                it.skip(`reports a migration which drops ${label} (the fixture has none)`, () => undefined);
                continue;
            }
            it(`reports a migration which drops ${label}, in the orders that actor sees`, async () => {
                const restore = await dropRoleAssignments(queryRunner, dropped);
                try {
                    await clearServerCaches(loaded);
                    const broken = await captureBehaviour(loaded, { ...plan, probes: ['visibleOrders'] });
                    const { differences } = compareBehaviour(
                        { visibleOrders: before.visibleOrders },
                        broken,
                        {
                            accepted,
                        },
                    );
                    expect(differences.length).toBeGreaterThan(0);
                    expect(differences.filter(d => d.path[0] !== dropped.actor)).toEqual([]);
                } finally {
                    await restore();
                    await clearServerCaches(loaded);
                }
            });
        }
    });
}
