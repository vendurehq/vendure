import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MigrationSql } from './migration-sql';
import {
    migrateOrderLineSellers,
    ORDER_LINE_SELLER_WORK_TABLE,
    prepareOrderLineSellers,
} from './v4_0_order_line_sellers';
import { countOrdersByChannel, getLineSellerChannelsSql } from './v4_0_order_stores';
import { detectSellerChannelsWithOrderCounts } from './v4_0_seller_channels';

describe('v4_0_order_line_sellers & getLineSellerChannelsSql()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await queryRunner.release();
        await dataSource.destroy();
    });

    it('creates v4_order_line_seller with an explicit primary key and preserves column length on UUID varchar ids', async () => {
        await queryRunner.query(
            `CREATE TABLE "channel" ("id" varchar(36) PRIMARY KEY NOT NULL, "code" varchar NOT NULL, "sellerId" varchar(36))`,
        );
        await queryRunner.query(
            `CREATE TABLE "order_line" ("id" varchar(36) PRIMARY KEY NOT NULL, "orderId" varchar(36) NOT NULL,
             "sellerChannelId" varchar(36), "sellerId" varchar(36))`,
        );
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "sellerId") VALUES
             ('ch-default', '__default_channel__', 'seller-default'),
             ('ch-bob', 'bobs-parts', 'seller-bob')`,
        );
        await queryRunner.query(
            `INSERT INTO "order_line" ("id", "orderId", "sellerChannelId") VALUES
             ('ol-1', 'ord-1', 'ch-bob'),
             ('ol-2', 'ord-1', 'ch-default')`,
        );

        expect(await prepareOrderLineSellers(queryRunner)).toBe(1);

        const table = await queryRunner.getTable(ORDER_LINE_SELLER_WORK_TABLE);
        expect(table).toBeDefined();
        expect(table?.primaryColumns.map(c => c.name)).toEqual(['orderLineId']);
        expect(table?.findColumnByName('orderLineId')?.length).toBe('36');
        expect(table?.findColumnByName('sellerId')?.length).toBe('36');
        const rows = await queryRunner.query(
            `SELECT "orderLineId", "sellerId" FROM "${ORDER_LINE_SELLER_WORK_TABLE}"`,
        );
        expect(rows).toEqual([{ orderLineId: 'ol-1', sellerId: 'seller-bob' }]);
    });

    it('chunks seller Order UPDATE IN (:...ids) into batches of 500', async () => {
        await queryRunner.query(
            `CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar NOT NULL, "sellerId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "order" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar NOT NULL,
             "type" varchar NOT NULL, "sellerId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "order_line" ("id" integer PRIMARY KEY AUTOINCREMENT, "orderId" integer NOT NULL,
             "sellerChannelId" integer, "sellerId" integer)`,
        );
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "sellerId") VALUES
             (1, '__default_channel__', 1),
             (2, 'bobs-parts', 2)`,
        );
        const total = 1100;
        const orderValues: string[] = [];
        const lineValues: string[] = [];
        for (let i = 1; i <= total; i++) {
            orderValues.push(`(${i}, 'ORD-${i}', 'Seller', NULL)`);
            lineValues.push(`(${i}, ${i}, 2, NULL)`);
        }
        await queryRunner.query(
            `INSERT INTO "order" ("id", "code", "type", "sellerId") VALUES ${orderValues.join(', ')}`,
        );
        await queryRunner.query(
            `INSERT INTO "order_line" ("id", "orderId", "sellerChannelId", "sellerId") VALUES ${lineValues.join(', ')}`,
        );

        expect(await prepareOrderLineSellers(queryRunner)).toBe(total);
        await queryRunner.query(`ALTER TABLE "order_line" DROP COLUMN "sellerChannelId"`);

        const orderUpdates: number[] = [];
        const origQuery = queryRunner.query.bind(queryRunner);
        vi.spyOn(queryRunner, 'query').mockImplementation(((
            statement: string,
            params?: any[],
            structured?: boolean,
        ) => {
            if (/^\s*UPDATE "order" SET "sellerId"/i.test(statement)) {
                const inClause = /IN \(([^)]+)\)/i.exec(statement)?.[1];
                orderUpdates.push(inClause ? inClause.split(',').length : 0);
            }
            return origQuery(statement, params, structured as any);
        }) as typeof queryRunner.query);

        const result = await migrateOrderLineSellers(queryRunner);
        expect(result).toEqual({ lines: total, sellerOrders: total, sellerOrdersWithoutSeller: [] });
        expect(orderUpdates).toEqual([500, 500, 100]);
        const [{ remaining }] = await origQuery(
            `SELECT COUNT(*) AS "remaining" FROM "order" WHERE "sellerId" IS NULL`,
        );
        expect(Number(remaining)).toBe(0);
    });

    it('consults v4_order_line_seller in getLineSellerChannelsSql() after sellerChannelId is dropped so pure Seller Channels stay classified as seller', async () => {
        await queryRunner.query(
            `CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar NOT NULL, "sellerId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "order" ("id" integer PRIMARY KEY AUTOINCREMENT, "type" varchar NOT NULL, "aggregateOrderId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "order_channels_channel" ("orderId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("orderId", "channelId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "order_line" ("id" integer PRIMARY KEY AUTOINCREMENT, "orderId" integer NOT NULL,
             "sellerChannelId" integer, "sellerId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "product_variant_channels_channel" ("productVariantId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("productVariantId", "channelId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer" ("id" integer PRIMARY KEY AUTOINCREMENT, "deletedAt" datetime)`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer_channels_channel" ("customerId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("customerId", "channelId"))`,
        );

        // Channel 1 = default, Channel 2 = pure Seller Channel "bobs-parts" (lower id than
        // Channel 3 = "storefront" so without sellerChannel exclusion, chooseOrderChannel()
        // would pick Channel 2 as the order's storefront and misclassify bobs-parts as seller-and-store).
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "sellerId") VALUES
             (1, '__default_channel__', 1),
             (2, 'bobs-parts', 2),
             (3, 'storefront', 1)`,
        );
        await queryRunner.query(`INSERT INTO "product_variant_channels_channel" VALUES (10, 1), (10, 2)`);
        // Order 100 is an Aggregate order assigned to default (1), Bob's channel (2), and storefront (3),
        // with its line having sellerChannelId = 2; Order 101 is Bob's Seller order.
        await queryRunner.query(
            `INSERT INTO "order" ("id", "type", "aggregateOrderId") VALUES
             (100, 'Aggregate', NULL),
             (101, 'Seller', 100)`,
        );
        await queryRunner.query(
            `INSERT INTO "order_channels_channel" VALUES (100, 1), (100, 2), (100, 3), (101, 2)`,
        );
        await queryRunner.query(
            `INSERT INTO "order_line" ("id", "orderId", "sellerChannelId", "sellerId") VALUES
             (1, 100, 2, NULL),
             (2, 101, 2, NULL)`,
        );

        // Step 1: prepareOrderLineSellers() snapshots into v4_order_line_seller
        expect(await prepareOrderLineSellers(queryRunner)).toBe(2);
        // Step 2: generated DDL drops order_line.sellerChannelId while order_line.sellerId is still NULL
        await queryRunner.query(`ALTER TABLE "order_line" DROP COLUMN "sellerChannelId"`);

        const sql = new MigrationSql(queryRunner);
        const lineSql = await getLineSellerChannelsSql(sql);
        expect(lineSql).toContain(ORDER_LINE_SELLER_WORK_TABLE);

        // Step 3: countOrdersByChannel() & detectSellerChannelsWithOrderCounts() run inside
        // previewChannelsMigration() before migrateOrderLineSellers() populates order_line.sellerId.
        // Because v4_order_line_seller identifies channel 2 as the line's seller channel, Order 100
        // goes to channel 3 (storefront), leaving channel 2 with 0 storefrontOrders -> pure 'seller'.
        const orderCounts = await countOrdersByChannel(sql, 1);
        expect(orderCounts.get('3')).toEqual({ orders: 1, sellerOrders: 1 });
        expect(orderCounts.get('2')).toBeUndefined();

        const classifications = await detectSellerChannelsWithOrderCounts(queryRunner, {}, orderCounts);
        expect(classifications).toEqual([
            expect.objectContaining({
                code: 'bobs-parts',
                kind: 'seller',
                detectedKind: 'seller',
            }),
            expect.objectContaining({
                code: 'storefront',
                kind: 'store',
                detectedKind: 'store',
            }),
        ]);
    });
});
