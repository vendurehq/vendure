import { Query, Resolver } from '@nestjs/graphql';
import { TEST_SETUP_TIMEOUT_MS } from '@tools/e2e/test-config';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    ApiKey,
    StoreService,
    ConfigService,
    Ctx,
    EntityIdStrategy,
    mergeConfig,
    RequestContext,
    RoleAssignment,
    TransactionalConnection,
    User,
    VendureConfig,
    VendurePlugin,
} from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    migrateChannelsFromV3,
    prepareChannelsMigration,
    removeLegacyChannelTables,
} from '@vendure/core/upgrade';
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
import fs from 'fs';
import gql from 'graphql-tag';
import { join as joinPath } from 'path';
import { EntityManager, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
                        currencyMarketCode(currency, code === DEFAULT ? V3_DEFAULT_CHANNEL_CODE : code),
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
    loaded.server.app.get(StoreService).clearStoreCaches();
}

/**
 * Takes the fixture's data back to v3 and runs the v4 data migration as a generated migration
 * does: `prepareChannelsMigration()`, the generated statements, `migrateChannelsFromV3()` and
 * `removeLegacyChannelTables()`. Returns the {@link acceptedDifferences}, which read the v3
 * Channels, so they are worked out before `removeLegacyChannelTables()` drops them.
 */
export async function migrateFixtureFromV3(
    fixture: FixtureDefinition,
    loaded: LoadedFixture,
    queryRunner: QueryRunner,
): Promise<AcceptedDifference[]> {
    await rewindChannelsToV3(queryRunner);
    await prepareChannelsMigration(queryRunner);
    await runGeneratedV4Statements(queryRunner);
    await migrateChannelsFromV3(queryRunner, { log: silent, poolForChannel: fixturePools(fixture) });
    const accepted = await acceptedDifferences(
        fixture,
        queryRunner,
        loaded.server.app.get(ConfigService).entityOptions.entityIdStrategy,
    );
    await removeLegacyChannelTables(queryRunner, { log: silent });
    await clearServerCaches(loaded);
    return accepted;
}

/**
 * The differences which the migration makes on purpose, with its default options:
 *
 * - `'global'` widening: the Administrators with order permissions on the v3 default Channel get
 *   global role assignments, so they see in every Store what the SuperAdmin sees.
 * - The default Store no longer lists a product which the migration gives to another Store of its
 *   Seller: in v3 the default Channel had every product.
 * - A pure Seller's token opens the marketplace Store.
 * - The shop no longer sells a variant which only a Seller sold: its Seller's offer does.
 * - A seller Order of an aggregate Order in another Store leaves the Seller's own Store.
 * - The default Channel's token no longer lists the Orders of the other Stores.
 */
export async function acceptedDifferences(
    fixture: FixtureDefinition,
    queryRunner: QueryRunner,
    entityIdStrategy?: EntityIdStrategy<any>,
): Promise<AcceptedDifference[]> {
    const widened = (fixture.admins ?? [])
        .filter(a => a.channels.includes(DEFAULT) && a.permissions.includes(Permission.ReadOrder))
        .map(a => `admin:${a.name}`);
    return [
        acceptGlobalWidening(widened),
        acceptProductsLeavingStorefront(DEFAULT, await productsOfOtherStoresOfDefaultSeller(queryRunner)),
        acceptPureSellerTokens(await pureSellerChannelCodes(queryRunner)),
        acceptSellerOnlyVariants(await sellerOnlyVariantSellers(fixture, queryRunner, entityIdStrategy)),
        acceptSellerOrdersLeavingSellerStore(),
        acceptOrdersLeavingDefaultStore(),
    ];
}

/**
 * Accepts that the default Channel's token no longer lists the Orders of the other Stores. In v3
 * every Order was also in the default Channel. In v4 the token opens the default Store, and a
 * Store's context reads only the Orders of its Store: the Orders of every Store are read in a
 * global context, without a token. Only Orders of other Stores may drop out, and nothing may be
 * added.
 */
export function acceptOrdersLeavingDefaultStore(): AcceptedDifference {
    const ofOtherStore = (baseline: BehaviourSnapshot) => (code: string) => {
        const defaultStore = baseline.storefronts?.[DEFAULT]?.scope?.store;
        const destination = baseline.orderDestinations?.[DEFAULT]?.[code];
        return defaultStore != null && destination != null && destination.store !== defaultStore;
    };
    return {
        name: "the default Channel's token no longer lists the Orders of other Stores",
        matches: ({ probe, path, before, after }, snapshots) => {
            if (
                probe === 'visibleOrders' &&
                path.length === 2 &&
                path[1] === DEFAULT &&
                Array.isArray(before) &&
                Array.isArray(after)
            ) {
                const removed = (before as string[]).filter(code => !(after as string[]).includes(code));
                return (
                    (after as string[]).every(code => (before as string[]).includes(code)) &&
                    removed.length > 0 &&
                    removed.every(ofOtherStore(snapshots.before))
                );
            }
            if (
                probe === 'orderDestinations' &&
                path.length === 2 &&
                path[0] === DEFAULT &&
                after === undefined
            ) {
                return ofOtherStore(snapshots.before)(path[1]);
            }
            return false;
        },
    };
}

/**
 * Accepts that a Store's token no longer lists a seller Order whose aggregate Order belongs to
 * another Store. In v3 the seller Order was assigned to its Seller's Channel. In v4 it belongs to
 * the Store of its aggregate Order, where the customer bought, and a Store's context reads only
 * the Orders of its Store. Only such seller Orders may drop out, and nothing may be added.
 */
export function acceptSellerOrdersLeavingSellerStore(): AcceptedDifference {
    const leavesStore = (baseline: BehaviourSnapshot, token: string) => {
        const tokenStore = baseline.storefronts?.[token]?.scope?.store ?? token;
        return (code: string) => {
            const destination = baseline.orderDestinations?.[token]?.[code];
            return (
                destination?.aggregateOrder != null &&
                destination.aggregateStore != null &&
                destination.aggregateStore !== tokenStore
            );
        };
    };
    return {
        name: 'a seller Order of an aggregate Order in another Store leaves the Seller Store',
        matches: ({ probe, path, before, after }, snapshots) => {
            const token = path[probe === 'visibleOrders' ? 1 : 0];
            if (
                probe === 'visibleOrders' &&
                path.length === 2 &&
                Array.isArray(before) &&
                Array.isArray(after)
            ) {
                const removed = (before as string[]).filter(code => !(after as string[]).includes(code));
                return (
                    (after as string[]).every(code => (before as string[]).includes(code)) &&
                    removed.length > 0 &&
                    removed.every(leavesStore(snapshots.before, token))
                );
            }
            if (probe === 'orderDestinations' && path.length === 2 && after === undefined) {
                return leavesStore(snapshots.before, token)(path[1]);
            }
            return false;
        },
    };
}

/**
 * The variants which only a Seller sold in v3, by SKU, with the id of their Seller: the variants
 * of the products which the fixture assigns to a Channel of another Seller than the default
 * Channel's. A Channel keeps its Seller through the migration.
 */
async function sellerOnlyVariantSellers(
    fixture: FixtureDefinition,
    queryRunner: QueryRunner,
    entityIdStrategy?: EntityIdStrategy<any>,
): Promise<Record<string, string>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const result: Record<string, string> = {};
    for (const { channel, products } of fixture.productAssignments ?? []) {
        const rows: Array<{ sku: string; sellerId: ID }> = await queryRunner.query(
            `SELECT v.${esc('sku')} AS ${esc('sku')}, c.${esc('sellerId')} AS ${esc('sellerId')}
             FROM ${esc('product_variant')} v
             JOIN ${esc('product_translation')} t ON t.${esc('baseId')} = v.${esc('productId')}
             JOIN ${esc('channel')} c ON c.${esc('code')} = '${channel}'
             JOIN ${esc('channel')} d ON d.${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'
             WHERE c.${esc('sellerId')} <> d.${esc('sellerId')}
               AND t.${esc('slug')} IN (${products.map(slug => `'${slug}'`).join(', ')})`,
        );
        for (const row of rows) {
            result[row.sku] = entityIdStrategy
                ? String(entityIdStrategy.encodeId(row.sellerId))
                : String(row.sellerId);
        }
    }
    return result;
}

/**
 * Accepts that the shop no longer sells a variant which only a Seller sold in v3, and that its
 * Seller's offer sells it at the v3 price. In v4 the variant's own price and
 * `purchasable` are the shop's offer, so the variant is UNAVAILABLE (with no shop price, or its
 * unchanged v3 price in a `seller-and-store` Store that kept its base PriceList), and
 * `defaultOffer` is the Seller's offer. Accepted only when the variant after the migration is
 * exactly that, for the Seller of `sellers`, at the prices of the variant before.
 */
export function acceptSellerOnlyVariants(sellers: Record<string, string>): AcceptedDifference {
    return {
        name: 'a variant which only a Seller sold is sold by its Seller offer',
        matches: ({ probe, path }, { before, after }) => {
            const [storefront, key, slug, sku] = path;
            if (probe !== 'storefronts' || key !== 'products' || path.length < 4 || !(sku in sellers)) {
                return false;
            }
            const variantBefore = before.storefronts?.[storefront]?.products[slug]?.[sku];
            const variantAfter = after.storefronts?.[storefront]?.products[slug]?.[sku];
            if (!variantBefore || !variantAfter) {
                return false;
            }
            const shopPriceKept =
                variantAfter.price === variantBefore.price &&
                variantAfter.priceWithTax === variantBefore.priceWithTax;
            const shopPriceCleared = variantAfter.price === null && variantAfter.priceWithTax === null;
            return (
                (shopPriceCleared || shopPriceKept) &&
                stableJson(variantAfter) ===
                    stableJson({
                        currencyCode: variantBefore.currencyCode,
                        price: variantAfter.price,
                        priceWithTax: variantAfter.priceWithTax,
                        purchasable: { isPurchasable: false, reason: 'UNAVAILABLE' },
                        defaultOffer: {
                            sellerId: sellers[sku],
                            price: variantBefore.price,
                            priceWithTax: variantBefore.priceWithTax,
                        },
                    })
            );
        },
    };
}

/**
 * The slugs of the products owned by a Store, other than the default one, of the default Seller.
 * A Store has its Channel's id, and the Channel has the Seller.
 */
async function productsOfOtherStoresOfDefaultSeller(queryRunner: QueryRunner): Promise<string[]> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ slug: string }> = await queryRunner.query(
        `SELECT t.${esc('slug')} AS ${esc('slug')}
         FROM ${esc('product')} p
         JOIN ${esc('product_translation')} t ON t.${esc('baseId')} = p.${esc('id')}
         JOIN ${esc('channel')} s ON s.${esc('id')} = p.${esc('ownerStoreId')}
         JOIN ${esc('channel')} d ON d.${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'
         WHERE s.${esc('id')} <> d.${esc('id')} AND s.${esc('sellerId')} = d.${esc('sellerId')}`,
    );
    return [...new Set(rows.map(r => r.slug))];
}

/**
 * The codes of the Channels which the migration converted to pure Sellers, which the Seller
 * detection records in `v4_seller_channel`. None on a database without the table.
 */
async function pureSellerChannelCodes(queryRunner: QueryRunner): Promise<string[]> {
    if (!(await queryRunner.hasTable('v4_seller_channel'))) {
        return [];
    }
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ code: string }> = await queryRunner.query(
        `SELECT c.${esc('code')} AS ${esc('code')}
         FROM ${esc('v4_seller_channel')} r
         JOIN ${esc('channel')} c ON c.${esc('id')} = r.${esc('channelId')}
         WHERE r.${esc('kind')} = 'seller'`,
    );
    return rows.map(r => r.code);
}

/**
 * Accepts that the token of a pure Seller opens the marketplace Store: its token is now a
 * SalesChannel of that Store, with an ONLY assortment of the Seller's variants. So with that
 * token, a storefront names the marketplace's Store and Market, and an Administrator lists the
 * Orders of the marketplace's Store. Only the marketplace's own token gives a global context, so
 * the Orders of other Stores which it lists are not listed with the Seller's token. Its products
 * are not accepted: they must be the Seller's products as before.
 */
export function acceptPureSellerTokens(tokens: string[], marketplaceToken = DEFAULT): AcceptedDifference {
    const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
    return {
        name: "a pure Seller's token opens the marketplace Store",
        matches: ({ probe, path }, { after }) => {
            if (probe === 'storefronts') {
                const [token, ...field] = path;
                const marketplace = after.storefronts?.[marketplaceToken];
                const view = after.storefronts?.[token];
                const fieldName = field.join('/');
                return (
                    tokens.includes(token) &&
                    ['channel', 'scope/store', 'scope/market'].includes(fieldName) &&
                    same(
                        fieldName === 'channel' ? view?.channel : view?.scope?.[field[1]],
                        fieldName === 'channel' ? marketplace?.channel : marketplace?.scope?.[field[1]],
                    )
                );
            }
            const marketplaceStore = after.storefronts?.[marketplaceToken]?.scope?.store;
            const marketplaceDestinations = after.orderDestinations?.[marketplaceToken] ?? {};
            const inMarketplaceStore = (code: string) =>
                marketplaceStore != null && marketplaceDestinations[code]?.store === marketplaceStore;
            if (probe === 'visibleOrders') {
                const [actor, token] = path;
                const views = after.visibleOrders?.[actor];
                const marketplaceView = views?.[marketplaceToken];
                return (
                    path.length === 2 &&
                    tokens.includes(token) &&
                    same(
                        views?.[token],
                        Array.isArray(marketplaceView)
                            ? marketplaceView.filter(inMarketplaceStore)
                            : marketplaceView,
                    )
                );
            }
            if (probe === 'orderDestinations') {
                const [token, code] = path;
                const destinations = after.orderDestinations?.[token];
                const expected = Object.fromEntries(
                    Object.entries(marketplaceDestinations).filter(([c]) => inMarketplaceStore(c)),
                );
                return (
                    tokens.includes(token) &&
                    (path.length === 1
                        ? same(destinations, expected)
                        : path.length === 2 && same(destinations?.[code], expected[code]))
                );
            }
            return false;
        },
    };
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
 * Formats an accepted difference for the snapshot, redacting random order codes in
 * `orderDestinations` so the snapshot is deterministic across runs.
 */
function snapshotAccepted(
    accepted: Array<{
        acceptedAs: string;
        probe: string;
        path: string[];
        before: unknown;
        after: unknown;
    }>,
): string[] {
    const normalize = (probe: string, value: unknown) => {
        if (
            probe === 'orderDestinations' &&
            value &&
            typeof value === 'object' &&
            'aggregateOrder' in value
        ) {
            const dest = value as { aggregateOrder: string | null };
            return { ...dest, aggregateOrder: dest.aggregateOrder ? '<order>' : null };
        }
        return value;
    };
    const format = (d: (typeof accepted)[number]) => {
        const path =
            d.probe === 'orderDestinations' && d.path.length >= 2
                ? [d.path[0], '<order>', ...d.path.slice(2)]
                : d.path;
        return (
            `${d.acceptedAs}: ${d.probe} ${path.join(' / ')}: ` +
            `${snapshotValue(normalize(d.probe, d.before))} -> ${snapshotValue(normalize(d.probe, d.after))}`
        );
    };
    // Preserve probe order while sorting orderDestinations entries deterministically
    const result: string[] = [];
    let i = 0;
    while (i < accepted.length) {
        if (accepted[i].probe !== 'orderDestinations') {
            result.push(format(accepted[i]));
            i++;
            continue;
        }
        const group: string[] = [];
        while (i < accepted.length && accepted[i].probe === 'orderDestinations') {
            group.push(format(accepted[i]));
            i++;
        }
        result.push(...group.sort((a, b) => a.localeCompare(b)));
    }
    return result;
}

/** Set to capture the baselines again, from the fixtures in the v3 shape before the migration. */
const UPDATE_BASELINES = !!process.env.REHEARSAL_UPDATE_BASELINE;
const BASELINE_DIR = joinPath(__dirname, '__baselines__');

/**
 * The "before" probes of the fixture, committed in `__baselines__/<fixture>.json`. They were not
 * captured from a v3 server: v4 code captured them, under the Channel shim, from the fixture in
 * the v3 shape before the migration, at the commit which added the baselines ("compare the
 * migration rehearsal with a committed v3 baseline"). They stand for v3 behaviour as far as that
 * code reproduced it. Order codes are fixed by the fixture loader, so they are the same on every
 * run and database.
 *
 * With `REHEARSAL_UPDATE_BASELINE=1` it captures the probes and writes the files again. That needs
 * the Channel shim, which reads the data in the v3 shape, so it stops working once the shim is
 * removed. Only do it when a fixture changes, and check every line of the diff by hand.
 */
async function v3Baseline(
    fixture: FixtureDefinition,
    loaded: LoadedFixture,
    plan: RehearsalPlan,
): Promise<BehaviourSnapshot> {
    const file = joinPath(BASELINE_DIR, `${fixture.name}.json`);
    if (UPDATE_BASELINES) {
        const captured = await captureBehaviour(loaded, plan);
        fs.mkdirSync(BASELINE_DIR, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(JSON.parse(stableJson(captured)), null, 4) + '\n');
    }
    if (!fs.existsSync(file)) {
        throw new Error(
            `The fixture ${fixture.name} has no rehearsal baseline: run the rehearsal with ` +
                'REHEARSAL_UPDATE_BASELINE=1 to capture it',
        );
    }
    return JSON.parse(fs.readFileSync(file, 'utf8')) as BehaviourSnapshot;
}

/**
 * The full migration rehearsal. For each fixture it loads the data in the v3 shape, migrates it
 * with `migrateChannelsFromV3()`, captures the four behaviour probes of `@vendure/testing` (which
 * orders each Administrator and API key sees, what a buyer pays, where an export sends each order
 * and which storefront each token opens) and compares them with the v3 baseline of the fixture.
 * Any difference fails, but for those of {@link acceptedDifferences}.
 *
 * The "before" side is the committed baseline of the fixture (see {@link v3Baseline}), not a
 * capture by the code under test, so that a change which alters both sides alike still fails.
 *
 * @param config the result of `testConfig()` of the calling spec file
 */
export function rehearsalSuite(fixtures: FixtureDefinition[], config: Required<VendureConfig>) {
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
            before = await v3Baseline(fixture, loaded, plan);
            accepted = await migrateFixtureFromV3(fixture, loaded, queryRunner);
            after = await captureBehaviour(loaded, plan);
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
                accepted,
            });
            expect(comparison.differences).toEqual([]);
            expect(snapshotAccepted(comparison.accepted)).toMatchSnapshot();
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
                    // The other probes are those of the migration above, so that the accepted
                    // differences, which read the scope and the Orders' Stores, have them
                    const { differences } = compareBehaviour(
                        before,
                        { ...after, visibleOrders: broken.visibleOrders },
                        { accepted },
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
