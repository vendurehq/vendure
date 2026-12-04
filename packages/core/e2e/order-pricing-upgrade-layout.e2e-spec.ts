/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from '@vendure/core';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { writeMigrationFiles } from '@vendure/core/dist/migrate';
import { V3_MIGRATION_ROUNDING } from '@vendure/core/dist/migration-utils/v4_0_order_pricing_backfill_order';
import { V4_UPGRADE_LAYOUT_1_COLUMNS } from '@vendure/core/dist/migration-utils/v4_0_upgrade_layout';
import fs from 'fs-extra';
import path from 'path';
import { EntityMetadata, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';
import { describe, expect, it } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';

const PLUGIN_INDEX = 'IDX_v4_order_line_pricing_key';
const PLUGIN_TABLES = ['v4_staged_surcharge', 'v4_upgrade_state'];
/** What the plugin's fill writes, so the tests can tell its orders from the backfill's. */
const FILLED_META = { source: 'v4-upgrade-plugin' };

// OSS-1835: a 3.x database that @vendure/v4-upgrade-plugin prepared (its layout 1) goes to
// v4 with the generated migration. The orders the plugin filled keep their staged prices; the
// others, and those that changed after the fill, are converted by the backfill. The result is the
// same as the upgrade without the plugin.
describe('Order pricing upgrade from v3 with the v4 upgrade plugin', () => {
    const {
        ds,
        migrationsDir,
        metadataOf,
        placeOrders,
        toV3Shape,
        runMigrations,
        generate,
        pricesOf,
        withQueryRunner,
    } = setUpOrderPricingUpgradeTests('order-pricing-upgrade-layout', testConfig());

    const metadataOfLayout = (entity: string): EntityMetadata =>
        metadataOf(entity === 'OrderLineReference' ? 'CancellationLine' : entity);
    const esc = (name: string) => ds().driver.escape(name);
    const tableName = (metadata: EntityMetadata) =>
        metadata.tablePath
            .split('.')
            .map(part => esc(part))
            .join('.');

    /** The values of the layout's v4 columns of every row of the orders, by table and row ID. */
    async function v4ValuesOf(orderIds: string[]) {
        const byTable = new Map<EntityMetadata, Map<string, Record<string, unknown>>>();
        for (const c of V4_UPGRADE_LAYOUT_1_COLUMNS) {
            const metadata = metadataOfLayout(c.entity);
            if (byTable.has(metadata)) {
                continue;
            }
            // A dropped staging column has no v4 column to compare.
            const own = V4_UPGRADE_LAYOUT_1_COLUMNS.filter(
                o => metadataOfLayout(o.entity) === metadata && !o.dropped,
            );
            const select = own
                .map(o => {
                    const name = metadata.findColumnWithPropertyName(o.v4Name)!.databaseName;
                    return `${esc(name)} AS ${esc(o.propertyName)}`;
                })
                .join(', ');
            const orderColumn =
                metadata === metadataOf('Order')
                    ? 'id'
                    : metadata === metadataOf('CancellationLine')
                      ? null
                      : metadata.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName;
            const where =
                orderColumn === null
                    ? `${esc('discriminator')} = 'CancellationLine'`
                    : `${esc(orderColumn)} IN (${orderIds.join(', ')})`;
            const rows: any[] = await ds().query(
                `SELECT ${esc('id')} AS ${esc('id')}, ${select} FROM ${tableName(metadata)} WHERE ${where}`,
            );
            byTable.set(metadata, new Map(rows.map(({ id, ...values }) => [String(id), values])));
        }
        return byTable;
    }

    /** Adds layout 1 of the plugin to the v3 database, as its 3.x migration does. */
    async function applyLayout1(qr: QueryRunner, { only }: { only?: 'tables' } = {}) {
        if (!only) {
            for (const c of V4_UPGRADE_LAYOUT_1_COLUMNS) {
                const metadata = metadataOfLayout(c.entity);
                const { entity, v4Name } = c.dropped?.definedAs ?? c;
                const v4Column = metadataOfLayout(entity).findColumnWithPropertyName(v4Name)!;
                const options = TableUtils.createTableColumnOptions(v4Column, ds().driver);
                await qr.addColumn(
                    metadata.tablePath,
                    new TableColumn({
                        ...options,
                        name: c.propertyName,
                        isNullable: true,
                        default: undefined,
                        isUnique: false,
                    }),
                );
            }
            const line = metadataOf('OrderLine');
            await qr.createIndex(
                line.tablePath,
                new TableIndex({
                    name: PLUGIN_INDEX,
                    columnNames: [
                        line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName,
                        'v4PricingKey',
                    ],
                    isUnique: true,
                }),
            );
        }
        const surcharge = metadataOf('Surcharge');
        const surchargeTable = (await qr.getTable(surcharge.tablePath))!;
        const copied = [
            'id',
            'createdAt',
            'updatedAt',
            'description',
            'sku',
            'listPrice',
            'listPriceIncludesTax',
            'taxLines',
        ];
        await qr.createTable(
            new Table({
                name: 'v4_staged_surcharge',
                columns: [
                    ...surchargeTable.columns.filter(c => copied.includes(c.name)).map(c => c.clone()),
                    ...['orderId', 'price', 'priceWithTax'].map(name => {
                        const column =
                            surcharge.findColumnWithPropertyName(name === 'orderId' ? 'order' : name) ??
                            surcharge.findRelationWithPropertyPath('order')!.joinColumns[0];
                        return new TableColumn({
                            ...TableUtils.createTableColumnOptions(column, ds().driver),
                            name,
                            isPrimary: false,
                            isGenerated: false,
                            isNullable: false,
                            default: undefined,
                        });
                    }),
                    // As the plugin's V4StagedSurcharge entity declares them
                    new TableColumn({ name: 'type', type: 'varchar', length: '255' }),
                    new TableColumn({ name: 'source', type: 'varchar', length: '255', isNullable: true }),
                ],
            }),
        );
        await qr.createTable(
            new Table({
                name: 'v4_upgrade_state',
                columns: [
                    { name: 'key', type: 'varchar', length: '255', isPrimary: true },
                    { name: 'value', type: 'text', isNullable: true },
                    // As the plugin's V4UpgradeState entity declares it (an UpdateDateColumn)
                    ds().options.type === 'postgres'
                        ? { name: 'updatedAt', type: 'timestamptz', default: 'now()' }
                        : ds().options.type === 'sqljs'
                          ? { name: 'updatedAt', type: 'datetime', default: "(datetime('now'))" }
                          : {
                                name: 'updatedAt',
                                type: 'datetime',
                                precision: 6,
                                default: 'CURRENT_TIMESTAMP(6)',
                            },
                ],
            }),
        );
    }

    /** Fills the staging columns of the orders with their v4 values, as the plugin would. */
    async function fill(qr: QueryRunner, values: Awaited<ReturnType<typeof v4ValuesOf>>, orderIds: string[]) {
        const order = metadataOf('Order');
        for (const [metadata, rows] of values) {
            for (const [id, row] of rows) {
                const own =
                    metadata === order ? orderIds.includes(id) : await belongsTo(qr, metadata, id, orderIds);
                if (!own) {
                    continue;
                }
                const entries = Object.entries(row).map(([property, value]) =>
                    metadata === order && property === 'v4PricingMeta'
                        ? [property, JSON.stringify(FILLED_META)]
                        : [property, value],
                );
                const params = entries.map(([, value]) => value);
                const set = entries
                    .map(
                        ([property], i) =>
                            `${esc(property as string)} = ${ds().driver.createParameter('p', i)}`,
                    )
                    .join(', ');
                await qr.query(
                    `UPDATE ${tableName(metadata)} SET ${set} WHERE ${esc('id')} = ${ds().driver.createParameter('p', params.length)}`,
                    [...params, id],
                );
            }
        }
    }

    async function belongsTo(qr: QueryRunner, metadata: EntityMetadata, id: string, orderIds: string[]) {
        const line = metadataOf('OrderLine');
        const lineOrder = line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName;
        const orderColumn = metadata.findRelationWithPropertyPath('order')?.joinColumns[0].databaseName;
        // A CancellationLine belongs to the order of its line
        const [row] = orderColumn
            ? await qr.query(
                  `SELECT ${esc(orderColumn)} AS ${esc('order')} FROM ${tableName(metadata)} WHERE ${esc('id')} = ${id}`,
              )
            : await qr.query(
                  `SELECT l.${esc(lineOrder)} AS ${esc('order')} FROM ${tableName(metadata)} r
                   INNER JOIN ${tableName(line)} l ON l.${esc('id')} = r.${esc('orderLineId')}
                   WHERE r.${esc('id')} = ${id}`,
              );
        return !!row && orderIds.includes(String(row.order));
    }

    /**
     * Gives the v3 columns that a staging column replaces stale values, which the layout
     * migration must overwrite with the staged ones.
     */
    async function makeV3ColumnsStale(qr: QueryRunner, orderIds: string[]) {
        const p = (i: number) => ds().driver.createParameter('p', i);
        const order = metadataOf('Order');
        await qr.query(
            `UPDATE ${tableName(order)} SET ${['subTotal', 'subTotalWithTax', 'shipping', 'shippingWithTax']
                .map(c => `${esc(c)} = 1`)
                .join(', ')} WHERE ${esc('id')} IN (${orderIds.join(', ')})`,
        );
        for (const entity of ['OrderLine', 'ShippingLine']) {
            const metadata = metadataOf(entity);
            const orderColumn = metadata.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName;
            await qr.query(
                `UPDATE ${tableName(metadata)} SET ${esc('adjustments')} = ${p(0)}, ${esc('taxLines')} = ${p(1)}
                 WHERE ${esc(orderColumn)} IN (${orderIds.join(', ')})`,
                ['[{"amount":1}]', '[]'],
            );
        }
    }

    /** Records the plugin's high-water mark, as its fill does, and returns it. */
    async function setHighWaterMark(qr: QueryRunner): Promise<Date> {
        const mark = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
        await qr.query(
            `INSERT INTO ${esc('v4_upgrade_state')} (${esc('key')}, ${esc('value')}) VALUES ('orderPricingBackfill', ${ds().driver.createParameter('p', 0)})`,
            [JSON.stringify({ highWaterMark: mark.toISOString().replace(/\.\d{3}Z$/, 'Z') })],
        );
        return mark;
    }

    /** The `source` of the staged surcharges that were copied to the orders. */
    async function stagedSourcesOf(orderIds: string[]) {
        const rows = await ds()
            .getRepository('Surcharge')
            .find({ where: { sku: V3_MIGRATION_ROUNDING }, relations: { order: true } });
        return rows
            .filter((sc: any) => orderIds.includes(String(sc.order.id)))
            .map((sc: any) => [String(sc.order.id), sc.source])
            .sort((a, b) => String(a).localeCompare(String(b)));
    }

    /** A date as the driver stores it, for raw queries (SQLite stores text). */
    const dateValue = (date: Date) =>
        ds().driver.preparePersistentValue(date, metadataOf('Order').updateDateColumn!);

    async function stageSurcharge(qr: QueryRunner, orderId: string, source: string | null) {
        const now = dateValue(new Date());
        const p = (i: number) => ds().driver.createParameter('p', i);
        const columns = [
            'createdAt',
            'updatedAt',
            'orderId',
            'description',
            'sku',
            'listPrice',
            'listPriceIncludesTax',
            'taxLines',
            'type',
            'source',
            'price',
            'priceWithTax',
        ];
        await qr.query(
            `INSERT INTO ${esc('v4_staged_surcharge')} (${columns.map(esc).join(', ')}) VALUES (${columns.map((_, i) => p(i)).join(', ')})`,
            [
                now,
                now,
                orderId,
                'Rounding',
                V3_MIGRATION_ROUNDING,
                0,
                ds().options.type === 'postgres' ? false : 0,
                '[]',
                'rounding',
                source,
                0,
                0,
            ],
        );
    }

    async function setUpdatedAt(qr: QueryRunner, orderId: string, date: Date) {
        await qr.query(
            `UPDATE ${tableName(metadataOf('Order'))} SET ${esc('updatedAt')} = ${ds().driver.createParameter('p', 0)} WHERE ${esc('id')} = ${orderId}`,
            [dateValue(date)],
        );
    }

    async function pricingMetaOf(orderIds: string[]) {
        const rows: any[] = await ds().query(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('pricingMeta')} AS ${esc('meta')} FROM ${tableName(metadataOf('Order'))}
             WHERE ${esc('id')} IN (${orderIds.join(', ')}) ORDER BY ${esc('id')}`,
        );
        return rows.map(r => (typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta)?.source);
    }

    // OSS-1835: some but not all of the plugin's parts: the generator refuses before it writes anything.
    it('refuses to generate the migration of a database with part of layout 1', async () => {
        await placeOrders();
        await toV3Shape();
        await withQueryRunner(qr => applyLayout1(qr, { only: 'tables' }));

        const dir = path.join(migrationsDir, 'partial');
        await expect(writeMigrationFiles(ds(), { name: 'partial', outputDir: dir })).rejects.toThrow(
            /only part of layout 1 of @vendure\/v4-upgrade-plugin: 48 of its parts are missing/,
        );
        expect(await fs.pathExists(dir)).toBe(false);

        // Without the plugin's tables, it upgrades as usual.
        await withQueryRunner(async qr => {
            for (const table of PLUGIN_TABLES) {
                await qr.dropTable(table);
            }
        });
        await runMigrations(await generate('after-partial'));
    });

    // OSS-1835: on 3.9 the plugin filled 2 of 4 orders (one with a cancellation), and a third that
    // changed after its high-water mark. The first run stops at a staged surcharge with an unknown
    // source; after the fix, running the migrations again finishes it, also where the first run
    // left some steps done (MySQL and MariaDB).
    it('keeps the staged prices of the filled orders and converts the others, as a plain upgrade does', async () => {
        const [filled, filledCancelled, changed, unfilledCancelled] = [
            ...(await placeOrders()),
            ...(await placeOrders()),
        ];
        const orderIds = [filled, filledCancelled, changed, unfilledCancelled];
        const stored = await pricesOf(orderIds);
        const values = await v4ValuesOf(orderIds);
        await toV3Shape({ v39: true, keepCancellationLines: true });
        await withQueryRunner(async qr => {
            await applyLayout1(qr);
            await fill(qr, values, [filled, filledCancelled, changed]);
            await makeV3ColumnsStale(qr, [filled, filledCancelled]);
            // The change after the fill: stale staged prices, which the backfill replaces
            await qr.query(
                `UPDATE ${tableName(metadataOf('Order'))} SET ${esc('v4Total')} = 1 WHERE ${esc('id')} = ${changed}`,
            );
            // The first version of the plugin wrote lowercase sources
            await stageSurcharge(qr, filled, 'pricing');
            await stageSurcharge(qr, filled, 'unknown');
            await stageSurcharge(qr, filledCancelled, null);
            await stageSurcharge(qr, changed, 'PRICING');
            const mark = await setHighWaterMark(qr);
            for (const id of [filled, filledCancelled, unfilledCancelled]) {
                await setUpdatedAt(qr, id, new Date(mark.getTime() - 60_000));
            }
            await setUpdatedAt(qr, changed, new Date());
        });

        const files = await generate('v4-upgrade');

        expect(files.map(f => path.basename(f).replace(/^\d+-/, ''))).toEqual([
            'v4-upgrade.ts',
            'v4-upgrade-upgrade-plugin-layout.ts',
            'v4-upgrade-order-pricing-backfill.ts',
            'v4-upgrade-order-pricing-constraints.ts',
        ]);
        expect(await fs.readFile(files[3], 'utf-8')).toContain('await dropV4UpgradeTables(queryRunner);');
        await expect(runMigrations(files)).rejects.toThrow(
            `A staged surcharge of @vendure/v4-upgrade-plugin has a source other than INTENT, PRICING or null: order ${filled} has "unknown".`,
        );
        await withQueryRunner(qr =>
            qr.query(
                `UPDATE ${esc('v4_staged_surcharge')} SET ${esc('source')} = 'INTENT' WHERE ${esc('source')} = 'unknown'`,
            ),
        );
        const ran = await runMigrations(files);
        expect(ran.length).toBe(3);

        const rounding = [V3_MIGRATION_ROUNDING, 0, 0];
        const expected = stored.map((o, i) =>
            i < 2
                ? { ...o, surcharges: [...o.surcharges, ...(i === 0 ? [rounding, rounding] : [rounding])] }
                : o,
        );
        // The staged values replaced the stale v3 ones, and the CancellationLine rows of the filled
        // order got their staged prices.
        expect(await pricesOf(orderIds)).toEqual(expected);
        // The sources are the v4 ones; the changed order's staged surcharge isn't copied.
        expect(await stagedSourcesOf(orderIds)).toEqual(
            [
                [filled, 'INTENT'],
                [filled, 'PRICING'],
                [filledCancelled, null],
            ].sort((a, b) => String(a).localeCompare(String(b))),
        );
        // The filled orders kept their staged values; the others were backfilled.
        expect(await pricingMetaOf(orderIds)).toEqual([
            'v4-upgrade-plugin',
            'v4-upgrade-plugin',
            'v3-backfill',
            'v3-backfill',
        ]);
        await withQueryRunner(async qr => {
            for (const table of PLUGIN_TABLES) {
                expect(await qr.hasTable(table)).toBe(false);
            }
            const line = (await qr.getTable(metadataOf('OrderLine').tablePath))!;
            const v4Index = metadataOf('OrderLine').indices.find(i =>
                i.columns.some(c => c.propertyName === 'pricingKey'),
            )!;
            expect(line.indices.map(i => i.name)).toContain(v4Index.name);
            expect(line.indices.map(i => i.name)).not.toContain(PLUGIN_INDEX);
            for (const c of V4_UPGRADE_LAYOUT_1_COLUMNS) {
                expect(await qr.hasColumn(metadataOfLayout(c.entity).tablePath, c.propertyName)).toBe(false);
            }
        });
        // The schema now matches the entities: there is nothing left to generate.
        expect(
            await writeMigrationFiles(ds(), { name: 'nothing', outputDir: path.join(migrationsDir, 'none') }),
        ).toBeUndefined();
        // Every snapshot column is NOT NULL again where the entity says so.
        const total = (await withQueryRunner(qr =>
            qr.getTable(metadataOf('Order').tablePath),
        ))!.findColumnByName('total')!;
        expect(total.isNullable).toBe(
            V4_ORDER_PRICING_SNAPSHOT_COLUMNS.find(c => c.name === 'total')!.nullable,
        );
    });

    // OSS-1835: without the plugin's high-water mark, nothing shows which filled orders are current.
    it('converts every filled order again when there is no high-water mark', async () => {
        const [filled, unfilled] = await placeOrders();
        const orderIds = [filled, unfilled];
        const stored = await pricesOf(orderIds);
        const values = await v4ValuesOf(orderIds);
        await toV3Shape();
        await withQueryRunner(async qr => {
            await applyLayout1(qr);
            await fill(qr, values, [filled]);
        });

        await runMigrations(await generate('no-mark'));

        expect(await pricesOf(orderIds)).toEqual(stored);
        expect(await pricingMetaOf(orderIds)).toEqual(['v3-backfill', 'v3-backfill']);
    });

    // OSS-1835: on 3.8 a cancelled order has no CancellationLine rows, which the plugin can't add,
    // and a line the plugin didn't fill can't be trusted either. The layout migration resumes a
    // run that stopped between its renames and its drops.
    it('converts again the filled orders with a cancellation from before 3.9, or a row it did not fill', async () => {
        const [filled, filledCancelled, unfilledLine] = [...(await placeOrders()), ...(await placeOrders())];
        const orderIds = [filled, filledCancelled, unfilledLine];
        const stored = await pricesOf(orderIds);
        const values = await v4ValuesOf(orderIds);
        await toV3Shape();
        await withQueryRunner(async qr => {
            await applyLayout1(qr);
            await fill(qr, values, orderIds);
            const line = metadataOf('OrderLine');
            const orderColumn = line.findRelationWithPropertyPath('order')!.joinColumns[0].databaseName;
            await qr.query(
                `UPDATE ${tableName(line)} SET ${esc('v4LinePrice')} = NULL WHERE ${esc(orderColumn)} = ${unfilledLine}`,
            );
            await makeV3ColumnsStale(qr, [filled]);
            const mark = await setHighWaterMark(qr);
            for (const id of orderIds) {
                await setUpdatedAt(qr, id, new Date(mark.getTime() - 60_000));
            }
        });

        const files = await generate('untrusted');
        await runMigrations(files.slice(0, 1));
        // A first run of the layout migration that stopped partway: two columns renamed, and one
        // replaced v3 column copied for the trusted order, with its staging column dropped.
        await withQueryRunner(async qr => {
            const order = tableName(metadataOf('Order'));
            await qr.query(
                `ALTER TABLE ${tableName(metadataOf('OrderLine'))} RENAME COLUMN ${esc('v4LinePrice')} TO ${esc('linePrice')}`,
            );
            await qr.query(
                `ALTER TABLE ${order} RENAME COLUMN ${esc('v4PricingMeta')} TO ${esc('pricingMeta')}`,
            );
            await qr.query(
                // Keeping `updatedAt`, which MySQL would otherwise set to now
                `UPDATE ${order} SET ${esc('subTotal')} = ${esc('v4SubTotal')}, ${esc('updatedAt')} = ${esc('updatedAt')}
                 WHERE ${esc('id')} = ${filled}`,
            );
            await qr.query(`ALTER TABLE ${order} DROP COLUMN ${esc('v4SubTotal')}`);
        });
        await runMigrations(files);

        expect(await pricesOf(orderIds)).toEqual(stored);
        expect(await pricingMetaOf(orderIds)).toEqual(['v4-upgrade-plugin', 'v3-backfill', 'v3-backfill']);
    });

    /**
     * A database that 3.9 and the plugin's pre-backfill wrote (a SQLite file, with a JSON file of
     * its order IDs next to it). It isn't in the repo, so this test runs only when it's given.
     */
    const fixture = process.env.V4_UPGRADE_LAYOUT_FIXTURE;

    /** A copy of the fixture, opened with the app's entities, as `vendure migrate` opens it. */
    async function openFixtureCopy(name: string) {
        const location = path.join(migrationsDir, `${name}.sqlite`);
        await fs.copy(fixture!, location);
        return initializeDataSource({
            ...(ds().options as any),
            location,
            autoSave: true,
            synchronize: false,
            migrationsRun: false,
            migrations: [],
        });
    }

    /** The SQL of a migration generated now, without its class name. */
    async function leftToGenerate(source: Awaited<ReturnType<typeof openFixtureCopy>>, name: string) {
        const file = await writeMigrationFiles(source, { name, outputDir: path.join(migrationsDir, name) });
        if (!file) {
            return [];
        }
        return (await fs.readFile(file, 'utf-8'))
            .split('\n')
            .filter(line => line.includes('queryRunner.query('));
    }

    // OSS-1835: parity on a real 3.9 database that the plugin pre-backfilled, with 2 orders changed
    // after the mark and 2 left for v4. Run with V4_UPGRADE_LAYOUT_FIXTURE=/path/to/x.sqlite.
    it.skipIf(!fixture || (process.env.DB ?? 'sqljs') !== 'sqljs')(
        'upgrades a database the 3.9 pre-backfill filled to the same prices as a plain upgrade',
        async () => {
            const info = await fs.readJson(fixture!.replace(/\.sqlite$/, '.json'));
            const orderIds = Object.values<string>(info.orders).sort((a, b) => +a - +b);
            const withLayout = await openFixtureCopy('fixture-layout');
            const plain = await openFixtureCopy('fixture-plain');
            try {
                // The plain upgrade's database: the same data without the plugin's layout.
                const qr = plain.createQueryRunner();
                await qr.beforeMigration();
                try {
                    const line = metadataOf('OrderLine');
                    await qr.dropIndex(line.tablePath, PLUGIN_INDEX);
                    const byTable = new Map<string, string[]>();
                    for (const c of V4_UPGRADE_LAYOUT_1_COLUMNS) {
                        const tablePath = metadataOfLayout(c.entity).tablePath;
                        byTable.set(tablePath, [...(byTable.get(tablePath) ?? []), c.propertyName]);
                    }
                    for (const [tablePath, columns] of byTable) {
                        await qr.dropColumns(tablePath, columns);
                    }
                    for (const table of PLUGIN_TABLES) {
                        await qr.dropTable(table);
                    }
                } finally {
                    await qr.afterMigration();
                    await qr.release();
                }

                const layoutFiles = await generate('fixture-layout', withLayout);
                expect(layoutFiles.map(f => path.basename(f).replace(/^\d+-/, ''))).toEqual([
                    'fixture-layout.ts',
                    'fixture-layout-upgrade-plugin-layout.ts',
                    'fixture-layout-order-pricing-backfill.ts',
                    'fixture-layout-order-pricing-constraints.ts',
                ]);
                await runMigrations(layoutFiles, withLayout);
                await runMigrations(await generate('fixture-plain', plain), plain);

                expect(orderIds.length).toBe(8);
                expect(await pricesOf(orderIds, withLayout)).toEqual(await pricesOf(orderIds, plain));
                const layoutQr = withLayout.createQueryRunner();
                try {
                    for (const table of PLUGIN_TABLES) {
                        expect(await layoutQr.hasTable(table)).toBe(false);
                    }
                } finally {
                    await layoutQr.release();
                }
                // What is left to generate is the same as after the plain upgrade: the plugin's
                // layout leaves nothing behind.
                expect(await leftToGenerate(withLayout, 'fixture-layout-left')).toEqual(
                    await leftToGenerate(plain, 'fixture-plain-left'),
                );
            } finally {
                await withLayout.destroy();
                await plain.destroy();
            }
        },
    );
});
