import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';
import { AutoIncrementIdStrategy } from '../config/entity/auto-increment-id-strategy';
import { Customer } from '../entity/customer/customer.entity';
import { coreEntitiesMap } from '../entity/entities';
import { setEntityIdStrategy } from '../entity/set-entity-id-strategy';

import {
    assertCustomerPoolsMigrated,
    assertNoCustomersWithoutPoolToSynchronize,
    migrateCustomersToPools,
} from './v4_0_customer_pools';
import { SplitJournal, Sql } from './v4_0_customer_pools_split';

describe('migrateCustomersToPools() fast path, dryRun pre-migration, and schema escaping', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    const entities = Object.values(coreEntitiesMap) as any[];

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
    }, 30_000);

    beforeEach(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        dataSource = new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities,
        });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await queryRunner?.release();
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function createPreV4Schema() {
        // v3 schema: no poolId columns, no customer_pool table, no v4 channel columns
        // (taxCountryCode/trackInventory/outOfStockThreshold), no seller_translation table.
        await queryRunner.query(
            `CREATE TABLE "seller" ("id" integer PRIMARY KEY AUTOINCREMENT, "name" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "zone" ("id" integer PRIMARY KEY AUTOINCREMENT, "name" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar NOT NULL,
             "token" varchar NOT NULL, "defaultLanguageCode" varchar NOT NULL,
             "availableLanguageCodes" text, "defaultCurrencyCode" varchar NOT NULL,
             "availableCurrencyCodes" text, "pricesIncludeTax" boolean NOT NULL,
             "sellerId" integer, "defaultTaxZoneId" integer, "defaultShippingZoneId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer" ("id" integer PRIMARY KEY AUTOINCREMENT,
             "emailAddress" varchar NOT NULL, "userId" integer, "deletedAt" datetime)`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer_group" ("id" integer PRIMARY KEY AUTOINCREMENT, "name" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer_channels_channel" ("customerId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("customerId", "channelId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer_groups_customer_group" ("customerId" integer NOT NULL, "customerGroupId" integer NOT NULL,
             PRIMARY KEY ("customerId", "customerGroupId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "order" ("id" integer PRIMARY KEY AUTOINCREMENT, "customerId" integer,
             "state" varchar NOT NULL, "aggregateOrderId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "order_channels_channel" ("orderId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("orderId", "channelId"))`,
        );

        await queryRunner.query(`INSERT INTO "seller" ("id", "name") VALUES (1, 'Default Seller')`);
        await queryRunner.query(`INSERT INTO "zone" ("id", "name") VALUES (1, 'US')`);
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "token", "defaultLanguageCode", "availableLanguageCodes",
             "defaultCurrencyCode", "availableCurrencyCodes", "pricesIncludeTax", "sellerId", "defaultTaxZoneId", "defaultShippingZoneId")
             VALUES
             (1, '__default_channel__', 'default-token', 'en', 'en', 'USD', 'USD', 0, 1, 1, 1),
             (2, 'eu', 'eu-token', 'en', 'en,de', 'EUR', 'EUR', 1, 1, 1, 1)`,
        );
        await queryRunner.query(
            `INSERT INTO "customer" ("id", "emailAddress", "userId", "deletedAt") VALUES
             (1, 'alice@example.com', 10, NULL),
             (2, 'ALICE@example.com', 11, NULL),
             (3, 'orphan@example.com', NULL, NULL),
             (4, 'deleted@example.com', NULL, '2025-01-01')`,
        );
        await queryRunner.query(`INSERT INTO "customer_group" ("id", "name") VALUES (1, 'VIP')`);
        await queryRunner.query(
            `INSERT INTO "customer_channels_channel" VALUES (1, 1), (2, 1), (2, 2), (4, 1)`,
        );
        await queryRunner.query(`INSERT INTO "customer_groups_customer_group" VALUES (1, 1), (2, 1)`);
    }

    it('dryRun: true works before the v4 schema migration (without poolId, customer_pool, or v4 channel columns)', async () => {
        await createPreV4Schema();

        // Without poolForChannel (SQL-only fast path)
        const defaultDryRun = await migrateCustomersToPools(queryRunner, { dryRun: true });
        expect(defaultDryRun).toEqual({
            dryRun: true,
            assigned: { customer: 4, customer_group: 1 },
            customersByPool: { default: 4 },
            customerGroupsByPool: { default: 1 },
            storesByPool: {},
            withoutChannel: 1,
            split: 0,
            copiesCreated: 0,
            duplicateEmails: [
                { pool: 'default', emailAddress: 'alice@example.com', customerIds: ['1', '2'] },
            ],
            customerGroupsSpanningPools: [],
        });

        // With poolForChannel on pre-v4 schema (hydrates Channel/Seller/Zone from existing columns)
        const poolDryRun = await migrateCustomersToPools(queryRunner, {
            dryRun: true,
            poolForChannel: channel => (channel.code === 'eu' ? 'eu-pool' : 'default'),
        });
        expect(poolDryRun.dryRun).toBe(true);
        expect(poolDryRun.customersByPool).toEqual({ default: 3, 'eu-pool': 1 });
        expect(poolDryRun.storesByPool).toEqual({ default: ['1'], 'eu-pool': ['2'] });
        expect(poolDryRun.withoutChannel).toBe(1);
    });

    it('uses the SQL-only fast path when poolForChannel is omitted without querying order tables', async () => {
        await createPreV4Schema();
        await queryRunner.query(`CREATE TABLE "customer_pool" ("id" integer PRIMARY KEY AUTOINCREMENT,
            "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
            "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
            "code" varchar NOT NULL)`);
        await queryRunner.query(`ALTER TABLE "customer" ADD COLUMN "poolId" integer`);
        await queryRunner.query(`ALTER TABLE "customer_group" ADD COLUMN "poolId" integer`);

        const queries: string[] = [];
        const origQuery = queryRunner.query.bind(queryRunner);
        vi.spyOn(queryRunner, 'query').mockImplementation(((
            sql: string,
            params?: any[],
            useStructuredResult?: boolean,
        ) => {
            queries.push(sql);
            return origQuery(sql, params, useStructuredResult as any);
        }) as typeof queryRunner.query);

        const result = await migrateCustomersToPools(queryRunner);
        expect(result).toEqual({
            dryRun: false,
            assigned: { customer: 4, customer_group: 1 },
            customersByPool: { default: 4 },
            customerGroupsByPool: { default: 1 },
            storesByPool: {},
            withoutChannel: 1,
            split: 0,
            copiesCreated: 0,
            duplicateEmails: [
                { pool: 'default', emailAddress: 'alice@example.com', customerIds: ['1', '2'] },
            ],
            customerGroupsSpanningPools: [],
        });

        // Never queries order or order_channels_channel, and never runs loadCustomerData()'s
        // top-level SELECT loading all customers into Node memory (SQLite's changeColumn may
        // still run an in-DB INSERT INTO "temporary_customer" ... SELECT ...).
        expect(queries.some(q => /order_channels_channel|"order"\b/i.test(q))).toBe(false);
        expect(queries.some(q => /^\s*SELECT\s+"id",\s*"emailAddress",\s*"userId"/i.test(q))).toBe(false);

        const [{ unpooled }] = await origQuery(
            `SELECT COUNT(*) AS "unpooled" FROM "customer" WHERE "poolId" IS NULL`,
        );
        expect(Number(unpooled)).toBe(0);
    });

    it('escapes custom Postgres schema table paths segment-by-segment in Sql, SplitJournal, and pool checks', async () => {
        const executed: string[] = [];
        const checkedTables: string[] = [];
        const fakeQr = {
            connection: {
                options: { type: 'postgres', schema: 'shop', entityPrefix: 'v_' },
                driver: {
                    options: { type: 'postgres' },
                    escape: (name: string) => `"${name}"`,
                },
                hasMetadata: (target: unknown) => target === Customer,
                getMetadata: () => ({
                    target: Customer,
                    tablePath: 'shop.v_customer',
                    tableName: 'v_customer',
                    findColumnWithPropertyName: (prop: string) =>
                        prop === 'poolId' ? { databaseName: 'poolId', isNullable: false } : undefined,
                }),
            },
            hasTable: (name: string) => {
                checkedTables.push(name);
                return Promise.resolve(true);
            },
            hasColumn: () => Promise.resolve(false),
            getTable: () =>
                Promise.resolve({
                    findColumnByName: () => ({ name: 'poolId', isNullable: true }),
                }),
            query: (statement: string) => {
                executed.push(statement);
                return Promise.resolve([]);
            },
        } as unknown as QueryRunner;

        const sql = new Sql(fakeQr);
        expect(sql.t('customer')).toBe('"shop"."v_customer"');

        const journal = new SplitJournal(sql);
        await journal.exists();
        expect(checkedTables).toContain('shop.v_v4_customer_pool_split');

        await assertCustomerPoolsMigrated(fakeQr);
        await assertNoCustomersWithoutPoolToSynchronize(fakeQr);
        expect(executed).toEqual([
            'SELECT 1 AS "found" FROM "shop"."v_customer" WHERE "poolId" IS NULL LIMIT 1',
            'SELECT 1 AS "found" FROM "shop"."v_customer" LIMIT 1',
        ]);
    });
});
