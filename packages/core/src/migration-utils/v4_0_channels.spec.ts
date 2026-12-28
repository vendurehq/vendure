import { DataSource, DefaultNamingStrategy, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MigrationSql } from './migration-sql';
import {
    countChannelsMigration,
    isV3ChannelSchema,
    migrateChannelsFromV3,
    PluginEntityMapping,
} from './v4_0_channels';

class BuyerAccount {}

/** A QueryRunner which knows the given entities and tables, and fails on any query. */
function fakeQueryRunner(tables: string[] = []): QueryRunner {
    return {
        connection: {
            entityMetadatas: [
                { target: BuyerAccount, tableName: 'buyer_account', tableNameWithoutPrefix: 'buyer_account' },
            ],
            driver: { escape: (name: string) => `"${name}"`, options: {} },
            options: {},
            namingStrategy: new DefaultNamingStrategy(),
        },
        hasTable: (name: string) => Promise.resolve(tables.includes(name)),
        query: () => Promise.reject(new Error('no queries expected')),
    } as unknown as QueryRunner;
}

describe('migrateChannelsFromV3()', () => {
    const migrate = (entities: PluginEntityMapping) =>
        migrateChannelsFromV3(fakeQueryRunner(), { entities, log: { info: () => 0, warn: () => 0 } });

    it('refuses an entity without a shape, before it writes anything', async () => {
        await expect(migrate({ BuyerAccount: null })).rejects.toThrow(
            'the plugin entity "BuyerAccount" has no v4 shape in the entity mapping',
        );
    });

    it('refuses an unknown shape', async () => {
        await expect(migrate({ BuyerAccount: 'Global' as any })).rejects.toThrow(
            'the plugin entity "BuyerAccount" has the unknown shape "Global"',
        );
    });

    it('refuses an entity which the connection does not have', async () => {
        await expect(migrate({ Wishlist: 'Child' })).rejects.toThrow(
            'the entity mapping names "Wishlist", which is not an entity of this connection',
        );
    });

    it('accepts an entry with the name of the v3 join table', async () => {
        await expect(
            migrate({ BuyerAccount: { shape: 'StoreAware', channelJoinTable: 'buyer_channels' } }),
        ).rejects.toThrow('previewChannelsMigration: the database has no channel table.');
    });

    it('refuses a mapped entity without its v3 join table while the v3 tables exist', async () => {
        await expect(
            migrateChannelsFromV3(fakeQueryRunner(['product_variant_channels_channel']), {
                entities: { BuyerAccount: 'StoreAware' },
                log: { info: () => 0, warn: () => 0 },
            }),
        ).rejects.toThrow('the plugin entity "BuyerAccount" has no v3 join table');
    });

    it.each(['PoolScoped', 'Child', 'StoreAware', 'StoreRecord', 'Owned'] as const)(
        'accepts the shape %s, and goes on to the preview',
        async shape => {
            await expect(migrate({ BuyerAccount: shape })).rejects.toThrow(
                'previewChannelsMigration: the database has no channel table.',
            );
        },
    );
});

describe('isV3ChannelSchema()', () => {
    it('is true with a channel table and no store table', async () => {
        expect(await isV3ChannelSchema(fakeQueryRunner(['channel']))).toBe(true);
    });

    it('is false on a v4 database and on an empty one', async () => {
        expect(await isV3ChannelSchema(fakeQueryRunner(['channel', 'store']))).toBe(false);
        expect(await isV3ChannelSchema(fakeQueryRunner([]))).toBe(false);
    });
});

describe('countChannelsMigration()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        for (const statement of [
            'CREATE TABLE "store" ("id" integer PRIMARY KEY, "code" varchar)',
            'CREATE TABLE "market" ("id" integer PRIMARY KEY, "storeId" integer)',
            'CREATE TABLE "sales_channel" ("id" integer PRIMARY KEY, "storeId" integer)',
            'CREATE TABLE "listing" ("id" integer PRIMARY KEY, "sellerId" integer)',
            'CREATE TABLE "order" ("id" integer PRIMARY KEY, "storeId" integer)',
            // The default Store, a storefront Store with two Markets, and the Store of a pure Seller
            // which the conversion kept. The SalesChannel of the pure Seller moved to the default Store.
            `INSERT INTO "store" VALUES (1, '__default_channel__'), (2, 'storefront'), (3, 'bobs-parts')`,
            'INSERT INTO "market" VALUES (1, 1), (2, 2), (3, 2), (4, 3)',
            'INSERT INTO "sales_channel" VALUES (1, 1), (2, 2), (3, 1)',
            'INSERT INTO "listing" VALUES (1, NULL), (2, 7), (3, 7)',
            'INSERT INTO "order" VALUES (1, 1), (2, 2), (3, 2)',
        ]) {
            await queryRunner.query(statement);
        }
    });

    afterEach(async () => {
        await queryRunner.release();
        await dataSource.destroy();
    });

    const expected = {
        stores: 2,
        markets: 3,
        salesChannels: 3,
        sellerListings: 2,
        ordersByStore: { __default_channel__: 1, storefront: 2 },
    };

    it('leaves the kept Store of a pure Seller and its Markets out, as it has no SalesChannel', async () => {
        expect(await countChannelsMigration(new MigrationSql(queryRunner))).toEqual(expected);
    });

    it('counts the same while v4_seller_channel exists and after it is dropped', async () => {
        await queryRunner.query(
            'CREATE TABLE "v4_seller_channel" ("channelId" integer PRIMARY KEY, "sellerId" integer, "kind" varchar)',
        );
        await queryRunner.query(`INSERT INTO "v4_seller_channel" VALUES (3, 7, 'seller')`);
        const sql = new MigrationSql(queryRunner);
        expect(await countChannelsMigration(sql)).toEqual(expected);

        await queryRunner.query('DROP TABLE "v4_seller_channel"');
        expect(await countChannelsMigration(sql)).toEqual(expected);
    });

    it('counts the Store of a "Seller + Store", which keeps its SalesChannel', async () => {
        await queryRunner.query(`INSERT INTO "sales_channel" VALUES (4, 3)`);
        expect(await countChannelsMigration(new MigrationSql(queryRunner))).toEqual({
            ...expected,
            stores: 3,
            markets: 4,
            salesChannels: 4,
        });
    });
});
