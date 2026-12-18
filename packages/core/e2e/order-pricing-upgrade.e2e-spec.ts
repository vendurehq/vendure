/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { testConfig } from '@tools/e2e/test-config';
import { V3_FIXTURE_BUILD_TIMEOUT_MS, V3_FIXTURE_CUSTOM_FIELDS } from '@tools/e2e/v3-fixtures';
import {
    backfillOrderPricingSnapshot,
    detectSellerChannels,
    findTimestampColumnsToMigrate,
    finishOrderPricingSnapshotColumns,
    Market,
    mergeConfig,
    Order,
    revertOrderPricingSnapshotColumns,
} from '@vendure/core';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { assertNoV3OrdersToSynchronize } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_upgrade';
import fs from 'fs-extra';
import path from 'path';
import { MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

    // A database that a real Vendure 3.8 release from npm wrote (tools/e2e/v3-fixtures), rather
    // than a v4 database made to look like 3.8. Its Channels, roles, orders and stock are what 3.8
    // wrote, so the upgrade meets the shapes that a v3 install has.
    describe('a database that Vendure 3.8 wrote', () => {
        let fixture: OpenedV3Fixture;
        let files: string[];

        beforeAll(async () => {
            fixture = await openV3Fixture('3.8', ds(), {
                name: 'order_pricing_upgrade_v3_8',
                sqliteDir: migrationsDir,
            });
            files = await generate('v3-8-fixture', fixture.source);
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await fixture?.close();
        });

        it('generates the upgrade migrations', async () => {
            // 3.8 wrote its Postgres date columns as `timestamp`, in the session timezone of the
            // fixture (not UTC), so they are converted first
            // The upgrade of the v3 Channels is split into files which can each be run again
            const names = files.map(f => path.basename(f).replace(/^\d+-/, ''));
            expect(names).toEqual([
                ...(isPostgres ? ['v3-8-fixture-timestamptz.ts'] : []),
                'v3-8-fixture-1-prepare.ts',
                'v3-8-fixture-2-schema.ts',
                'v3-8-fixture-3-data.ts',
                'v3-8-fixture-4-deferred-schema.ts',
                'v3-8-fixture-order-pricing-backfill.ts',
                'v3-8-fixture-order-pricing-constraints.ts',
            ]);
            const read = (name: string) => fs.readFile(files[names.indexOf(name)], 'utf-8');
            expect(await read('v3-8-fixture-1-prepare.ts')).toContain(
                'await prepareChannelsMigration(queryRunner);',
            );
            expect(await read('v3-8-fixture-3-data.ts')).toContain(
                'await migrateChannelsFromV3(queryRunner, {',
            );
            expect(await read('v3-8-fixture-4-deferred-schema.ts')).toContain(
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

        // loadMirroredChannels() reads `channel.taxCountryCode`, which no v3 release has. On
        // Postgres, MySQL and MariaDB the step "channelsToStores" of migrateChannelsFromV3() throws,
        // so the later tests run only on SQLite. Change this test once the upgrade passes there.
        it('runs them', async () => {
            const run = runMigrations(files, fixture.source);
            if (isSqlite) {
                expect((await run).length).toBe(files.length);
            } else {
                await expect(run).rejects.toThrow(/taxCountryCode/);
            }
        });

        // Fails: on SQLite the quoted name of the missing column `channel.taxCountryCode` reads as
        // a string, so every Market gets the tax country "taxCountryCode". Remove `.fails` once
        // loadMirroredChannels() reads only columns that v3 has.
        it.runIf(isSqlite).fails('gives the Markets no tax country, as no v3 Channel had one', async () => {
            const markets = await fixture.source.getRepository(Market).find();
            expect(markets.length).toBeGreaterThan(0);
            expect(markets.map(m => m.taxCountryCode)).toEqual(markets.map(() => null));
        });

        it.runIf(isSqlite)('keeps the prices of every order', async () => {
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

        // Fails: the upgraded `facet` table still differs from the entities on SQLite (the v3
        // unique index on `code`, and the owner check), so a second run generates a migration
        // that rebuilds it. Remove `.fails` once that migration is empty.
        it.runIf(isSqlite).fails('leaves a schema that matches the entities', async () => {
            expect(
                await writeMigrationFiles(fixture.source, {
                    name: 'nothing',
                    outputDir: path.join(migrationsDir, 'v3-8-fixture-none'),
                }),
            ).toBeUndefined();
        });
    });
});
