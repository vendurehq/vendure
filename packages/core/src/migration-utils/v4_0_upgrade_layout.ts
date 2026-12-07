import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { DataSource, EntityMetadata, QueryRunner } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

import { markChangedOrders, readUpgradeState, upgradeTablePath } from './v4_0_order_pricing_backfill';
import { BackfillTables } from './v4_0_order_pricing_backfill_tables';
import { temporaryColumn, withTemporaryColumns } from './v4_0_order_pricing_v39_columns';

// The v4 migration of a database that `@vendure/v4-upgrade-plugin` prepared on 3.x (Linear
// OSS-1835). The plugin adds the v4 order pricing columns under staging names ("layout 1"),
// and may fill them ahead of the upgrade. The generated schema migration keeps them (see
// withV4UpgradeLayoutNames), then applyV4UpgradeLayout() gives them their v4 names, before the
// backfill converts the orders that are left.

/** The core entity whose table holds a staging column, as the plugin names it. */
type LayoutEntity = 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'OrderLineReference';

/** A staging column of the plugin's layout. */
export interface V4UpgradeLayoutColumn {
    entity: LayoutEntity;
    /** The property name in the plugin, from which the naming strategy makes the column name. */
    propertyName: string;
    /** The v4 property that the column becomes. */
    v4Name: string;
    /** 3.x has a column named `v4Name` on the same table, which still holds v3 values. */
    replacesV3Column: boolean;
    /**
     * v4 has no `v4Name` column: the staging column is dropped. Its definition is that of the
     * `definedAs` column.
     */
    dropped?: { definedAs: { entity: LayoutEntity; v4Name: string } };
}

/** The plugin's unique index on the order and the staging `pricingKey`. */
export const V4_UPGRADE_LAYOUT_INDEX = 'IDX_v4_order_line_pricing_key';
/** The plugin's tables. */
export const V4_UPGRADE_LAYOUT_TABLES = ['v4_staged_surcharge', 'v4_upgrade_state'] as const;

const columns = (
    entity: LayoutEntity,
    v4Names: string[],
    replacesV3Column = false,
): V4UpgradeLayoutColumn[] =>
    v4Names.map(v4Name => ({
        entity,
        propertyName: 'v4' + v4Name[0].toUpperCase() + v4Name.slice(1),
        v4Name,
        replacesV3Column,
    }));

/**
 * Layout 1 of `@vendure/v4-upgrade-plugin`. Published layouts never change. Core can't import the plugin,
 * which depends on it, so this is a copy; `v4_0_upgrade_layout.spec.ts` pins it, with the index and
 * the table names, so that a change to it is deliberate.
 */
export const V4_UPGRADE_LAYOUT_1_COLUMNS: readonly V4UpgradeLayoutColumn[] = [
    ...columns('OrderLine', [
        'linePrice',
        'linePriceWithTax',
        'discountedLinePrice',
        'discountedLinePriceWithTax',
        'proratedLinePrice',
        'proratedLinePriceWithTax',
        'unitPrice',
        'unitPriceWithTax',
        'discountedUnitPrice',
        'discountedUnitPriceWithTax',
        'proratedUnitPrice',
        'proratedUnitPriceWithTax',
        'unitPriceChangeSinceAdded',
        'unitPriceWithTaxChangeSinceAdded',
        'charges',
        'pricingKey',
    ]),
    ...columns('OrderLine', ['adjustments', 'taxLines'], true),
    ...columns('ShippingLine', ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax']),
    {
        ...columns('ShippingLine', ['charges'])[0],
        dropped: { definedAs: { entity: 'OrderLine', v4Name: 'charges' } },
    },
    ...columns('ShippingLine', ['adjustments', 'taxLines'], true),
    ...columns('Surcharge', ['type', 'source', 'price', 'priceWithTax']),
    ...columns('Surcharge', ['taxLines'], true),
    ...columns('Order', [
        'surchargeTotal',
        'surchargeTotalWithTax',
        'total',
        'totalWithTax',
        'pricingStatus',
        'pricingMeta',
        'pricingProblems',
        'taxSummary',
    ]),
    ...columns('Order', ['subTotal', 'subTotalWithTax', 'shipping', 'shippingWithTax'], true),
    ...columns('OrderLineReference', ['linePrice', 'linePriceWithTax', 'adjustments', 'charges', 'taxLines']),
];

/** The v4 entity metadata of a layout entity: the cancellation columns are on `CancellationLine`. */
function metadataOf(t: BackfillTables, entity: LayoutEntity): EntityMetadata {
    switch (entity) {
        case 'Order':
            return t.order;
        case 'OrderLine':
            return t.line;
        case 'ShippingLine':
            return t.shipping;
        case 'Surcharge':
            return t.surcharge;
        case 'OrderLineReference':
            return t.cancellation;
    }
}

/**
 * A layout column with its database names: the staging column and the v4 column. For a dropped
 * column, `v4Column` is the column whose definition it has.
 */
interface ResolvedColumn extends V4UpgradeLayoutColumn {
    metadata: EntityMetadata;
    v4Column: ColumnMetadata;
    stagingName: string;
}

function resolveColumns(t: BackfillTables, dataSource: DataSource): ResolvedColumn[] {
    return V4_UPGRADE_LAYOUT_1_COLUMNS.map(c => {
        const metadata = metadataOf(t, c.entity);
        const { entity, v4Name } = c.dropped?.definedAs ?? c;
        const v4Column = metadataOf(t, entity).findColumnWithPropertyName(v4Name);
        if (!v4Column) {
            throw new Error(`Could not find the ${metadataOf(t, entity).name}.${v4Name} column`);
        }
        return {
            ...c,
            metadata,
            v4Column,
            stagingName: dataSource.namingStrategy.columnName(c.propertyName, undefined, []),
        };
    });
}

/** The v4 unique index on the order and `pricingKey`. */
function pricingKeyIndex(t: BackfillTables) {
    const index = t.line.indices.find(i => i.columns.some(c => c.propertyName === 'pricingKey'));
    if (!index) {
        throw new Error('Could not find the OrderLine index on pricingKey');
    }
    return index;
}

/**
 * The layout of `@vendure/v4-upgrade-plugin` that the database has: `1`, or `undefined` when it has
 * none of its columns, its index or its tables. With only some of them, it throws and lists the
 * missing ones: the plugin was removed, or its migration only partly ran.
 *
 * @internal
 */
export async function detectV4UpgradeLayout(queryRunner: QueryRunner): Promise<1 | undefined> {
    const t = new BackfillTables(queryRunner);
    const resolved = resolveColumns(t, queryRunner.connection);
    const found: string[] = [];
    const missing: string[] = [];
    const tables = new Map<string, Awaited<ReturnType<QueryRunner['getTable']>>>();
    for (const tablePath of new Set(resolved.map(c => c.metadata.tablePath))) {
        tables.set(tablePath, await queryRunner.getTable(tablePath));
    }
    for (const c of resolved) {
        const has = !!tables.get(c.metadata.tablePath)?.findColumnByName(c.stagingName);
        (has ? found : missing).push(`${c.metadata.tablePath}.${c.stagingName}`);
    }
    const hasIndex = !!tables.get(t.line.tablePath)?.indices.some(i => i.name === V4_UPGRADE_LAYOUT_INDEX);
    (hasIndex ? found : missing).push(`the index ${V4_UPGRADE_LAYOUT_INDEX}`);
    for (const name of V4_UPGRADE_LAYOUT_TABLES) {
        const tablePath = upgradeTablePath(queryRunner, name);
        ((await queryRunner.hasTable(tablePath)) ? found : missing).push(`the table ${tablePath}`);
    }
    if (!found.length) {
        return undefined;
    }
    if (missing.length) {
        throw new Error(
            `This database has only part of layout 1 of @vendure/v4-upgrade-plugin: ${missing.length} of ` +
                `its parts are missing (${missing.join(', ')}). If the v4 migration that takes over ` +
                `the layout stopped partway, run the migrations again (\`vendure migrate run\`): it resumes ` +
                `where it stopped. Don't generate a new migration.`,
        );
    }
    return 1;
}

/**
 * Runs `fn` (the schema diff of the generated migration) as if the v4 order pricing columns had
 * the names of the plugin's staging columns, so that the diff keeps the staged values instead of
 * dropping the staging columns and adding empty ones:
 *
 * - a staging column that becomes a new v4 column stands for that column;
 * - a staging column that replaces a v3 column of the v4 name (such as `v4Adjustments`) is kept
 *   next to it: the v3 column still holds the v3 values of the orders that the backfill converts;
 * - a staging column that v4 has no column for is kept, for the layout migration to drop;
 * - the plugin's index stands for the v4 index on the order and `pricingKey`.
 *
 * The metadata is restored afterwards.
 *
 * @internal
 */
export async function withV4UpgradeLayoutNames<T>(dataSource: DataSource, fn: () => Promise<T>): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    const t = new BackfillTables(queryRunner);
    await queryRunner.release();
    const renamed: Array<{ column: ColumnMetadata; databaseName: string }> = [];
    const added: Array<{ metadata: EntityMetadata; column: ColumnMetadata }> = [];
    for (const c of resolveColumns(t, dataSource)) {
        if (c.replacesV3Column || c.dropped) {
            const column = temporaryColumn(c.metadata, c.v4Column, c.propertyName, c.stagingName);
            added.push({ metadata: c.metadata, column });
            continue;
        }
        // With single-table inheritance, the parent and the child entity can each hold the column
        for (const metadata of dataSource.entityMetadatas.filter(m => m.tablePath === c.metadata.tablePath)) {
            for (const column of metadata.columns) {
                if (
                    column.databaseName === c.v4Column.databaseName &&
                    !renamed.some(r => r.column === column)
                ) {
                    renamed.push({ column, databaseName: column.databaseName });
                    column.databaseName = c.stagingName;
                }
            }
        }
    }
    const index = pricingKeyIndex(t);
    const indexName = index.name;
    index.name = V4_UPGRADE_LAYOUT_INDEX;
    try {
        return await withTemporaryColumns(added, fn);
    } finally {
        index.name = indexName;
        for (const { column, databaseName } of renamed) {
            column.databaseName = databaseName;
        }
    }
}

/**
 * @description
 * What {@link applyV4UpgradeLayout} did.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface V4UpgradeLayoutResult {
    /**
     * @description
     * The staging columns that got their v4 names, were merged into the v3 column, or were
     * dropped. A run that resumes counts only the columns that were left.
     */
    columns: number;
    /**
     * @description
     * The filled orders that the backfill converts again from their v3 values: those that changed
     * at or after the plugin's high-water mark (every filled order when there is no mark), those
     * with a cancellation from before v3.9, and those with a row the plugin didn't fill.
     */
    ordersToConvertAgain: number;
    /**
     * @description
     * The staged surcharges copied into `surcharge`.
     */
    surcharges: number;
}

/** The `source` values of a staged surcharge: the plugin's, and the lowercase ones of its first version. */
const STAGED_SOURCES: Record<string, string> = {
    INTENT: 'INTENT',
    PRICING: 'PRICING',
    intent: 'INTENT',
    pricing: 'PRICING',
};

/**
 * @description
 * Takes over the v4 order pricing columns that `@vendure/v4-upgrade-plugin` added on 3.x (its
 * layout 1). The migration that `vendure migrate generate` writes for such a database runs it
 * after the schema migration and before {@link backfillOrderPricingSnapshot}:
 *
 * - each staging column gets its v4 name, but `v4Charges` of `shipping_line`, which v4 has no
 *   column for, is dropped;
 * - some filled orders lose their `total`, so the backfill converts them again from their v3
 *   values: the orders that changed at or after the plugin's high-water mark (all of them when
 *   there is no mark), the orders with a cancellation from before v3.9 (which have no
 *   `CancellationLine` rows to stage), and the orders with a line, shipping line or surcharge
 *   that the plugin didn't fill;
 * - for the other filled orders, the staging columns that replace a v3 column of the same name
 *   (`adjustments`, `taxLines`, `subTotal`, `subTotalWithTax`, `shipping` and `shippingWithTax`)
 *   are copied into it, and then dropped;
 * - the plugin's index on the order and the pricing key gets the v4 name;
 * - the staged surcharges of those orders are copied into `surcharge`. Their `source` is
 *   `INTENT`, `PRICING` or null; any other value stops the migration.
 *
 * The plugin's tables stay until {@link finishOrderPricingSnapshotColumns} has run: the backfill
 * reads the high-water mark. The generated constraints migration then calls
 * {@link dropV4UpgradeTables}.
 *
 * On MySQL and MariaDB each `ALTER TABLE` commits, so a failed run can leave some steps done.
 * Each step checks what is left to do, so running the migrations again resumes it. It
 * overwrites v3 values, so it can't be undone.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function applyV4UpgradeLayout(queryRunner: QueryRunner): Promise<V4UpgradeLayoutResult> {
    // The tables go last (with the constraints migration), so they show the layout is still to
    // take over, even when a run stopped partway.
    for (const name of V4_UPGRADE_LAYOUT_TABLES) {
        if (!(await queryRunner.hasTable(upgradeTablePath(queryRunner, name)))) {
            throw new Error(
                `This database has no ${name} table of @vendure/v4-upgrade-plugin, so there is no layout to take over.`,
            );
        }
    }
    const t = new BackfillTables(queryRunner);
    await assertSqliteSupportsLayout(queryRunner, t);
    const resolved = resolveColumns(t, queryRunner.connection);
    const tables = await readTables(queryRunner, resolved);
    const has = (c: ResolvedColumn) => !!tables.get(c.metadata.tablePath)?.findColumnByName(c.stagingName);
    const alter = (c: ResolvedColumn) => `ALTER TABLE ${t.table(c.metadata)}`;
    let takenOver = 0;

    for (const c of resolved.filter(r => r.dropped && has(r))) {
        await queryRunner.query(`${alter(c)} DROP COLUMN ${t.esc(c.stagingName)}`);
        takenOver++;
    }
    const kept = resolved.filter(r => !r.dropped);

    for (const c of kept.filter(r => !r.replacesV3Column && has(r))) {
        await queryRunner.query(
            `${alter(c)} RENAME COLUMN ${t.esc(c.stagingName)} TO ${t.esc(c.v4Column.databaseName)}`,
        );
        takenOver++;
    }

    const ordersToConvertAgain = await markOrdersToConvertAgain(
        queryRunner,
        t,
        kept.filter(r => !r.replacesV3Column || has(r)),
    );

    const filled = `SELECT ${t.col(t.order, 'id')} FROM ${t.table(t.order)} WHERE ${t.col(t.order, 'total')} IS NOT NULL`;
    const replacing = kept.filter(r => r.replacesV3Column && has(r));
    for (const metadata of new Set(replacing.map(r => r.metadata))) {
        const own = replacing.filter(r => r.metadata === metadata);
        const set = own.map(r => `${t.esc(r.v4Column.databaseName)} = ${t.esc(r.stagingName)}`).join(', ');
        const where =
            metadata === t.order
                ? `${t.col(t.order, 'total')} IS NOT NULL`
                : `${t.col(metadata, 'order')} IN (${filled})`;
        await queryRunner.query(
            `UPDATE ${t.table(metadata)} SET ${set}${t.keepUpdatedAt(metadata)} WHERE ${where}`,
        );
        for (const r of own) {
            await queryRunner.query(`${alter(r)} DROP COLUMN ${t.esc(r.stagingName)}`);
            takenOver++;
        }
    }

    if (tables.get(t.line.tablePath)?.indices.some(i => i.name === V4_UPGRADE_LAYOUT_INDEX)) {
        await renamePricingKeyIndex(queryRunner, t);
    }
    const surcharges = await copyStagedSurcharges(queryRunner, t, filled);
    forgetLoadedTables(queryRunner);
    return { columns: takenOver, ordersToConvertAgain, surcharges };
}

/** The tables of the layout columns, read now: an earlier run may have changed them. */
async function readTables(queryRunner: QueryRunner, resolved: ResolvedColumn[]) {
    forgetLoadedTables(queryRunner);
    const tables = new Map<string, Awaited<ReturnType<QueryRunner['getTable']>>>();
    for (const tablePath of new Set(resolved.map(c => c.metadata.tablePath))) {
        tables.set(tablePath, await queryRunner.getTable(tablePath));
    }
    return tables;
}

/**
 * TypeORM caches the tables a QueryRunner has read. The raw statements here change them, so the
 * cache is cleared before the tables are read and after they change.
 */
function forgetLoadedTables(queryRunner: QueryRunner) {
    (queryRunner as unknown as { loadedTables: unknown[] }).loadedTables = [];
}

/**
 * SQLite renames columns from 3.25 and drops them from 3.35.
 *
 * @internal
 */
export async function assertSqliteSupportsLayout(queryRunner: QueryRunner, t: BackfillTables) {
    if (!t.isSqlite) {
        return;
    }
    const [{ version }] = await queryRunner.query('SELECT sqlite_version() AS version');
    const [major, minor] = String(version).split('.').map(Number);
    if (major < 3 || (major === 3 && minor < 35)) {
        throw new Error(
            'Taking over the columns of @vendure/v4-upgrade-plugin needs SQLite 3.35 or later, for ' +
                `ALTER TABLE … DROP COLUMN. This database runs SQLite ${String(version)}.`,
        );
    }
}

/**
 * Sets `total` to null on the filled orders that the backfill must convert again, and returns how
 * many there are. Each rule selects filled orders by their current data, and only sets their
 * `total` to null, so running the rules again marks the same orders.
 */
async function markOrdersToConvertAgain(
    queryRunner: QueryRunner,
    t: BackfillTables,
    present: ResolvedColumn[],
): Promise<number> {
    const total = t.col(t.order, 'total');
    let count = 0;
    const convertAgain = async (where: string, params: unknown[] = []) => {
        const [row] = await queryRunner.query(
            `SELECT COUNT(*) AS ${t.esc('count')} FROM ${t.table(t.order)} WHERE ${total} IS NOT NULL AND (${where})`,
            params,
        );
        await queryRunner.query(
            `UPDATE ${t.table(t.order)} SET ${total} = NULL${t.keepUpdatedAt(t.order)}
             WHERE ${total} IS NOT NULL AND (${where})`,
            params,
        );
        count += Number(row.count);
    };

    // The plugin records the start of its last completed fill as the high-water mark. Without
    // it, nothing shows which filled orders are still current.
    const state = await readUpgradeState(queryRunner, t);
    if (state?.highWaterMark) {
        count += await markChangedOrders(queryRunner, t, state);
    } else {
        await convertAgain('1 = 1');
    }

    // A cancellation from before v3.9 has no CancellationLine rows, which the plugin can't add on
    // 3.x. The first CancellationLine row shows when v3.9 came: an earlier cancellation is from
    // before it.
    const h = t.history;
    const c = t.cancellation;
    const rows = `FROM ${t.table(c)} r WHERE r.${t.discriminator(c)} = `;
    await convertAgain(
        `${t.col(t.order, 'id')} IN (
            SELECT h.${t.col(h, 'order')} FROM ${t.table(h)} h
            WHERE h.${t.col(h, 'type')} = ${t.param(0)}
              AND (NOT EXISTS (SELECT 1 ${rows}${t.param(1)})
                OR h.${t.col(h, 'createdAt')} < (SELECT MIN(r.${t.col(c, 'createdAt')}) ${rows}${t.param(2)})))`,
        [HistoryEntryType.ORDER_CANCELLATION, c.discriminatorValue, c.discriminatorValue],
    );

    // A line, shipping line or surcharge that the plugin didn't fill, such as one added without
    // a change to the order's `updatedAt`.
    for (const metadata of [t.line, t.shipping, t.surcharge]) {
        const required = present.filter(r => r.metadata === metadata && !r.v4Column.isNullable);
        if (!required.length) {
            continue;
        }
        const unfilled = required
            .map(r => `${t.esc(r.replacesV3Column ? r.stagingName : r.v4Column.databaseName)} IS NULL`)
            .join(' OR ');
        await convertAgain(
            `${t.col(t.order, 'id')} IN (SELECT ${t.col(metadata, 'order')} FROM ${t.table(metadata)} WHERE ${unfilled})`,
        );
    }
    return count;
}

async function renamePricingKeyIndex(queryRunner: QueryRunner, t: BackfillTables) {
    const index = pricingKeyIndex(t);
    const table = t.table(t.line);
    if (t.isPostgres) {
        const schema = t.line.tablePath.includes('.') ? `${t.esc(t.line.tablePath.split('.')[0])}.` : '';
        await queryRunner.query(
            `ALTER INDEX ${schema}${t.esc(V4_UPGRADE_LAYOUT_INDEX)} RENAME TO ${t.esc(index.name)}`,
        );
    } else if (t.isMysql) {
        await queryRunner.query(
            `ALTER TABLE ${table} RENAME INDEX ${t.esc(V4_UPGRADE_LAYOUT_INDEX)} TO ${t.esc(index.name)}`,
        );
    } else {
        await queryRunner.query(`DROP INDEX ${t.esc(V4_UPGRADE_LAYOUT_INDEX)}`);
        const columnNames = index.columns.map(c => t.esc(c.databaseName)).join(', ');
        await queryRunner.query(
            `CREATE ${index.isUnique ? 'UNIQUE ' : ''}INDEX ${t.esc(index.name)} ON ${table} (${columnNames})`,
        );
    }
}

/**
 * Copies the staged surcharges of the filled orders into `surcharge`, and deletes them from the
 * staging table in the same transaction, so a run that resumes doesn't copy them twice.
 */
async function copyStagedSurcharges(queryRunner: QueryRunner, t: BackfillTables, filled: string) {
    const staged = t.path(upgradeTablePath(queryRunner, 'v4_staged_surcharge'));
    const order = t.col(t.surcharge, 'order');
    const source = t.col(t.surcharge, 'source');
    const known = Object.keys(STAGED_SOURCES);
    const params = known.map((_, i) => t.param(i)).join(', ');
    const unknown: Array<{ order: unknown; source: unknown }> = await queryRunner.query(
        `SELECT ${order} AS ${t.esc('order')}, ${source} AS ${t.esc('source')} FROM ${staged}
         WHERE ${source} IS NOT NULL AND ${source} NOT IN (${params}) AND ${order} IN (${filled})`,
        known,
    );
    if (unknown.length) {
        const found = unknown.map(u => `order ${String(u.order)} has "${String(u.source)}"`).join(', ');
        throw new Error(
            `A staged surcharge of @vendure/v4-upgrade-plugin has a source other than INTENT, PRICING or null: ${found}.`,
        );
    }
    const properties = [
        // Integer IDs come from the `surcharge` sequence; UUIDs are kept.
        ...(t.idsAreOrdered ? [] : ['id']),
        'createdAt',
        'updatedAt',
        'order',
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
    const names = properties.map(p => t.col(t.surcharge, p)).join(', ');
    const values = properties
        .map(p =>
            p === 'source'
                ? `CASE ${known.map((_, i) => `WHEN ${source} = ${t.param(2 * i)} THEN ${t.param(2 * i + 1)}`).join(' ')} END`
                : t.col(t.surcharge, p),
        )
        .join(', ');
    return atomically(queryRunner, t, async () => {
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS ${t.esc('count')} FROM ${staged} WHERE ${order} IN (${filled})`,
        );
        await queryRunner.query(
            `INSERT INTO ${t.table(t.surcharge)} (${names}) SELECT ${values} FROM ${staged} WHERE ${order} IN (${filled})`,
            known.flatMap(k => [k, STAGED_SOURCES[k]]),
        );
        await queryRunner.query(`DELETE FROM ${staged} WHERE ${order} IN (${filled})`);
        return Number(count);
    });
}

/**
 * Runs `fn` in a transaction. On MySQL and MariaDB an `ALTER TABLE` commits the migration's
 * transaction, so there `fn` gets one of its own.
 */
async function atomically<T>(queryRunner: QueryRunner, t: BackfillTables, fn: () => Promise<T>): Promise<T> {
    const own = !queryRunner.isTransactionActive;
    if (!own && !t.isMysql) {
        return fn();
    }
    const begin = () => (own ? queryRunner.startTransaction() : queryRunner.query('START TRANSACTION'));
    await begin();
    try {
        const result = await fn();
        await (own ? queryRunner.commitTransaction() : queryRunner.query('COMMIT'));
        return result;
    } catch (e) {
        await (own ? queryRunner.rollbackTransaction() : queryRunner.query('ROLLBACK'));
        throw e;
    }
}

/**
 * @description
 * Drops the tables of `@vendure/v4-upgrade-plugin` (`v4_staged_surcharge` and `v4_upgrade_state`),
 * if they exist. The generated v4 migration of a database that the plugin prepared calls it after
 * {@link finishOrderPricingSnapshotColumns}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function dropV4UpgradeTables(queryRunner: QueryRunner): Promise<void> {
    const t = new BackfillTables(queryRunner);
    for (const name of V4_UPGRADE_LAYOUT_TABLES) {
        await queryRunner.query(`DROP TABLE IF EXISTS ${t.path(upgradeTablePath(queryRunner, name))}`);
    }
    forgetLoadedTables(queryRunner);
}
