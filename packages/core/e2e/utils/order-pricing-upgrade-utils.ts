/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    mergeConfig,
    Order,
    revertTimestamptzMigration,
    TransactionalConnection,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    VendureConfig,
} from '@vendure/core';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { restoreV39QuoteColumns } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_v39_columns';
import { createTestEnvironment } from '@vendure/testing';
import fs from 'fs-extra';
import path from 'path';
import { DataSource, EntityMetadata, MigrationInterface, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, expect } from 'vitest';

import { initialData } from '../../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import { testSuccessfulPaymentMethod } from '../fixtures/test-payment-methods';
import { cancelOrderDocument } from '../graphql/shared-definitions';
import { addItemToOrderDocument } from '../graphql/shop-definitions';

import { addPaymentToOrder, proceedToArrangingPayment } from './test-order-utils';

/**
 * The columns that v3.9 added and v4 keeps, which a 3.8 database doesn't have. The quote columns
 * of 3.9, which v4 drops, are added for a 3.9 database.
 */
const V39_COLUMNS = [
    { entity: 'CancellationLine', name: 'price' },
    { entity: 'CancellationLine', name: 'priceWithTax' },
];

/**
 * The helpers of the order pricing upgrade tests (OSS-1835): orders placed on v4, a v4 database
 * made to look like v3.8 or v3.9, and the generated migrations run as `vendure migrate` would.
 * `config` is the spec's `testConfig()`, which takes its port from the spec file.
 */
export function setUpOrderPricingUpgradeTests(suiteName: string, config: Required<VendureConfig>) {
    const { server, shopClient, adminClient } = createTestEnvironment(
        mergeConfig(config, {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
        }),
    );
    let dataSource: DataSource;
    const ds = () => dataSource;
    const migrationsDir = path.join(__dirname, '..', '__data__', `${suiteName}-${process.env.DB ?? 'sqljs'}`);

    beforeAll(async () => {
        await server.init({
            // The spec's own database: by default it is named after the file that calls init()
            databaseName: `${suiteName}.e2e-spec.ts`,
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, '../fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        dataSource = server.app.get(TransactionalConnection).rawConnection;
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
        const qr = ds().createQueryRunner();
        await qr.beforeMigration();
        try {
            return await fn(qr);
        } finally {
            await qr.afterMigration();
            await qr.release();
        }
    }

    const metadataOf = (entity: string): EntityMetadata => ds().getMetadata(entity);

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
        const line = await ds()
            .getRepository('OrderLine')
            .findOneOrFail({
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
     * With `keepCancellationLines` (and `v39`), the CancellationLine rows stay, with their 3.9
     * prices, as cancellations on 3.9 store them.
     * With `timestamp` (Postgres only), its date columns are `timestamp` again, as before v4.
     */
    async function toV3Shape({ v39 = false, timestamp = false, keepCancellationLines = false } = {}) {
        if (timestamp) {
            await withQueryRunner(async qr => {
                await qr.startTransaction();
                await revertTimestamptzMigration(qr, { log: false });
                await qr.commitTransaction();
            });
        }
        await withQueryRunner(async qr => {
            // As before v3.9: no CancellationLine rows. On 3.9 their prices would be null.
            if (!keepCancellationLines) {
                await qr.query(
                    `DELETE FROM ${ds().driver.escape(metadataOf('OrderLineReference').tableName)}
                     WHERE ${ds().driver.escape('discriminator')} = 'CancellationLine'`,
                );
            }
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
            if (v39) {
                await restoreV39QuoteColumns(qr);
            }
            // On v3 every shipping line has a ShippingMethod.
            const shipping = (await qr.getTable(metadataOf('ShippingLine').tablePath))!;
            const method = shipping.findColumnByName('shippingMethodId')!;
            const notNull = method.clone();
            notNull.isNullable = false;
            await qr.changeColumn(shipping, method, notNull);
        });
    }

    /**
     * Runs the migration files that TypeORM hasn't run yet, as `vendure migrate` would. `source`
     * is another database with the app's entities, such as a fixture's.
     */
    async function runMigrations(files: string[], source = ds()) {
        const migrations: MigrationInterface[] = [];
        for (const file of files) {
            const module = await import(file);
            const MigrationClass = Object.values(module)[0] as new () => MigrationInterface;
            migrations.push(new MigrationClass());
        }
        // The DataSource has no migrations of its own in the tests.
        const configured = source.migrations;
        configured.splice(0, configured.length, ...migrations);
        try {
            return await source.runMigrations({ transaction: 'each' });
        } finally {
            configured.splice(0, configured.length);
        }
    }

    async function generate(name: string, source = ds()): Promise<string[]> {
        const dir = path.join(migrationsDir, name);
        const schemaFile = await writeMigrationFiles(source, { name, outputDir: dir });
        expect(schemaFile).toBeDefined();
        return (await fs.readdir(dir)).sort().map(file => path.join(dir, file));
    }

    /** The stored prices of the orders, without IDs or times, in the orders' order. */
    async function pricesOf(orderIds: string[], source = ds()) {
        const orders = await source.getRepository(Order).find({
            where: orderIds.map(id => ({ id })),
            relations: { lines: true, shippingLines: true, surcharges: true },
            order: { id: 'ASC' },
        });
        const cancellations = await source.getRepository('CancellationLine').find({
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

    return {
        server,
        adminClient,
        ds,
        migrationsDir,
        withQueryRunner,
        metadataOf,
        initializer,
        placeOrder,
        placeOrders,
        toV3Shape,
        runMigrations,
        generate,
        pricesOf,
    };
}

export type OrderPrices = Awaited<ReturnType<ReturnType<typeof setUpOrderPricingUpgradeTests>['pricesOf']>>;
