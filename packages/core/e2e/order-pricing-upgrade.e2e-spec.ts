/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { testConfig } from '@tools/e2e/test-config';
import { V3_FIXTURE_BUILD_TIMEOUT_MS, V3_FIXTURE_CUSTOM_FIELDS } from '@tools/e2e/v3-fixtures';
import { Logger, Market, mergeConfig, Order } from '@vendure/core';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { findV38RescaledLines } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_backfill';
import { assertNoV3OrdersToSynchronize } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_upgrade';
import {
    backfillOrderPricingSnapshot,
    detectSellerChannels,
    findTimestampColumnsToMigrate,
    finishOrderPricingSnapshotColumns,
    previewOrderPricingBackfill,
    previewOrderPricingUpgrade,
    revertOrderPricingSnapshotColumns,
} from '@vendure/core/upgrade';
import fs from 'fs-extra';
import path from 'path';
import { MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { adminTransitionToStateDocument, modifyOrderDocument } from './graphql/shared-definitions';
import { OrderPrices, setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';
import { OpenedV3Fixture, openV3Fixture } from './utils/v3-fixture-database';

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
    } = setUpOrderPricingUpgradeTests(
        'order-pricing-upgrade',
        // The custom fields of the database that Vendure 3.8 wrote, which the last tests upgrade
        mergeConfig(testConfig(), { customFields: V3_FIXTURE_CUSTOM_FIELDS }),
    );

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

    // v3 can leave a shipping line with no order behind when it replaces the shipping lines of an
    // order with several. No order's backfill reads it, but the constraints migration makes its
    // price columns NOT NULL, so the backfill prices it as v3 did.
    it('prices a shipping line that belongs to no order', async () => {
        const [orderId] = await placeOrders();
        await toV3Shape();
        const shipping = metadataOf('ShippingLine');
        const esc = (name: string) => ds().driver.escape(name);
        const col = (name: string) => esc(ds().namingStrategy.columnName(name, undefined, []));
        const table = shipping.tablePath
            .split('.')
            .map(part => esc(part))
            .join('.');
        const orderColumn = esc(shipping.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName);
        const copied = [
            'createdAt',
            'updatedAt',
            'listPrice',
            'listPriceIncludesTax',
            'adjustments',
            'taxLines',
        ]
            .map(col)
            .concat(
                esc(shipping.findRelationWithPropertyPath('shippingMethod')!.joinColumns[0].databaseName),
            );
        await ds().query(
            `INSERT INTO ${table} (${copied.join(', ')}, ${orderColumn})
             SELECT ${copied.join(', ')}, NULL FROM ${table} WHERE ${orderColumn} = ${orderId}`,
        );
        const [{ n }] = await ds().query(
            `SELECT COUNT(*) AS ${esc('n')} FROM ${table} WHERE ${orderColumn} IS NULL`,
        );
        const inserted = Number(n);
        expect(inserted).toBeGreaterThan(0);
        // The v3 preview counts them
        await withQueryRunner(async qr => {
            expect((await previewOrderPricingUpgrade(qr)).detachedShippingLines).toBe(inserted);
        });

        const files = await generate('v4-upgrade-detached-shipping');
        const [schemaFile, ...pricingFiles] = files;
        // The preview of the backfill counts them, after the schema migration
        await withQueryRunner(async qr => {
            const SchemaMigration = Object.values(
                await import(schemaFile),
            )[0] as new () => MigrationInterface;
            await new SchemaMigration().up(qr);
            const preview = await previewOrderPricingBackfill(qr, { sampleOrders: 0 });
            expect(preview.result.detachedShippingLines).toBe(inserted);
        });
        // The generated backfill migration prices them, and says how many
        const log = vi.spyOn(console, 'log');
        try {
            expect((await runMigrations(pricingFiles)).length).toBe(2);
            expect(log.mock.calls.flat().join('\n')).toContain(
                `and ${inserted} rows of no order (0 order lines, ${inserted} shipping lines, 0 surcharges)`,
            );
        } finally {
            log.mockRestore();
        }

        const prices = ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax'];
        const rows: Array<Record<string, unknown>> = await ds().query(
            `SELECT ${prices.map(p => `${col(p)} AS ${esc(p)}`).join(', ')}, ${orderColumn} AS ${esc('orderId')}
             FROM ${table} WHERE ${orderColumn} = ${orderId} OR ${orderColumn} IS NULL`,
        );
        const [detached, ofOrder] = [
            rows.filter(r => r.orderId == null),
            rows.filter(r => r.orderId != null),
        ];
        expect(detached.length).toBe(ofOrder.length);
        // Sorted, as the query returns the rows in no particular order
        const sortedPrices = (list: Array<Record<string, unknown>>) =>
            list.map(row => prices.map(p => Number(row[p]))).sort((a, b) => a.join().localeCompare(b.join()));
        expect(sortedPrices(detached)).toEqual(sortedPrices(ofOrder));
        expect(sortedPrices(detached)[0].every(price => price > 0)).toBe(true);
    });

    // v3 leaves an order line with no order behind when a plugin or an API call removes it from the
    // order without deleting it. The constraints migration failed on its empty price columns.
    it('prices order lines and surcharges that belong to no order', async () => {
        const [orderId] = await placeOrders();
        await toV3Shape();
        const sql = (entity: string) => {
            const metadata = metadataOf(entity);
            const esc = (name: string) => ds().driver.escape(name);
            return {
                esc,
                col: (name: string) => esc(ds().namingStrategy.columnName(name, undefined, [])),
                table: metadata.tablePath.split('.').map(esc).join('.'),
                join: (relation: string) =>
                    esc(metadata.findRelationWithPropertyPath(relation)!.joinColumns[0].databaseName),
            };
        };
        const line = sql('OrderLine');
        const surcharge = sql('Surcharge');
        const lineColumns = [
            ...['createdAt', 'updatedAt', 'quantity', 'orderPlacedQuantity', 'listPriceIncludesTax'],
            ...['listPrice', 'initialListPrice', 'adjustments', 'taxLines'],
        ]
            .map(line.col)
            .concat(line.join('productVariant'));
        // More than one page of them
        const copies = 600;
        for (let i = 0; i < copies; i++) {
            await ds().query(
                `INSERT INTO ${line.table} (${lineColumns.join(', ')}, ${line.join('order')})
                 SELECT ${lineColumns.join(', ')}, NULL FROM ${line.table}
                 WHERE ${line.join('order')} = ${orderId}`,
            );
        }
        const no = isPostgres ? 'false' : '0';
        await ds().query(
            `INSERT INTO ${surcharge.table} (${['description', 'sku', 'listPrice', 'listPriceIncludesTax', 'taxLines'].map(surcharge.col).join(', ')})
             VALUES ('Gift wrap', 'WRAP', 500, ${no}, '[{"description":"VAT","taxRate":20}]')`,
        );
        const pricesOfLines = ['linePrice', 'linePriceWithTax', 'discountedLinePrice', 'proratedUnitPrice'];
        const read = (where: string): Promise<Array<Record<string, unknown>>> =>
            ds().query(
                `SELECT ${[...pricesOfLines, 'charges'].map(p => `${line.col(p)} AS ${line.esc(p)}`).join(', ')}
                 FROM ${line.table} WHERE ${line.join('order')} ${where}`,
            );
        const [{ n }] = await ds().query(
            `SELECT COUNT(*) AS ${line.esc('n')} FROM ${line.table} WHERE ${line.join('order')} IS NULL`,
        );
        const inserted = Number(n);
        expect(inserted).toBeGreaterThanOrEqual(copies);
        await withQueryRunner(async qr => {
            expect(await previewOrderPricingUpgrade(qr)).toMatchObject({
                detachedOrderLines: inserted,
                detachedSurcharges: 1,
            });
        });

        const files = await generate('v4-upgrade-detached-lines');
        const log = vi.spyOn(console, 'log');
        try {
            expect((await runMigrations(files)).length).toBe(3);
            expect(log.mock.calls.flat().join('\n')).toMatch(
                new RegExp(`rows of no order \\(${inserted} order lines, \\d+ shipping lines, 1 surcharges`),
            );
        } finally {
            log.mockRestore();
        }

        const [detached, ofOrder] = [await read('IS NULL'), await read(`= ${orderId}`)];
        // No row was deleted, and each has the prices of the line it is a copy of
        expect(detached.length).toBe(inserted);
        const distinct = (rows: Array<Record<string, unknown>>) =>
            [...new Set(rows.map(r => JSON.stringify(r)))].sort((a, b) => a.localeCompare(b));
        expect(distinct(detached)).toEqual(distinct(ofOrder));
        expect(Number(detached[0].linePrice)).toBeGreaterThan(0);
        const [wrap] = await ds().query(
            `SELECT ${surcharge.col('price')} AS ${line.esc('price')}, ${surcharge.col('priceWithTax')} AS ${line.esc('gross')}, ${surcharge.col('type')} AS ${line.esc('type')}
             FROM ${surcharge.table} WHERE ${surcharge.join('order')} IS NULL`,
        );
        expect({ ...wrap, price: Number(wrap.price), gross: Number(wrap.gross) }).toEqual({
            price: 500,
            gross: 600,
            type: 'surcharge',
        });
    });

    it('names the rows without prices when the constraints migration runs before they are filled', async () => {
        const [orderId] = await placeOrders();
        await toV3Shape();
        const [schemaFile, backfillFile, constraintsFile] = await generate('v4-upgrade-late-line');
        await runMigrations([schemaFile, backfillFile]);
        // As a v3 server that still runs leaves it
        const line = metadataOf('OrderLine');
        const esc = (name: string) => ds().driver.escape(name);
        const table = line.tablePath.split('.').map(esc).join('.');
        const order = esc(line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName);
        const price = esc(ds().namingStrategy.columnName('linePrice', undefined, []));
        await ds().query(`UPDATE ${table} SET ${price} = NULL, ${order} = NULL WHERE ${order} = ${orderId}`);

        await expect(runMigrations([constraintsFile])).rejects.toThrow(
            /order_line.*have no v4 prices.*backfillOrderPricingSnapshot\(\)/,
        );
        await withQueryRunner(qr => backfillOrderPricingSnapshot(qr));
        expect((await runMigrations([constraintsFile])).length).toBe(1);
    });

    // An action that raises the price breaks no v3 order, and every pricing run of v4
    it('says which rules of the snapshot the stored orders break, with some of the orders', async () => {
        const [orderId] = await placeOrders();
        await toV3Shape();
        const line = metadataOf('OrderLine');
        const esc = (name: string) => ds().driver.escape(name);
        const table = line.tablePath.split('.').map(esc).join('.');
        const order = esc(line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName);
        await ds().query(
            `UPDATE ${table} SET ${esc('adjustments')} =
             '[{"adjustmentSource":"PROMOTION:1","type":"PROMOTION","description":"Fee","amount":250}]'
             WHERE ${order} = ${orderId}`,
        );
        const files = await generate('v4-upgrade-violations');
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            await runMigrations(files);
            const message = warn.mock.calls.map(([m]) => m).find(m => m.includes('I3'));
            expect(message).toMatch(/1 order\(s\).*stored as v3 priced them/);
            expect(message).toMatch(
                new RegExp(`I3 OrderLine: \\d+, in the orders ${orderId}\\. A promotion`),
            );
        } finally {
            warn.mockRestore();
        }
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

    // Databases that real Vendure 3 releases from npm wrote (tools/e2e/v3-fixtures), rather than a
    // v4 database made to look like v3. Their Channels, roles, orders and stock are what the
    // release wrote, so the upgrade meets the shapes that a v3 install has. 3.8 runs on every
    // database; 3.7 and 3.9 on SQLite and Postgres, to keep the MySQL and MariaDB jobs short.
    const fixtureMinors = isSqlite || isPostgres ? ['3.7', '3.8', '3.9'] : ['3.8'];

    describe.each(fixtureMinors)('a database that Vendure %s wrote', minor => {
        const name = `v${minor.replace('.', '-')}-fixture`;
        let fixture: OpenedV3Fixture;
        let files: string[];

        beforeAll(async () => {
            fixture = await openV3Fixture(minor, ds(), {
                name: `order_pricing_upgrade_v${minor.replace('.', '_')}`,
                sqliteDir: migrationsDir,
            });
            files = await generate(name, fixture.source);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await fixture?.close();
        });

        it('generates the upgrade migrations', async () => {
            // v3 wrote its Postgres date columns as `timestamp`, in the session timezone of the
            // fixture (not UTC), so they are converted first
            // The upgrade of the v3 Channels is split into files which can each be run again
            const names = files.map(f => path.basename(f).replace(/^\d+-/, ''));
            expect(names).toEqual([
                ...(isPostgres ? [`${name}-timestamptz.ts`] : []),
                `${name}-1-prepare.ts`,
                `${name}-2-schema.ts`,
                `${name}-3-data.ts`,
                `${name}-4-deferred-schema.ts`,
                `${name}-order-pricing-backfill.ts`,
                `${name}-order-pricing-constraints.ts`,
            ]);
            const read = (file: string) => fs.readFile(files[names.indexOf(file)], 'utf-8');
            expect(await read(`${name}-1-prepare.ts`)).toContain(
                'await prepareChannelsMigration(queryRunner);',
            );
            expect(await read(`${name}-3-data.ts`)).toContain('await migrateChannelsFromV3(queryRunner, {');
            expect(await read(`${name}-4-deferred-schema.ts`)).toContain(
                'await removeLegacyChannelTables(queryRunner);',
            );
        });

        // The marketplace Channels of the fixture have the shape that the Seller detection reads,
        // and a Seller whose products are in other Channels too stays a Store unless the
        // `sellerChannels` option (`sellerChannels` in vendure-v4-upgrade.json) makes it a Seller.
        // A seed change that breaks a shape fails here.
        it('detects the kind of each Channel, and takes the sellerChannels override', async () => {
            const queryRunner = fixture.source.createQueryRunner();
            try {
                const detected = await detectSellerChannels(queryRunner);
                expect(Object.fromEntries(detected.map(c => [c.code, c.detectedKind]))).toEqual(
                    Object.fromEntries(
                        fixture.manifest.channels.filter(c => c.sellerKind).map(c => [c.code, c.sellerKind]),
                    ),
                );
                expect(detected.find(c => c.code === 'carols-crafts')?.signals).toMatchObject({
                    ownSeller: true,
                    twoChannelShape: false,
                });

                const overridden = await detectSellerChannels(queryRunner, {
                    sellerChannels: { 'carols-crafts': 'seller' },
                });
                expect(overridden.find(c => c.code === 'carols-crafts')).toMatchObject({
                    kind: 'seller',
                    detectedKind: 'store',
                });
                expect(overridden.filter(c => c.kind !== c.detectedKind).map(c => c.code)).toEqual([
                    'carols-crafts',
                ]);
            } finally {
                await queryRunner.release();
            }
        });

        // Every partly cancelled line of the fixture was cancelled on the release that wrote it, so
        // none is from before the 3.8 rescale. On Postgres the two dates that the 3.8 cutoff compares
        // are in two timezones: v3 wrote `order.pricingUpdatedAt` in the timezone of its process (UTC)
        // and `history_entry.createdAt` in the session timezone of the fixture (America/New_York).
        it('finds no line cancelled before 3.8, in the preview and in the generated migration', async () => {
            const backfill = files.find(f => f.endsWith('-order-pricing-backfill.ts'))!;
            expect(await fs.readFile(backfill, 'utf-8')).not.toContain('partly cancelled before Vendure 3.8');
            const queryRunner = fixture.source.createQueryRunner();
            try {
                expect((await previewOrderPricingUpgrade(queryRunner)).v38).toEqual({
                    ran: minor !== '3.7',
                    rescaledLines: 0,
                });
                expect(await findV38RescaledLines(queryRunner)).toEqual({ ran: minor !== '3.7', lines: 0 });
            } finally {
                await queryRunner.release();
            }
        });

        // A v3 server and database in other timezones: the dates are moved to the wall-clock times
        // that they would have written, and the migration runs in the same zones, as its timestamptz
        // conversion assumes. A cancellation before the first pricing run is still found.
        if (isPostgres && minor !== '3.7') {
            it.each([
                { processTimezone: 'Europe/Berlin', databaseTimezone: 'Asia/Tokyo' },
                { processTimezone: 'America/Los_Angeles', databaseTimezone: 'UTC' },
                { processTimezone: 'Asia/Kolkata', databaseTimezone: 'Europe/Berlin' },
            ])(
                'reads the 3.8 cutoff in the timezones that wrote it ($processTimezone, $databaseTimezone)',
                async ({ processTimezone, databaseTimezone }) => {
                    const previousTimezone = process.env.TZ;
                    const queryRunner = fixture.source.createQueryRunner();
                    await queryRunner.startTransaction();
                    const count = async () => ({
                        preview: (await previewOrderPricingUpgrade(queryRunner)).v38.rescaledLines,
                        migration: (await findV38RescaledLines(queryRunner)).lines,
                    });
                    try {
                        const sessionTimezone = fixture.manifest.timezone!;
                        await queryRunner.query(
                            `UPDATE "order" SET "pricingUpdatedAt" = ("pricingUpdatedAt" AT TIME ZONE 'UTC') AT TIME ZONE $1`,
                            [processTimezone],
                        );
                        await queryRunner.query(
                            `UPDATE "history_entry" SET "createdAt" = ("createdAt" AT TIME ZONE $1) AT TIME ZONE $2`,
                            [sessionTimezone, databaseTimezone],
                        );
                        await queryRunner.query(`SELECT set_config('timezone', $1, true)`, [
                            databaseTimezone,
                        ]);
                        process.env.TZ = processTimezone;

                        expect(await count()).toEqual({ preview: 0, migration: 0 });

                        // Priced first a day later: the cancellations are now from before 3.8
                        await queryRunner.query(
                            `UPDATE "order" SET "pricingUpdatedAt" = "pricingUpdatedAt" + interval '1 day'`,
                        );
                        // The one partly cancelled line with an item promotion
                        expect(await count()).toEqual({ preview: 1, migration: 1 });
                    } finally {
                        if (previousTimezone === undefined) {
                            delete process.env.TZ;
                        } else {
                            process.env.TZ = previousTimezone;
                        }
                        await queryRunner.rollbackTransaction();
                        await queryRunner.release();
                    }
                },
            );
        }

        // On MariaDB with TypeORM v0.3, the migrations take longer than the default test timeout.
        it(
            'runs them',
            async () => {
                expect((await runMigrations(files, fixture.source)).length).toBe(files.length);
            },
            V3_FIXTURE_BUILD_TIMEOUT_MS,
        );

        // No v3 release has `channel.taxCountryCode`. A v3 Channel's tax-inclusive prices include
        // the rate of its default tax Zone, which a Market without a tax country keeps.
        it('gives the Markets no tax country, as no v3 Channel had one', async () => {
            const markets = await fixture.source.getRepository(Market).find();
            expect(markets.length).toBeGreaterThan(0);
            expect(markets.map(m => m.taxCountryCode)).toEqual(markets.map(() => null));
        });

        it('keeps the prices of every order', async () => {
            // v3 counted the surcharges, such as the platform fee of a seller Order, in the
            // subtotal. v4 keeps them in surchargeTotal.
            const orders = await fixture.source.getRepository(Order).find({ order: { id: 'ASC' } });
            expect(
                orders.map(o => ({
                    code: o.code,
                    subTotal: o.subTotal + o.surchargeTotal,
                    subTotalWithTax: o.subTotalWithTax + o.surchargeTotalWithTax,
                    shipping: o.shipping,
                    shippingWithTax: o.shippingWithTax,
                    total: o.total,
                    totalWithTax: o.totalWithTax,
                })),
            ).toEqual(fixture.manifest.orders.map(o => ({ code: o.code, ...o.totals })));
        });

        // On SQLite, the recreated tables kept the v3 unique constraint of `facet.code` (a
        // TypeORM bug, see withoutStaleSqliteUniqueConstraints()), so every later generate
        // rebuilt `facet`.
        it('leaves a schema that matches the entities', async () => {
            expect(
                await writeMigrationFiles(fixture.source, {
                    name: 'nothing',
                    outputDir: path.join(migrationsDir, `${name}-none`),
                }),
            ).toBeUndefined();
        });
    });
});
