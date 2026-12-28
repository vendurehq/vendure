import { INestApplication } from '@nestjs/common';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    StoreService,
    CustomerPool,
    Facet,
    mergeStores,
    PaymentMethod,
    previewStoreMerge,
    PriceList,
    Promotion,
    PromotionService,
    RequestContextService,
    StoreMergeOptions,
    StoreMergePreview,
    TransactionalConnection,
} from '@vendure/core';
import { escapeQueryWithParameters } from '@vendure/core/dist/migration-utils/migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    migrateChannelsFromV3,
    prepareChannelsMigration,
    removeLegacyChannelTables,
} from '@vendure/core/upgrade';
import gql from 'graphql-tag';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
    regions,
    touchpoints,
} from './fixtures/v3-channels';
import { clearV3AssignmentTables } from './fixtures/v3-channels/v3-channel-tables';
import { FIRST_PAGE, RehearsalScopePlugin } from './migration-rehearsal/rehearsal-suite';
import { rewindChannelsToV3, runGeneratedV4Statements } from './utils/channels-v3';

/** The Store migrated from the default Channel keeps its code */
const MIGRATED_DEFAULT_STORE_CODE = V3_DEFAULT_CHANNEL_CODE;

const silent = { info: () => undefined, warn: () => undefined };

interface MergeCase {
    fixture: FixtureDefinition;
    merge: StoreMergeOptions;
    /** What each old token's storefront opens after the merge, where it differs from before */
    scopeAfter: Record<string, { market?: string; salesChannel?: string }>;
    /** A merge of the same Stores which is refused, with its blockers */
    refused?: { mode: StoreMergeOptions['mode']; blockers: string[] };
    /** Data the merge refuses, each set up in a transaction which is rolled back */
    conflicts?: Conflict[];
    /** Changes of the data, rolled back, and what the merge does with them */
    checks?: Array<{
        name: string;
        /** Runs outside the transaction, as MySQL commits DDL. Returns the cleanup. */
        prepare?: (db: Db) => Promise<() => Promise<void>>;
        run: (db: Db, merge: StoreMergeOptions) => Promise<void>;
    }>;
}

interface Conflict {
    blocker: string;
    /** Part of the blocker's message */
    message?: string;
    /** Runs outside the transaction, as MySQL commits DDL. Returns the cleanup. */
    prepare?: (db: Db) => Promise<() => Promise<void>>;
    change: (db: Db) => Promise<void>;
}

/** The table of a plugin which names a payment method by id, for `Db.paymentDuplicate()` */
async function createPaymentReferenceTable(db: Db): Promise<() => Promise<void>> {
    await db.query(
        `CREATE TABLE merge_e2e_payment (id integer NOT NULL PRIMARY KEY, payment_method_id integer NOT NULL,
         FOREIGN KEY (payment_method_id) REFERENCES payment_method (id))`,
    );
    return async () => void (await db.query('DROP TABLE merge_e2e_payment'));
}

const cases: MergeCase[] = [
    {
        // The pattern which the migration report calls "regions": one Store per country
        fixture: regions,
        merge: { target: 'de', sources: ['at', 'ch'], mode: 'markets' },
        scopeAfter: {},
        // Their Markets differ in tax zone, ch has no counterpart in CHF, and at has prices of its own
        refused: {
            mode: 'salesChannels',
            blockers: ['market-settings-differ', 'no-market-for-currency', 'base-prices-differ'],
        },
        checks: [
            {
                // de and ch have the same card payment, at has none: the kept one serves both
                name: "keeps a payment method in the Markets of each Store which had it, and re-points its duplicate's references",
                run: async (db, merge) => {
                    const prepared = await db.paymentDuplicate();
                    const result = await mergeStores(db.queryRunner, merge);
                    expect(result.paymentMethods).toContainEqual({
                        code: 'de-payment',
                        from: 'ch',
                        action: 'removed-duplicate',
                        referencesMoved: 1,
                    });
                    const kept = result.paymentMethods.find(
                        m => m.code === 'de-payment' && m.action === 'limited-to-markets',
                    );
                    expect([...(kept?.markets ?? [])].sort((a, b) => a.localeCompare(b))).toEqual([
                        'ch',
                        'ch-eur',
                        'de',
                    ]);
                    // A plugin's row which named the duplicate now names the kept method
                    const [reference] = await db.query<{ method: ID }>(
                        'SELECT payment_method_id AS method FROM merge_e2e_payment WHERE id = 1',
                    );
                    expect(String(reference.method)).toBe(String(prepared.keptId));
                    // Every Payment names a payment method which exists
                    const orphans = await db.query(
                        `SELECT p.id FROM payment p LEFT JOIN payment_method m ON m.code = p.method
                         WHERE m.id IS NULL`,
                    );
                    expect(orphans).toEqual([]);
                },
                prepare: createPaymentReferenceTable,
            },
            {
                // ch's method already names ch's Markets and its SalesChannel: the merge moves it as it is
                name: "moves a source's payment method with its SalesChannel limit",
                run: async (db, merge) => {
                    const ch = await db.storeId('ch');
                    const [method] = await db.query<{ id: ID }>(
                        'SELECT id FROM payment_method WHERE code = :code AND "ownerStoreId" = :ch',
                        { code: 'ch-payment', ch },
                    );
                    const ofCh = (table: string) =>
                        db.query<{ id: ID; code: string }>(
                            `SELECT id, code FROM ${table} WHERE "storeId" = :ch`,
                            {
                                ch,
                            },
                        );
                    for (const market of await ofCh('market')) {
                        await db.query(
                            'INSERT INTO payment_method_markets_market ("paymentMethodId", "marketId") VALUES (:method, :market)',
                            { method: method.id, market: market.id },
                        );
                    }
                    const [channel] = await ofCh('sales_channel');
                    await db.query(
                        'INSERT INTO payment_method_sales_channels_sales_channel ("paymentMethodId", "salesChannelId") VALUES (:method, :channel)',
                        { method: method.id, channel: channel.id },
                    );

                    const result = await mergeStores(db.queryRunner, merge);

                    expect(result.paymentMethods).toContainEqual({
                        code: 'ch-payment',
                        from: 'ch',
                        action: 'moved',
                        salesChannels: [channel.code],
                    });
                },
            },
            {
                // The kept method already names the Markets of de and ch, and only de's SalesChannel:
                // the merge widens its SalesChannel limit alone, and reports that
                name: 'reports a SalesChannel limit which the merge widens in markets mode',
                run: async (db, merge) => {
                    const { keptId } = await db.paymentDuplicate();
                    const ofStores = (table: string, stores: ID[]) =>
                        db.query<{ id: ID; code: string }>(
                            `SELECT id, code FROM ${table} WHERE "storeId" IN (:...stores)`,
                            { stores },
                        );
                    const [de, ch] = [await db.storeId('de'), await db.storeId('ch')];
                    for (const market of await ofStores('market', [de, ch])) {
                        await db.query(
                            'INSERT INTO payment_method_markets_market ("paymentMethodId", "marketId") VALUES (:method, :market)',
                            { method: keptId, market: market.id },
                        );
                    }
                    const [deChannel] = await ofStores('sales_channel', [de]);
                    await db.query(
                        'INSERT INTO payment_method_sales_channels_sales_channel ("paymentMethodId", "salesChannelId") VALUES (:method, :channel)',
                        { method: keptId, channel: deChannel.id },
                    );
                    const channels = await ofStores('sales_channel', [de, ch]);

                    const result = await mergeStores(db.queryRunner, merge);

                    const kept = result.paymentMethods.find(m => m.code === 'de-payment' && m.from === 'de');
                    expect(kept?.action).toBe('limited-to-sales-channels');
                    expect([...(kept?.salesChannels ?? [])].sort((a, b) => a.localeCompare(b))).toEqual(
                        channels.map(c => c.code).sort((a, b) => a.localeCompare(b)),
                    );
                    const limit = await db.query<{ id: ID }>(
                        'SELECT "salesChannelId" AS id FROM payment_method_sales_channels_sales_channel WHERE "paymentMethodId" = :method',
                        { method: keptId },
                    );
                    expect(limit.map(c => String(c.id)).sort((a, b) => a.localeCompare(b))).toEqual(
                        channels.map(c => String(c.id)).sort((a, b) => a.localeCompare(b)),
                    );
                },
                prepare: createPaymentReferenceTable,
            },
            {
                // A single-use coupon must not become usable again
                name: 'counts the Orders which used a removed duplicate Promotion as usages of the kept one',
                run: async (db, merge) => {
                    const [chPromotion] = await db.ownPromotions('ch', 'de');
                    const [kept] = await db.ownPromotions('de', 'ch');
                    const [order] = await db.query<{ id: ID }>(
                        'SELECT id FROM "order" WHERE "storeId" = :ch',
                        {
                            ch: await db.storeId('ch'),
                        },
                    );
                    await db.query('DELETE FROM order_promotions_promotion WHERE "orderId" = :order', {
                        order: order.id,
                    });
                    await db.query(
                        'INSERT INTO order_promotions_promotion ("orderId", "promotionId") VALUES (:order, :promotion)',
                        { order: order.id, promotion: chPromotion.id },
                    );
                    const result = await mergeStores(db.queryRunner, merge);
                    expect(result.promotions).toEqual([
                        expect.objectContaining({ couponCode: 'WELCOME', removed: 2, usagesMoved: 1 }),
                    ]);
                    const links = await db.query<{ promotionId: ID }>(
                        'SELECT "promotionId" AS "promotionId" FROM order_promotions_promotion WHERE "orderId" = :order',
                        { order: order.id },
                    );
                    expect(links.map(l => String(l.promotionId))).toEqual([String(kept.id)]);
                },
            },
            {
                // The de Order has used the kept Promotion and ch's duplicate, the ch Order only the duplicate
                name: 'keeps one usage of the kept Promotion for an Order which used it and a duplicate',
                run: async (db, merge) => {
                    const [duplicate] = await db.ownPromotions('ch', 'de');
                    const [kept] = await db.ownPromotions('de', 'ch');
                    const orderOf = async (store: string) =>
                        (
                            await db.query<{ id: ID; customerId: ID }>(
                                'SELECT id, "customerId" AS "customerId" FROM "order" WHERE "storeId" = :store',
                                { store: await db.storeId(store) },
                            )
                        )[0];
                    const [both, onlyDuplicate] = [await orderOf('de'), await orderOf('ch')];
                    for (const [order, promotions] of [
                        [both, [kept.id, duplicate.id]],
                        [onlyDuplicate, [duplicate.id]],
                    ] as const) {
                        await db.query('DELETE FROM order_promotions_promotion WHERE "orderId" = :order', {
                            order: order.id,
                        });
                        for (const promotion of promotions) {
                            await db.query(
                                'INSERT INTO order_promotions_promotion ("orderId", "promotionId") VALUES (:order, :promotion)',
                                { order: order.id, promotion },
                            );
                        }
                    }
                    expect(await db.promotionUsages(kept.id)).toBe(1);

                    const result = await mergeStores(db.queryRunner, merge);

                    // Only the Order without the kept Promotion gains a usage of it
                    expect(result.promotions).toEqual([
                        expect.objectContaining({ couponCode: 'WELCOME', removed: 2, usagesMoved: 1 }),
                    ]);
                    for (const order of [both, onlyDuplicate]) {
                        const links = await db.query<{ promotionId: ID }>(
                            'SELECT "promotionId" AS "promotionId" FROM order_promotions_promotion WHERE "orderId" = :order',
                            { order: order.id },
                        );
                        expect(links.map(l => String(l.promotionId))).toEqual([String(kept.id)]);
                    }
                    expect(await db.promotionUsages(kept.id)).toBe(2);
                    expect(await db.promotionUsages(duplicate.id)).toBe(0);
                    expect(await db.promotionUsages(kept.id, both.customerId)).toBe(1);
                    expect(await db.promotionUsages(kept.id, onlyDuplicate.customerId)).toBe(1);
                },
            },
            {
                name: 'disables a demoted 0-Market base PriceList in markets mode and seeds takenCodes from all merged Stores',
                run: async (db, merge) => {
                    const atId = await db.storeId('at');
                    // Add a non-base PriceList in "at" with the code that demoting "at"'s EUR base list
                    // would otherwise collide with ("at-base-eur").
                    await db.manager.insert(PriceList, {
                        code: 'at-base-eur',
                        name: 'Existing AT EUR list',
                        currencyCode: CurrencyCode.EUR,
                        pricesIncludeTax: true,
                        isBase: false,
                        enabled: true,
                        priority: 2,
                        ownerStoreId: atId,
                        ownerSellerId: null,
                    });
                    // Add a 0-Market USD base PriceList in both "de" (target) and "at" (source) so
                    // "at"'s USD base list is demoted with 0 Markets.
                    const deId = await db.storeId('de');
                    await db.manager.insert(PriceList, {
                        code: 'base-usd',
                        name: 'DE USD base',
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: true,
                        isBase: true,
                        baseCurrencyCode: CurrencyCode.USD,
                        enabled: true,
                        priority: 0,
                        ownerStoreId: deId,
                        ownerSellerId: null,
                    });
                    await db.manager.insert(PriceList, {
                        code: 'base-usd',
                        name: 'AT USD base (0 Markets)',
                        currencyCode: CurrencyCode.USD,
                        pricesIncludeTax: true,
                        isBase: true,
                        baseCurrencyCode: CurrencyCode.USD,
                        enabled: true,
                        priority: 0,
                        ownerStoreId: atId,
                        ownerSellerId: null,
                    });

                    const result = await mergeStores(db.queryRunner, merge);

                    // Demoted EUR base list avoided colliding with existing "at-base-eur"
                    expect(result.priceLists).toContainEqual(
                        expect.objectContaining({
                            code: 'base-eur',
                            from: 'at',
                            action: 'market-limited',
                            movedAs: 'at-base-eur-2',
                        }),
                    );
                    // Demoted 0-Market USD base list was disabled instead of applying to all Markets at priority 1
                    expect(result.priceLists).toContainEqual(
                        expect.objectContaining({
                            code: 'base-usd',
                            from: 'at',
                            action: 'disabled',
                            movedAs: 'at-base-usd',
                        }),
                    );
                    const [disabledList] = await db.query<{ isBase: unknown; enabled: unknown }>(
                        'SELECT "isBase" AS "isBase", enabled FROM price_list WHERE code = :code',
                        { code: 'at-base-usd' },
                    );
                    expect(Boolean(Number(disabledList.isBase))).toBe(false);
                    expect(Boolean(Number(disabledList.enabled))).toBe(false);
                },
            },
        ],
    },
    {
        // "touchpoints": a web and an app Store with the same products and prices
        fixture: touchpoints,
        merge: { target: 'web', sources: ['app'], mode: 'salesChannels' },
        scopeAfter: { app: { market: 'web' } },
        conflicts: [
            {
                // Entry type strings ("FIXED" vs "PERCENTAGE") must not collapse to Number(type) -> NaN
                blocker: 'base-prices-differ',
                change: async db => {
                    const [appBase] = await db.query<{ id: ID }>(
                        'SELECT id FROM price_list WHERE "ownerStoreId" = :app AND "isBase" = TRUE',
                        { app: await db.storeId('app') },
                    );
                    const [entry] = await db.query<{ id: ID }>(
                        'SELECT id FROM price_list_entry WHERE "priceListId" = :listId LIMIT 1',
                        { listId: appBase.id },
                    );
                    await db.query('UPDATE price_list_entry SET type = :type WHERE id = :id', {
                        type: 'PERCENTAGE',
                        id: entry.id,
                    });
                },
            },
            {
                // Promotions which differ, with the same coupon code
                blocker: 'coupon-code-conflict',
                change: async db => {
                    const [promotion] = await db.ownPromotions('app', 'web');
                    await db.manager.update(Promotion, promotion.id, { usageLimit: 1 });
                },
            },
            {
                blocker: 'facet-code-conflict',
                change: async db => {
                    const facet = await db.manager.findOneByOrFail(Facet, { code: 'category' });
                    await db.query('UPDATE facet SET "ownerStoreId" = :id WHERE id = :facet', {
                        id: await db.storeId('web'),
                        facet: facet.id,
                    });
                    await db.manager.insert(Facet, {
                        code: 'category',
                        isPrivate: false,
                        ownerStoreId: await db.storeId('app'),
                    });
                },
            },
            {
                // A payment records its method by code
                blocker: 'payment-method-code-conflict',
                change: async db => {
                    await db.manager.update(
                        PaymentMethod,
                        { code: 'app-payment' },
                        { code: 'web-payment', enabled: false },
                    );
                },
            },
            {
                // The app's lamp has the slug of the web's poster
                blocker: 'slug-conflict',
                change: async db => {
                    const [poster, lamp] = [await db.productId('poster'), await db.productId('lamp')];
                    const app = await db.storeId('app');
                    await db.query('UPDATE product SET "ownerStoreId" = :app WHERE id = :lamp', {
                        app,
                        lamp,
                    });
                    await db.query('UPDATE product_translation SET slug = :slug WHERE "baseId" = :lamp', {
                        slug: 'poster',
                        lamp,
                    });
                    await db.query(
                        'DELETE FROM product_store WHERE "productId" = :poster AND "storeId" = :app',
                        {
                            poster,
                            app,
                        },
                    );
                },
            },
            {
                // The web's poster and the app's lamp have the same SKU, with a colon in it
                blocker: 'sku-conflict',
                message: 'would share the SKU "POSTER:A1"',
                change: async db => {
                    const [poster, lamp] = [await db.productId('poster'), await db.productId('lamp')];
                    await db.query('UPDATE product_variant SET sku = :sku WHERE "productId" = :poster', {
                        sku: 'POSTER:A1',
                        poster,
                    });
                    await db.query('UPDATE product SET "ownerStoreId" = :web WHERE id = :poster', {
                        web: await db.storeId('web'),
                        poster,
                    });
                    await db.query('UPDATE product SET "ownerStoreId" = :app WHERE id = :lamp', {
                        app: await db.storeId('app'),
                        lamp,
                    });
                    await db.query('UPDATE product_variant SET sku = :sku WHERE "productId" = :lamp', {
                        sku: 'POSTER:A1',
                        lamp,
                    });
                },
            },
            {
                // A plugin table, unique per Store, whose rows of both Stores have the same code
                blocker: 'unique-conflict',
                prepare: async db => {
                    await db.query(
                        `CREATE TABLE merge_e2e_code (id integer NOT NULL PRIMARY KEY, store_id integer NOT NULL,
                         code varchar(20) NOT NULL, UNIQUE (store_id, code), FOREIGN KEY (store_id) REFERENCES store (id))`,
                    );
                    return async () => void (await db.query('DROP TABLE merge_e2e_code'));
                },
                change: async db => {
                    await db.query(
                        `INSERT INTO merge_e2e_code (id, store_id, code) VALUES (1, :web, 'x'), (2, :app, 'x')`,
                        { web: await db.storeId('web'), app: await db.storeId('app') },
                    );
                },
            },
            {
                blocker: 'seller-store',
                prepare: async db => {
                    if (await db.queryRunner.hasTable('v4_seller_channel')) {
                        return () => Promise.resolve();
                    }
                    await db.query(
                        'CREATE TABLE v4_seller_channel ("channelId" integer NOT NULL PRIMARY KEY, "sellerId" integer NOT NULL, kind varchar(32) NOT NULL)',
                    );
                    return async () => void (await db.query('DROP TABLE v4_seller_channel'));
                },
                change: async db => {
                    await db.query(
                        `INSERT INTO v4_seller_channel ("channelId", "sellerId", kind) VALUES (:app, 1, 'seller-and-store')`,
                        { app: await db.storeId('app') },
                    );
                },
            },
            {
                blocker: 'pool-differs',
                change: async db => {
                    const { identifiers } = await db.manager.insert(CustomerPool, { code: 'merge-e2e' });
                    await db.query('UPDATE store SET "poolId" = :pool WHERE code = :code', {
                        pool: identifiers[0].id,
                        code: 'app',
                    });
                },
            },
        ],
        checks: [
            {
                // A price list or a shipping method of one Store now applies in the SalesChannels of
                // both, and a payment method is limited to the SalesChannels of its Store
                name: 'reports the price lists and methods which the merge widens or limits',
                run: async (db, merge) => {
                    await db.manager.insert(PriceList, {
                        name: 'App sale',
                        code: 'app-sale',
                        currencyCode: CurrencyCode.USD,
                        ownerStoreId: await db.storeId('app'),
                        isBase: false,
                        enabled: true,
                        priority: 1,
                    });
                    const preview = await previewStoreMerge(db.queryRunner, merge);
                    expect(preview.blocking).toEqual([]);
                    expect(preview.priceLists).toContainEqual({
                        code: 'app-sale',
                        from: 'app',
                        currencyCode: 'USD',
                        action: 'widened',
                    });
                    expect(preview.paymentMethods).toContainEqual({
                        code: 'app-payment',
                        from: 'app',
                        action: 'limited-to-sales-channels',
                        salesChannels: ['app'],
                    });
                    expect(preview.shippingMethods).toContainEqual({
                        code: 'app-shipping',
                        from: 'app',
                        action: 'widened',
                    });
                    expect(preview.notes.join('\n')).toMatch(
                        /price list cannot be limited to a SalesChannel/,
                    );
                },
            },
        ],
    },
];

/**
 * Migrates a v3 fixture as the channel data migration does, then merges the Stores which its
 * migration report suggests merging. Each old token must then open the target Store, with the
 * same products and prices as before.
 */
describe('mergeStores', () => {
    describe.each(cases)('$fixture.name', ({ fixture, merge, scopeAfter, refused, conflicts, checks }) => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let before: StorefrontView;
        let preview: StoreMergePreview;
        let merged = false;

        beforeAll(async () => {
            loaded = await loadFixture(
                { ...fixture, name: `${fixture.name}_merge`, config: { plugins: [RehearsalScopePlugin] } },
                testConfig(),
            );
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            await rewindChannelsToV3(queryRunner);
            await prepareChannelsMigration(queryRunner);
            await runGeneratedV4Statements(queryRunner);
            await migrateChannelsFromV3(queryRunner, { log: silent, poolForChannel: fixturePools(fixture) });
            await removeLegacyChannelTables(queryRunner, { log: silent });
            // As on a database upgraded from v3, where no entity maps the v3 assignment tables
            await clearV3AssignmentTables(queryRunner);
            loaded.server.app.get(StoreService).clearStoreCaches();
            before = await readStorefronts(loaded);
        }, TEST_SETUP_TIMEOUT_MS * 2);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('refuses a merge it cannot do, and says why', async () => {
            const blockers = async (options: StoreMergeOptions) =>
                (await previewStoreMerge(queryRunner, options)).blocking.map(b => b.code);

            expect(await blockers({ ...merge, sources: [merge.target] })).toEqual(['target-is-source']);
            expect(await blockers({ ...merge, sources: ['nope'] })).toEqual(['unknown-store']);
            expect(await blockers({ ...merge, sources: [MIGRATED_DEFAULT_STORE_CODE] })).toContain(
                'default-store',
            );
            expect(await blockers({ ...merge, sources: [] })).toEqual(['no-sources']);
            // The migration report suggests priceLists for customer segments, which has no merge yet
            const priceLists = { ...merge, mode: 'priceLists' } as unknown as StoreMergeOptions;
            expect(await blockers(priceLists)).toEqual(['unsupported-mode']);
            // Only priceLists gets the price list advice
            const typo = { ...merge, mode: 'markts' } as unknown as StoreMergeOptions;
            const [typoBlocker] = (await previewStoreMerge(queryRunner, typo)).blocking;
            expect(typoBlocker.message).toBe(
                "Stores can't be merged into markts, only into markets or salesChannels.",
            );
            if (refused) {
                expect(
                    [...new Set(await blockers({ ...merge, mode: refused.mode }))].sort((a, b) =>
                        a.localeCompare(b),
                    ),
                ).toEqual([...refused.blockers].sort((a, b) => a.localeCompare(b)));
            }
        });

        // One test per conflict: a preview reads the schema, which takes seconds on MySQL
        for (const conflict of conflicts ?? []) {
            it(
                `refuses Stores whose data collide: ${conflict.blocker}`,
                async () => {
                    const db = database(queryRunner, loaded.server.app);
                    const cleanup = await conflict.prepare?.(db);
                    try {
                        const blockers = await db.rolledBack(async () => {
                            await conflict.change(db);
                            return (await previewStoreMerge(queryRunner, merge)).blocking;
                        });
                        const blocker = blockers.find(b => b.code === conflict.blocker);
                        expect(blocker?.code).toBe(conflict.blocker);
                        if (conflict.message) {
                            expect(blocker?.message).toContain(conflict.message);
                        }
                    } finally {
                        await cleanup?.();
                    }
                },
                TEST_SETUP_TIMEOUT_MS,
            );
        }

        for (const check of checks ?? []) {
            it(
                check.name,
                async () => {
                    const db = database(queryRunner, loaded.server.app);
                    const cleanup = await check.prepare?.(db);
                    try {
                        await db.rolledBack(() => check.run(db, merge));
                    } finally {
                        await cleanup?.();
                    }
                },
                TEST_SETUP_TIMEOUT_MS,
            );
        }

        it(
            'previews the merge without changing anything',
            async () => {
                const count = async (table: string) =>
                    Number((await queryRunner.query(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
                const storesBefore = await count('store');

                preview = await previewStoreMerge(queryRunner, merge);

                expect(preview.blocking).toEqual([]);
                expect(preview.applied).toBe(false);
                expect(preview.removedStores).toEqual(merge.sources);
                expect(await count('store')).toBe(storesBefore);
                expect(preview).toMatchSnapshot();

                // A merge which differs from the preview a person agreed to writes nothing
                await expect(
                    mergeStores(queryRunner, { ...merge, expectedPreview: { ...preview, orders: {} } }),
                ).rejects.toThrow('differs from the expected preview');
                expect(await count('store')).toBe(storesBefore);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'merges as previewed',
            async () => {
                const result = await mergeStores(queryRunner, { ...merge, expectedPreview: preview });
                merged = true;

                expect(result.applied).toBe(true);
                // The preview is the merge, rolled back: its counts are those the merge writes
                expect({ ...result, applied: false }).toEqual(preview);
                const stores = await queryRunner.query('SELECT code FROM store ORDER BY id');
                expect(stores.map((s: { code: string }) => s.code)).toEqual([
                    MIGRATED_DEFAULT_STORE_CODE,
                    merge.target,
                ]);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it('keeps the Orders, which move to the target Store with their SalesChannel', async ({ skip }) => {
            skip(!merged, 'the merge did not run');
            const rows: Array<{ code: string; store: string; salesChannel: string }> =
                await queryRunner.query(
                    `SELECT s.code AS store, c.code AS "salesChannel" FROM "order" o
                 INNER JOIN store s ON s.id = o."storeId" INNER JOIN sales_channel c ON c.id = o."salesChannelId"
                 WHERE s.code <> '${MIGRATED_DEFAULT_STORE_CODE}' ORDER BY o.id`.replace(
                        /"/g,
                        driverQuote(queryRunner),
                    ),
                );
            const expected = (fixture.orders ?? [])
                .filter(o => [merge.target, ...merge.sources].includes(o.channel))
                .map(o => ({ store: merge.target, salesChannel: o.channel }));
            expect(rows.map(r => ({ store: r.store, salesChannel: r.salesChannel }))).toEqual(expected);
        });

        it('opens the target Store with every old token, with the same products and prices', async ({
            skip,
        }) => {
            skip(!merged, 'the merge did not run');
            loaded.server.app.get(StoreService).clearStoreCaches();
            // The source Channels are gone: their tokens are those of the moved SalesChannels
            const after = await readStorefronts(loaded);
            for (const [code, storefront] of Object.entries(after)) {
                const merging = [merge.target, ...merge.sources].includes(code);
                const expected = merging
                    ? {
                          ...before[code],
                          rehearsalScope: {
                              ...before[code].rehearsalScope,
                              store: merge.target,
                              ...scopeAfter[code],
                          },
                      }
                    : before[code];
                expect(storefront, code).toEqual(expected);
            }
        });
    });
});

type Db = ReturnType<typeof database>;

/** Raw SQL for the tests, written with double quotes, and helpers which find the fixture's rows. */
function database(queryRunner: QueryRunner, app: INestApplication) {
    const quote = driverQuote(queryRunner);
    const query = async <T = Record<string, unknown>>(
        sql: string,
        parameters: Record<string, unknown> = {},
    ): Promise<T[]> => {
        const [statement, values] = escapeQueryWithParameters(
            queryRunner.connection.driver,
            sql.replace(/"/g, quote),
            parameters,
        );
        return queryRunner.query(statement, values);
    };
    const storeId = async (code: string): Promise<ID> =>
        (await query<{ id: ID }>('SELECT id FROM store WHERE code = :code', { code }))[0].id;
    const productId = async (slug: string): Promise<ID> =>
        (
            await query<{ id: ID }>('SELECT "baseId" AS id FROM product_translation WHERE slug = :slug', {
                slug,
            })
        )[0].id;
    /** The Promotions of one Store which another does not have */
    const ownPromotions = async (store: string, other: string) => {
        const of = async (code: string) =>
            queryRunner.manager
                .createQueryBuilder(Promotion, 'p')
                .where('p.ownerStoreId = :id', { id: await storeId(code) })
                .getMany();
        const others = new Set((await of(other)).map(p => String(p.id)));
        return (await of(store)).filter(p => !others.has(String(p.id)));
    };
    const rolledBack = async <T>(work: () => Promise<T>): Promise<T> => {
        await queryRunner.startTransaction();
        try {
            return await work();
        } finally {
            await queryRunner.rollbackTransaction();
        }
    };
    /**
     * ch's payment method becomes a duplicate of de's, with ch's Payments, and a plugin's row in
     * merge_e2e_payment names it.
     */
    const paymentDuplicate = async () => {
        // The copies of the methods which the migration gave each Store
        const ofStore = async (code: string, store: string) => {
            const [row] = await query<{ id: ID }>(
                'SELECT id FROM payment_method WHERE code = :code AND "ownerStoreId" = :store',
                { code, store: await storeId(store) },
            );
            return queryRunner.manager.findOneByOrFail(PaymentMethod, { id: row.id });
        };
        const kept = await ofStore('de-payment', 'de');
        const duplicate = await ofStore('ch-payment', 'ch');
        await query('UPDATE payment_method SET code = :code WHERE id = :id', {
            code: 'de-payment',
            id: duplicate.id,
        });
        for (const translation of kept.translations) {
            await query(
                'UPDATE payment_method_translation SET name = :name WHERE "baseId" = :id AND "languageCode" = :languageCode',
                { name: translation.name, id: duplicate.id, languageCode: translation.languageCode },
            );
        }
        await query('UPDATE payment SET method = :code WHERE method = :old', {
            code: 'de-payment',
            old: 'ch-payment',
        });
        await query('INSERT INTO merge_e2e_payment (id, payment_method_id) VALUES (1, :id)', {
            id: duplicate.id,
        });
        return { keptId: kept.id, duplicateId: duplicate.id };
    };
    /**
     * The usages which PromotionService counts against the usage limits of a Promotion, or of one
     * Customer, read in the transaction of the test.
     */
    const promotionUsages = async (promotionId: ID, customerId?: ID): Promise<number> => {
        const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });
        // The services read the transaction of a RequestContext under a key of their module
        // instance, which an import of the test does not share: take it from a transaction's ctx
        const key = await app
            .get(TransactionalConnection)
            .withTransaction(ctx, inner =>
                Promise.resolve(
                    Object.getOwnPropertySymbols(inner).find(k => k.description === 'TRANSACTION_MANAGER'),
                ),
            );
        if (!key) {
            throw new Error('No transaction manager key on a transactional RequestContext');
        }
        (ctx as any)[key] = queryRunner.manager;
        // The counts are private: the test reads them as the usage limits do
        const service: {
            countPromotionUsages(c: unknown, id: ID): Promise<number>;
            countPromotionUsagesForCustomer(c: unknown, id: ID, customer: ID): Promise<number>;
        } = app.get(PromotionService);
        return customerId == null
            ? service.countPromotionUsages(ctx, promotionId)
            : service.countPromotionUsagesForCustomer(ctx, promotionId, customerId);
    };
    return {
        queryRunner,
        promotionUsages,
        manager: queryRunner.manager,
        query,
        storeId,
        productId,
        ownPromotions,
        rolledBack,
        paymentDuplicate,
    };
}

function driverQuote(queryRunner: QueryRunner): string {
    const type = queryRunner.connection.options.type;
    return type === 'mysql' || type === 'mariadb' ? '`' : '"';
}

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

type StorefrontView = Record<string, Storefront>;

async function readStorefronts(loaded: LoadedFixture): Promise<StorefrontView> {
    const { shopClient } = loaded;
    await shopClient.asAnonymousUser();
    const view: StorefrontView = {};
    for (const code of Object.keys(loaded.channels).sort((a, b) => a.localeCompare(b))) {
        shopClient.setSalesChannelToken(loaded.channels[code].token);
        view[code] = await shopClient.query<Storefront>(storefrontDocument, { take: FIRST_PAGE });
    }
    return view;
}
