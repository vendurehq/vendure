/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    backfillOrderPricingSnapshot,
    findTimestampColumnsToMigrate,
    finishOrderPricingSnapshotColumns,
    Order,
    revertOrderPricingSnapshotColumns,
} from '@vendure/core';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { assertNoV3OrdersToSynchronize } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_upgrade';
import fs from 'fs-extra';
import path from 'path';
import { MigrationInterface } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { adminTransitionToStateDocument, modifyOrderDocument } from './graphql/shared-definitions';
import { OrderPrices, setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';

const isSqlite = !process.env.DB || ['sqljs', 'sqlite'].includes(process.env.DB);
const isPostgres = process.env.DB === 'postgres';

// OSS-1835: the v4 upgrade of a v3 database's order pricing. A v4 database is made to look like
// 3.8 or 3.9 (the snapshot columns dropped, no CancellationLine rows, a ShippingMethod on every
// shipping line), and the generated migration converts it.
describe('Order pricing upgrade from v3', () => {
    const {
        ds,
        migrationsDir,
        initializer,
        metadataOf,
        placeOrders,
        toV3Shape,
        runMigrations,
        generate,
        pricesOf,
        withQueryRunner,
        adminClient,
    } = setUpOrderPricingUpgradeTests('order-pricing-upgrade', testConfig());

    let direct: OrderPrices;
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
            await writeMigrationFiles(ds(), { name: 'nothing', outputDir: path.join(migrationsDir, 'none') }),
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

    // OSS-1839: v4 stores no quote. The backfill reads the quotes of 3.9, the constraints migration
    // drops their columns, and a quoted line is then priced from its stored line price, for the
    // quantity it was stored at only.
    it('prices a 3.9 quoted line from its stored line price once the quote columns are gone', async () => {
        const [orderId] = await placeOrders();
        await toV3Shape({ v39: true });
        const line = metadataOf('OrderLine');
        const esc = (name: string) => ds().driver.escape(name);
        const col = (name: string) => esc(ds().namingStrategy.columnName(name, undefined, []));
        const table = line.tablePath
            .split('.')
            .map(part => esc(part))
            .join('.');
        const orderColumn = esc(line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName);
        const [row] = await ds().query(
            `SELECT ${col('id')} AS ${esc('id')}, ${col('listPrice')} AS ${esc('listPrice')},
                    ${col('quantity')} AS ${esc('quantity')}, ${col('listPriceIncludesTax')} AS ${esc('gross')}
             FROM ${table} WHERE ${orderColumn} = ${orderId} ORDER BY ${col('id')} ASC`,
        );
        // A quote a cent under the list price times the quantity, whose rounded unit price, which
        // 3.9 stores as the list price, is the list price.
        const quantity = Number(row.quantity);
        const unitPrice = Number(row.listPrice);
        const quote = unitPrice * quantity - 1;
        expect([quantity, Math.round(quote / quantity)]).toEqual([2, unitPrice]);
        await ds().query(
            `UPDATE ${table} SET ${col('quotedLinePrice')} = ${quote}, ${col('quotedQuantity')} = ${quantity}
             WHERE ${col('id')} = ${String(row.id)}`,
        );
        const quoteColumn = ds().namingStrategy.columnName('quotedLinePrice', undefined, []);
        const hasQuoteColumn = () => withQueryRunner(qr => qr.hasColumn(line.tablePath, quoteColumn));

        const files = await generate('v4-upgrade-39-quotes');
        expect(await fs.readFile(files[2], 'utf-8')).toContain(
            'await revertOrderPricingSnapshotColumns(queryRunner, { restoreQuoteColumns: true });',
        );
        await runMigrations(files.slice(0, 2));
        expect(await hasQuoteColumn()).toBe(true);
        await runMigrations(files);
        expect(await hasQuoteColumn()).toBe(false);

        const lineId = `T_${String(row.id)}`;
        const priceKey = row.gross ? 'linePriceWithTax' : 'linePrice';
        const stored = await ds().getRepository('OrderLine').findOneByOrFail({ id: row.id });
        expect(stored[priceKey]).toBe(quote);

        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id: `T_${orderId}`,
            state: 'Modifying',
        });
        expect((transitionOrderToState as any).state).toBe('Modifying');
        const modify = async (adjustOrderLines: Array<{ orderLineId: string; quantity: number }>) => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: { dryRun: true, orderId: `T_${orderId}`, adjustOrderLines },
            });
            return (modifyOrder as any).lines.find((l: any) => l.id === lineId);
        };
        // Another line changes: the quoted line keeps its quote.
        const other = (
            await ds()
                .getRepository('OrderLine')
                .find({ where: { order: { id: orderId } } })
        ).find(l => String(l.id) !== String(row.id))!;
        expect((await modify([{ orderLineId: `T_${String(other.id)}`, quantity: 2 }]))[priceKey]).toBe(quote);
        // Its quantity changes: the unit price times the new quantity, not the old total or the
        // old total scaled.
        const changed = await modify([{ orderLineId: lineId, quantity: quantity + 1 }]);
        expect(changed.quantity).toBe(quantity + 1);
        expect(changed[priceKey]).toBe(unitPrice * (quantity + 1));

        // Reverting the constraints adds the quote columns back, empty.
        await withQueryRunner(async qr => {
            await revertOrderPricingSnapshotColumns(qr, { restoreQuoteColumns: true });
            expect(await qr.hasColumn(line.tablePath, quoteColumn)).toBe(true);
            await finishOrderPricingSnapshotColumns(qr);
        });
        expect(await hasQuoteColumn()).toBe(false);
    });

    /** The dates of the orders and their payments, which the upgrade must not change. */
    async function datesOf(orderIds: string[]) {
        const orders = await ds()
            .getRepository(Order)
            .find({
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
        const tables = new Set(ds().entityMetadatas.map(m => m.tableName));
        const rows: Array<{ table_name: string; column_name: string }> = await ds().query(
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
                    writeMigrationFiles(ds(), { name: 'v4-upgrade-declared-timestamp', outputDir: dir }),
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
            await expect(initializeDataSource({ ...ds().options, synchronize: true } as any)).rejects.toThrow(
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
                `UPDATE ${ds().driver.escape(metadataOf('Order').tableName)} SET total = NULL WHERE id = ${orderId}`,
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
