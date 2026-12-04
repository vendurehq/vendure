/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    backfillOrderPricingSnapshot,
    findTimestampColumnsToMigrate,
    finishOrderPricingSnapshotColumns,
    mergeConfig,
    Order,
    revertOrderPricingSnapshotColumns,
    revertTimestamptzMigration,
    TransactionalConnection,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
} from '@vendure/core';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { assertNoV3OrdersToSynchronize } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_upgrade';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'fs-extra';
import path from 'path';
import { DataSource, EntityMetadata, MigrationInterface, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { cancelOrderDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const isSqlite = !process.env.DB || ['sqljs', 'sqlite'].includes(process.env.DB);
const isPostgres = process.env.DB === 'postgres';

/** The columns that v3.9 added, which a 3.8 database doesn't have. */
const V39_COLUMNS = [
    { entity: 'CancellationLine', name: 'price' },
    { entity: 'CancellationLine', name: 'priceWithTax' },
    { entity: 'OrderLine', name: 'quotedLinePrice' },
    { entity: 'OrderLine', name: 'quotedQuantity' },
];

// OSS-1835: the v4 upgrade of a v3 database's order pricing. A v4 database is made to look like
// 3.8 or 3.9 (the snapshot columns dropped, no CancellationLine rows, a ShippingMethod on every
// shipping line), and the generated migration converts it.
describe('Order pricing upgrade from v3', () => {
    const { server, shopClient, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
        }),
    );
    let ds: DataSource;
    const migrationsDir = path.join(
        __dirname,
        '__data__',
        `order-pricing-upgrade-${process.env.DB ?? 'sqljs'}`,
    );

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        ds = server.app.get(TransactionalConnection).rawConnection;
        await adminClient.asSuperAdmin();
        await fs.remove(migrationsDir);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await fs.remove(migrationsDir);
        await server.destroy();
    });

    /**
     * As a migration runs: on SQLite with the foreign keys off, since changing a column rebuilds
     * its table, and dropping the old `order` table would delete its lines.
     */
    async function withQueryRunner<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
        const qr = ds.createQueryRunner();
        await qr.beforeMigration();
        try {
            return await fn(qr);
        } finally {
            await qr.afterMigration();
            await qr.release();
        }
    }

    const metadataOf = (entity: string): EntityMetadata => ds.getMetadata(entity);

    /**
     * The app's InitializerService, which runs the startup checks. It isn't exported from
     * @vendure/core, and its class from a dist path is another copy, so it is found by name.
     */
    function initializer(): { onModuleInit(): Promise<void> } {
        for (const module of (server.app as any).container.getModules().values()) {
            for (const [token, wrapper] of module.providers) {
                if (typeof token === 'function' && token.name === 'InitializerService') {
                    return wrapper.instance;
                }
            }
        }
        throw new Error('InitializerService not found');
    }

    async function placeOrder(quantity: number) {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity });
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_2', quantity: 1 });
        await proceedToArrangingPayment(shopClient);
        const order: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        expect(order.state).toBe('PaymentSettled');
        return order.id.replace('T_', '') as string;
    }

    /** A plain order, and one with 1 of its 3 units cancelled. */
    async function placeOrders(): Promise<string[]> {
        const plain = await placeOrder(2);
        const cancelled = await placeOrder(3);
        const line = await ds.getRepository('OrderLine').findOneOrFail({
            where: { order: { id: cancelled } },
            order: { id: 'ASC' },
        });
        const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
            input: {
                orderId: `T_${cancelled}`,
                lines: [{ orderLineId: `T_${String(line.id)}`, quantity: 1 }],
            },
        });
        expect((cancelOrder as any).errorCode).toBeUndefined();
        return [plain, cancelled];
    }

    /**
     * Makes the database look like v3.8, or with `v39` like v3.9 (with the 3.9 columns, empty).
     * With `timestamp` (Postgres only), its date columns are `timestamp` again, as before v4.
     */
    async function toV3Shape({ v39 = false, timestamp = false } = {}) {
        if (timestamp) {
            await withQueryRunner(async qr => {
                await qr.startTransaction();
                await revertTimestamptzMigration(qr, { log: false });
                await qr.commitTransaction();
            });
        }
        await withQueryRunner(async qr => {
            // As before v3.9: no CancellationLine rows. On 3.9 their prices would be null.
            await qr.query(
                `DELETE FROM ${ds.driver.escape(metadataOf('OrderLineReference').tableName)}
                 WHERE ${ds.driver.escape('discriminator')} = 'CancellationLine'`,
            );
            const drop = [...V4_ORDER_PRICING_SNAPSHOT_COLUMNS, ...(v39 ? [] : V39_COLUMNS)];
            const byTable = new Map<string, string[]>();
            for (const c of drop) {
                const metadata = metadataOf(c.entity);
                const column = metadata.findColumnWithPropertyName(c.name)!;
                byTable.set(metadata.tablePath, [
                    ...(byTable.get(metadata.tablePath) ?? []),
                    column.databaseName,
                ]);
            }
            for (const [tablePath, columns] of byTable) {
                const table = (await qr.getTable(tablePath))!;
                // The index on `pricingKey` goes with its column.
                for (const index of table.indices.filter(i => i.columnNames.some(c => columns.includes(c)))) {
                    await qr.dropIndex(table, index);
                }
                await qr.dropColumns(table, columns);
            }
            // On v3 every shipping line has a ShippingMethod.
            const shipping = (await qr.getTable(metadataOf('ShippingLine').tablePath))!;
            const method = shipping.findColumnByName('shippingMethodId')!;
            const notNull = method.clone();
            notNull.isNullable = false;
            await qr.changeColumn(shipping, method, notNull);
        });
    }

    /** Runs the migration files that TypeORM hasn't run yet, as `vendure migrate` would. */
    async function runMigrations(files: string[]) {
        const migrations: MigrationInterface[] = [];
        for (const file of files) {
            const module = await import(file);
            const MigrationClass = Object.values(module)[0] as new () => MigrationInterface;
            migrations.push(new MigrationClass());
        }
        // The DataSource has no migrations of its own in the tests.
        const configured = ds.migrations;
        configured.splice(0, configured.length, ...migrations);
        try {
            return await ds.runMigrations({ transaction: 'each' });
        } finally {
            configured.splice(0, configured.length);
        }
    }

    async function generate(name: string): Promise<string[]> {
        const dir = path.join(migrationsDir, name);
        const schemaFile = await writeMigrationFiles(ds, { name, outputDir: dir });
        expect(schemaFile).toBeDefined();
        return (await fs.readdir(dir)).sort().map(file => path.join(dir, file));
    }

    /** The stored prices of the orders, without IDs or times, in the orders' order. */
    async function pricesOf(orderIds: string[]) {
        const orders = await ds.getRepository(Order).find({
            where: orderIds.map(id => ({ id })),
            relations: { lines: true, shippingLines: true, surcharges: true },
            order: { id: 'ASC' },
        });
        const cancellations = await ds.getRepository('CancellationLine').find({
            where: orders.flatMap(o => o.lines.map(l => ({ orderLineId: l.id }))),
            order: { createdAt: 'ASC', id: 'ASC' },
        });
        const byId = <T extends { id: any }>(rows: T[]) =>
            [...rows].sort((a, b) => Number(a.id) - Number(b.id));
        return orders.map(o => ({
            totals: [
                o.subTotal,
                o.subTotalWithTax,
                o.shipping,
                o.shippingWithTax,
                o.surchargeTotal,
                o.total,
                o.totalWithTax,
            ],
            taxSummary: o.taxSummary,
            pricingStatus: o.pricingStatus,
            lines: byId(o.lines).map(l => ({
                quantity: l.quantity,
                prices: [
                    l.linePrice,
                    l.linePriceWithTax,
                    l.proratedLinePrice,
                    l.proratedLinePriceWithTax,
                    l.unitPrice,
                ],
                adjustments: l.adjustments,
                charges: l.charges,
                taxLines: l.taxLines,
                cancellations: cancellations
                    .filter((c: any) => String(c.orderLineId) === String(l.id))
                    .map((c: any) => [c.quantity, c.linePrice, c.linePriceWithTax, c.price, c.priceWithTax]),
            })),
            shippingLines: byId(o.shippingLines).map(s => [
                s.price,
                s.priceWithTax,
                s.discountedPriceWithTax,
            ]),
            surcharges: o.surcharges.map(s => [s.sku, s.price, s.priceWithTax]),
        }));
    }

    let direct: Awaited<ReturnType<typeof pricesOf>>;
    let schemaFileOfDirect: string;

    // OSS-1835: a 3.8 database goes straight to v4 with the generated migration.
    it('generates the schema, backfill and constraints migrations of a 3.8 database, and runs them', async () => {
        const orderIds = await placeOrders();
        const stored = await pricesOf(orderIds);
        await toV3Shape();

        const files = await generate('v4-upgrade-38');

        // The date columns of this database are already timestamptz on Postgres, and other
        // databases have none to convert.
        expect(files.map(f => path.basename(f).replace(/^\d+-/, ''))).toEqual([
            'v4-upgrade-38.ts',
            'v4-upgrade-38-order-pricing-backfill.ts',
            'v4-upgrade-38-order-pricing-constraints.ts',
        ]);
        const backfill = await fs.readFile(files[1], 'utf-8');
        expect(backfill).toContain('transaction = false as const;');
        expect(backfill).toContain('await backfillOrderPricingSnapshot(queryRunner, {');
        const ran = await runMigrations(files);
        expect(ran.length).toBe(3);

        direct = await pricesOf(orderIds);
        // The backfill writes back every stored price, and the cancelled unit has its
        // CancellationLine again.
        expect(direct).toEqual(stored);
        for (const o of direct) {
            const [subTotal, , shipping, , surchargeTotal, total] = o.totals;
            expect(total).toBe(subTotal + shipping + surchargeTotal);
        }
        // The schema now matches the entities: there is nothing left to generate.
        expect(
            await writeMigrationFiles(ds, { name: 'nothing', outputDir: path.join(migrationsDir, 'none') }),
        ).toBeUndefined();
        schemaFileOfDirect = files[0];
    });

    // OSS-1835: the generated backfill migration does what calling the helpers does.
    it('gives the same prices as calling the helpers after the schema migration', async () => {
        const orderIds = await placeOrders();
        await toV3Shape();
        await withQueryRunner(async qr => {
            const module = await import(schemaFileOfDirect);
            const SchemaMigration = Object.values(module)[0] as new () => MigrationInterface;
            await new SchemaMigration().up(qr);
            await backfillOrderPricingSnapshot(qr, {});
            await finishOrderPricingSnapshotColumns(qr);
        });

        expect(await pricesOf(orderIds)).toEqual(direct);
    });

    // OSS-1835: the same data, upgraded to 3.9's schema first, comes out the same.
    it('gives the same prices to a database that went through 3.9 first', async () => {
        const orderIds = await placeOrders();
        await toV3Shape({ v39: true });

        const files = await generate('v4-upgrade-39');
        const ran = await runMigrations(files);

        expect(ran.length).toBe(3);
        expect(await pricesOf(orderIds)).toEqual(direct);
    });

    /** The dates of the orders and their payments, which the upgrade must not change. */
    async function datesOf(orderIds: string[]) {
        const orders = await ds.getRepository(Order).find({
            where: orderIds.map(id => ({ id })),
            relations: { payments: true },
            order: { id: 'ASC' },
        });
        return orders.map(o => [
            o.orderPlacedAt?.toISOString(),
            o.createdAt.toISOString(),
            ...o.payments.map(p => p.createdAt.toISOString()),
        ]);
    }

    /** The `timestamptz` columns of the entity tables, as `table.column`. */
    async function timestamptzColumns(): Promise<string[]> {
        const tables = new Set(ds.entityMetadatas.map(m => m.tableName));
        const rows: Array<{ table_name: string; column_name: string }> = await ds.query(
            `SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = current_schema() AND data_type = 'timestamp with time zone'`,
        );
        return rows
            .filter(r => tables.has(r.table_name))
            .map(r => `${r.table_name}.${r.column_name}`)
            .sort();
    }

    // OSS-1293: on Postgres, the date columns of a 3.8 database are still `timestamp`. The
    // generated migrations convert them with the timestamptz helper before the schema migration,
    // instead of dropping and re-adding them.
    it.runIf(isPostgres)(
        'converts the timestamp columns of a 3.8 database first, keeping their dates',
        async () => {
            const orderIds = await placeOrders();
            const dates = await datesOf(orderIds);
            const converted = await timestamptzColumns();
            await toV3Shape({ timestamp: true });
            const unconverted = await withQueryRunner(qr => findTimestampColumnsToMigrate(qr));
            expect(unconverted.map(c => `${c.table}.${c.column}`).sort()).toEqual(converted);

            const files = await generate('v4-upgrade-tz');

            expect(files.map(f => path.basename(f).replace(/^\d+-/, ''))).toEqual([
                'v4-upgrade-tz-timestamptz.ts',
                'v4-upgrade-tz.ts',
                'v4-upgrade-tz-order-pricing-backfill.ts',
                'v4-upgrade-tz-order-pricing-constraints.ts',
            ]);
            const conversion = await fs.readFile(files[0], 'utf-8');
            expect(conversion).toContain(`// Converts the ${converted.length} date columns`);
            expect(conversion).toContain('await migrateTimestampColumnsToTimestamptz(queryRunner);');
            expect(conversion).toContain('await revertTimestamptzMigration(queryRunner);');
            // Neither up() nor down() of the schema migration changes a date column.
            const schema = await fs.readFile(files[1], 'utf-8');
            for (const { table, column } of unconverted) {
                expect(schema).not.toContain(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
                expect(schema).not.toContain(`ALTER TABLE "${table}" ADD "${column}"`);
            }
            const ran = await runMigrations(files);

            expect(ran.length).toBe(4);
            expect(await timestamptzColumns()).toEqual(converted);
            expect(await datesOf(orderIds)).toEqual(dates);
            expect(await pricesOf(orderIds)).toEqual(direct);
        },
    );

    // OSS-1293: the generator can't write the reverse of the conversion, so it refuses rather
    // than drop and re-add the date columns.
    it.runIf(isPostgres)(
        'refuses to generate when timestamptz columns are declared as timestamp',
        async () => {
            const column = metadataOf('Order').findColumnWithPropertyName('orderPlacedAt')!;
            const type = column.type;
            column.type = 'timestamp';
            const dir = path.join(migrationsDir, 'v4-upgrade-declared-timestamp');
            try {
                await expect(
                    writeMigrationFiles(ds, { name: 'v4-upgrade-declared-timestamp', outputDir: dir }),
                ).rejects.toThrow(
                    /date columns \(e\.g\. "order"\."orderPlacedAt"\) are timestamptz in the database[\s\S]*revertTimestamptzMigration\(\)/,
                );
            } finally {
                column.type = type;
            }
            expect(await fs.pathExists(dir)).toBe(false);
        },
    );

    // OSS-1835: with synchronize, a database with v3 orders is refused before anything changes.
    it('refuses to synchronize a database with v3 orders', async () => {
        await placeOrders();
        await toV3Shape();
        const message = /orders from Vendure 3[\s\S]*Synchronizing would set their totals to 0/;

        await expect(withQueryRunner(qr => assertNoV3OrdersToSynchronize(qr))).rejects.toThrow(message);
        // Without synchronize, startup refuses it too.
        await expect(initializer().onModuleInit()).rejects.toThrow(
            /orders from Vendure 3, without the order pricing columns[\s\S]*vendure migrate generate/,
        );
        // A new sql.js connection opens a new in-memory database, not this one.
        if (!isSqlite) {
            // A new connection to the same database, as a start with synchronize: true makes.
            await expect(initializeDataSource({ ...ds.options, synchronize: true } as any)).rejects.toThrow(
                message,
            );
        }
        const files = await generate('v4-upgrade-sync');
        await runMigrations(files);
    });

    // OSS-1835: a database with an order the backfill hasn't converted doesn't start.
    it('refuses to start while an order has no pricing snapshot', async () => {
        const [orderId] = await placeOrders();
        await withQueryRunner(async qr => {
            await revertOrderPricingSnapshotColumns(qr);
            await qr.query(
                `UPDATE ${ds.driver.escape(metadataOf('Order').tableName)} SET total = NULL WHERE id = ${orderId}`,
            );
        });

        await expect(initializer().onModuleInit()).rejects.toThrow(
            /Some orders have no order pricing snapshot[\s\S]*backfillOrderPricingSnapshot\(\)/,
        );

        await withQueryRunner(async qr => {
            await backfillOrderPricingSnapshot(qr, {});
            await finishOrderPricingSnapshotColumns(qr);
        });
        await expect(initializer().onModuleInit()).resolves.toBeUndefined();
    });
});
