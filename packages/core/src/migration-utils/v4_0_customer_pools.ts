/* eslint-disable no-console */
import { DataSource, EntityMetadata, QueryRunner, Table, TableColumn } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { DEFAULT_CUSTOMER_POOL_CODE } from '../common/constants';
import { CustomerGroup } from '../entity/customer-group/customer-group.entity';
import { CustomerPool } from '../entity/customer-pool/customer-pool.entity';
import { Customer } from '../entity/customer/customer.entity';
import { getScopedEntities } from '../entity/scoped-entity-registry';

import { escTable, qualifiedTableName } from './migration-sql';
import { V3Channel } from './v3-channels';
import {
    addTo,
    ChannelPools,
    CustomerData,
    loadChannelPools,
    loadCustomerData,
    MigrationPlan,
    planMigration,
    PlannedSplit,
} from './v4_0_customer_pools_plan';
import {
    assertCanCopyRows,
    copyCustomerSteps,
    SplitJournal,
    SplitStep,
    SplitStopForTest,
    Sql,
} from './v4_0_customer_pools_split';
import { V4DataMigrationRefusal } from './v4_0_data_migration_refusal';

// The v4 upgrade of the customer accounts: v4 puts every Customer and CustomerGroup (and any other
// pool-scoped entity) on a CustomerPool, with a NOT NULL poolId. The generated migration adds the
// poolId columns nullable, migrateCustomersToPools() fills them and then sets NOT NULL. Startup
// refuses while a row has no pool.

const MIGRATION_HELP =
    'Generate the v4 migration with `vendure migrate generate <name>` against this database, call ' +
    'migrateCustomersToPools() in it after migrateChannelsToStores(), and run it. See the v4 ' +
    '"Database migration" guide.';

/**
 * @description
 * Passed to the `onCustomerSplit` option of {@link migrateCustomersToPools} for each copy it
 * creates, so that plugin data belonging to the Customer or User can be copied or moved too.
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface CustomerSplit {
    originalCustomerId: string;
    copyCustomerId: string;
    originalUserId: string | null;
    copyUserId: string | null;
    /** The id of the copy's CustomerPool. */
    poolId: string;
    /** The code of the copy's CustomerPool. */
    poolCode: string;
    /** The ids of the Orders moved to the copy. */
    movedOrderIds: string[];
}

/**
 * @description
 * Options for {@link migrateCustomersToPools}.
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface CustomerPoolsMigrationOptions {
    /**
     * @description
     * Returns the code of the CustomerPool for the Store of the given Channel. Channels which
     * return the same code share one customer base. The pools are created if they do not exist,
     * and each Store is moved to the pool of its Channel. The Channel is a row of the v3
     * `channel` table, with its Seller and its default zones: see {@link V3Channel}.
     *
     * When running with `dryRun: true` before the v4 schema migration, the row has the v3 columns
     * only, so the columns which the v4 migration adds, such as `trackInventory`, are missing.
     *
     * Without it, every Customer and CustomerGroup goes to the default pool, and the Stores stay
     * on the pools they are on, which is the default pool after migrateChannelsToStores().
     */
    poolForChannel?: (channel: V3Channel) => string | Promise<string>;
    /**
     * @description
     * Pre-v4 versions join every Customer to the default Channel, so that membership does not show
     * whether the Customer used the default Channel as a storefront. When true, the default
     * Channel counts as one of the Customer's storefronts if the Customer has an Order placed on
     * the default Channel only. Draft Orders, which administrators create, and Seller Orders do not
     * count. Set it to false if the default Channel is not a storefront.
     *
     * @default true
     */
    defaultChannelIsStorefront?: boolean;
    /**
     * @description
     * Works out and returns what would change, without writing anything. It also works before the
     * schema migration has added the poolId columns.
     *
     * @default false
     */
    dryRun?: boolean;
    /**
     * @description
     * Called for each copy created by a split. Use it to copy
     * or move data that plugins keep for the Customer or User, such as wishlists, loyalty
     * accounts or payment provider customer ids. The helper only copies core data. It is called
     * once per copy, after the Orders have moved to the copy and before the Channel memberships
     * do. Its writes through the given QueryRunner are committed together with the helper's
     * record of the call, so a run which stops is not followed by a second call. It must not run
     * DDL, such as creating a table: on MySQL and MariaDB that commits the transaction part-way.
     */
    onCustomerSplit?: (queryRunner: QueryRunner, split: CustomerSplit) => Promise<void>;
}

/**
 * @description
 * The result of {@link migrateCustomersToPools}.
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @since 4.0.0
 */
export interface CustomerPoolsMigrationResult {
    dryRun: boolean;
    /**
     * The rows which had no pool and were given one, by table name. Copies created by a split
     * are not counted.
     */
    assigned: Record<string, number>;
    /** The Customers given a pool, copies included, by pool code. */
    customersByPool: Record<string, number>;
    /** The CustomerGroups given a pool, by pool code. */
    customerGroupsByPool: Record<string, number>;
    /** The ids of the Stores by the code of their pool, if poolForChannel was passed. */
    storesByPool: Record<string, string[]>;
    /** Customers with no Channel membership, which were given the default Channel's pool. */
    withoutChannel: number;
    /** Customers whose Channels span several pools, which were split into one per pool. */
    split: number;
    /** Copies created by splitting. */
    copiesCreated: number;
    /**
     * Email addresses that more than one live Customer has within one pool after the migration.
     * These existed before (for example a guest checkout beside an account, or addresses that
     * differ only in case) and were shared across Channels. Merge or rename them: a lookup by
     * email address picks one of them.
     */
    duplicateEmails: Array<{ pool: string; emailAddress: string; customerIds: string[] }>;
    /**
     * CustomerGroups whose members were in several pools. Each stays in the pool of most of its
     * members, and the members without a Customer in that pool are removed from it. They are
     * listed by the id of the original Customer and the code of its pool.
     */
    customerGroupsSpanningPools: Array<{
        customerGroupId: string;
        name: string;
        pool: string;
        removed: Array<{ customerId: string; pool: string }>;
    }>;
}
/** The poolId column of each pool-scoped entity of the DataSource. */
function poolColumns(dataSource: DataSource): Array<{ metadata: EntityMetadata; column: ColumnMetadata }> {
    const result: Array<{ metadata: EntityMetadata; column: ColumnMetadata }> = [];
    for (const target of getScopedEntities('poolScoped')) {
        if (!dataSource.hasMetadata(target)) {
            continue;
        }
        const metadata = dataSource.getMetadata(target);
        const column = metadata.findColumnWithPropertyName('poolId');
        if (column) {
            result.push({ metadata, column });
        }
    }
    return result;
}

/**
 * The poolId columns of the pool-scoped tables which exist without one: the tables of a database
 * from before v4.
 */
async function poolColumnsMissing(
    queryRunner: QueryRunner,
    includeNullable = false,
): Promise<ColumnMetadata[]> {
    const missing: ColumnMetadata[] = [];
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        if (!(await queryRunner.hasTable(metadata.tablePath))) {
            continue;
        }
        const existing = includeNullable
            ? (await queryRunner.getTable(metadata.tablePath))?.findColumnByName(column.databaseName)
            : undefined;
        if (
            existing
                ? existing.isNullable
                : !(await queryRunner.hasColumn(metadata.tablePath, column.databaseName))
        ) {
            missing.push(column);
        }
    }
    return missing;
}

/**
 * Runs `fn` with the poolId columns which the database lacks declared nullable, as the v4 schema
 * migration adds them to a v3 database. Columns which exist keep their definition, so a NOT NULL
 * column is never relaxed. With `includeNullable`, the columns which exist and are nullable stay
 * nullable too, as a schema migration which stopped part way on MySQL or MariaDB left them. The
 * metadata is restored afterwards.
 *
 * @internal
 */
export async function withMissingPoolColumnsNullable<T>(
    dataSource: DataSource,
    fn: (columnsAdded: number) => Promise<T>,
    { includeNullable = false }: { includeNullable?: boolean } = {},
): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    let columns: ColumnMetadata[];
    try {
        columns = await poolColumnsMissing(queryRunner, includeNullable);
    } finally {
        await queryRunner.release();
    }
    const saved = columns.map(column => column.isNullable);
    for (const column of columns) {
        column.isNullable = true;
    }
    try {
        return await fn(columns.length);
    } finally {
        columns.forEach((column, i) => (column.isNullable = saved[i]));
    }
}

/**
 * @description
 * v4.0 data migration for CustomerPools. In v4 every Customer and CustomerGroup belongs to one
 * CustomerPool, and an email address identifies one Customer per pool. The v4 migration of a 3.x
 * database adds their `poolId` columns nullable. This helper gives every row without a pool its
 * pool, and then makes the columns NOT NULL, as the v4 entities declare them.
 *
 * **Without options** every Customer and CustomerGroup goes to the default pool, which every Store
 * of a migrated database is on. So all Customers stay one customer base, as in v3, and no Customer
 * is changed otherwise.
 *
 * **With `poolForChannel`** the Stores get separate customer bases. The function returns a pool
 * code for each Channel. The helper creates the pools, moves each Store to the pool of its Channel,
 * and works out the pools of each Customer from the Channels it has joined. Pre-v4 versions joined
 * every Customer to the default Channel, so that membership only counts if it is the Customer's
 * only one, or if `defaultChannelIsStorefront` is on and the Customer has a non-draft Order placed
 * on the default Channel only.
 *
 * - **One pool**: the Customer is put on that pool. No other data changes.
 * - **No Channel**: the Customer is put on the default Channel's pool.
 * - **Several pools**: the Customer is split. The original keeps the pool that holds most of
 *   its Orders (ties go to the lowest Channel id). For each other pool a copy is created, with a
 *   copy of the User and its authentication methods (so the same password and external logins
 *   keep working there), the Addresses and the memberships of the CustomerGroups in that pool.
 *   Pending verification, password reset and email change tokens are not copied: they stay with
 *   the original. The Channel memberships and Orders of that pool move to the copy (a Seller Order
 *   stays with its aggregate Order), and sessions whose active Order moved lose it. Every copy is
 *   also joined to the default Channel, so that it is listed there in the Admin API. History
 *   entries stay on the original. Custom fields are copied, including list relation custom fields
 *   stored in join tables. Store-scoped custom field values move with the Channel memberships, and
 *   the copy gets the original's values on the default Channel. Plugin data is not copied: use
 *   `onCustomerSplit`.
 *
 * A CustomerGroup goes to the pool of most of its members (ties go to the pool code first in
 * alphabetical order), and a group without members to the default Channel's pool. Members with no
 * Customer in that pool are removed from the group, and listed in `customerGroupsSpanningPools`.
 * Rows of other pool-scoped tables, such as those of plugins, go to the default Channel's pool.
 *
 * Splitting needs auto-increment ids, and refuses to run when Customer, User or Address has a
 * unique custom field, because the copy would break the constraint. Both are checked before
 * anything is written.
 *
 * Run it with `dryRun: true` first to see what it will do. Call it after
 * {@link migrateChannelsToStores}, which creates the Stores and the default pool. It can be run
 * again with the same options: it only handles rows without a pool, and leaves columns which are
 * already NOT NULL alone. On MySQL and MariaDB the DDL of the migration commits its transaction,
 * so a run which stops part-way keeps what it wrote. The helper records the progress of each split
 * in a scratch table, `v4_customer_pool_split`, one step at a time, with the pool of each Channel
 * in `v4_customer_pool_split_pools`. The next run continues each split from its recorded step, and
 * refuses to run with a poolForChannel which gives other pools. It drops both tables once every
 * split is complete. On SQLite each
 * table is rebuilt once. Sessions cached before the migration are treated as logged out on a
 * Store of another pool until they expire from the session cache (`sessionCacheTTL`).
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * // One customer base, as in v3
 * await migrateCustomersToPools(queryRunner);
 * // Or one customer base per Seller
 * await migrateCustomersToPools(queryRunner, {
 *     poolForChannel: channel => `seller-${channel.sellerId}`,
 * });
 * ```
 *
 * @docsCategory migration
 * @docsPage migrateCustomersToPools
 * @docsWeight 0
 * @since 4.0.0
 */
export async function migrateCustomersToPools(
    queryRunner: QueryRunner,
    options: CustomerPoolsMigrationOptions = {},
): Promise<CustomerPoolsMigrationResult> {
    return runCustomerPoolsMigration(queryRunner, options);
}

/**
 * {@link migrateCustomersToPools}, with a point where a test stops a split part-way.
 *
 * @internal
 */
export async function runCustomerPoolsMigration(
    queryRunner: QueryRunner,
    options: CustomerPoolsMigrationOptions,
    stopForTest?: SplitStopForTest,
): Promise<CustomerPoolsMigrationResult> {
    const dryRun = options.dryRun ?? false;
    const columns = await loadPoolColumns(queryRunner, dryRun);
    const sql = new Sql(queryRunner);
    let result: CustomerPoolsMigrationResult;
    if (!options.poolForChannel) {
        result = await runDefaultPoolFastPath(queryRunner, sql, columns, dryRun);
    } else {
        const pools = await loadChannelPools(
            queryRunner,
            options.poolForChannel,
            options.defaultChannelIsStorefront ?? true,
        );
        const data = await loadCustomerData(
            sql,
            columns.every(c => c.oldColumn),
        );
        const plan = planMigration(data, pools);
        result = summarize(plan, data, pools, columns, options);
        if (plan.splits.length) {
            assertCanCopyRows(queryRunner);
        }
        const journal = new SplitJournal(sql);
        if (await journal.exists()) {
            await journal.assertSamePools(pools.byChannel);
        }
        if (!dryRun) {
            const poolIds = new PoolIds(queryRunner);
            await moveStores(sql, pools, poolIds);
            await applyPlan(sql, journal, plan, pools, poolIds, options, queryRunner, stopForTest);
            await fillAndRequirePools(queryRunner, columns, await poolIds.get(pools.fallbackPool));
        }
    }
    console.log(
        `Customer pools${dryRun ? ' (dry run)' : ''}: ${JSON.stringify(result.customersByPool)} Customers by ` +
            `pool, ${result.split} split into ${result.copiesCreated} additional Customers, ` +
            `${result.withoutChannel} without a Channel, ${result.duplicateEmails.length} email addresses ` +
            `shared by several Customers within a pool, ${result.customerGroupsSpanningPools.length} ` +
            `CustomerGroups spanning pools`,
    );
    return result;
}

/**
 * SQL-only fast path when `poolForChannel` is omitted: every unpooled Customer, CustomerGroup and
 * pool-scoped row goes to the default pool, so nothing is split and we never load Customers or
 * Orders into Node memory.
 */
async function runDefaultPoolFastPath(
    queryRunner: QueryRunner,
    sql: Sql,
    columns: PoolColumn[],
    dryRun: boolean,
): Promise<CustomerPoolsMigrationResult> {
    const journal = new SplitJournal(sql);
    if (await journal.exists()) {
        const pools = await loadChannelPools(queryRunner, undefined, true);
        await journal.assertSamePools(pools.byChannel);
    }
    const customerCol = columns.find(c => c.metadata.target === Customer);
    const groupCol = columns.find(c => c.metadata.target === CustomerGroup);
    const customerTable = sql.t('customer');
    const unpooledCustomerWhere = customerCol?.oldColumn
        ? `c.${sql.c(customerCol.column.databaseName)} IS NULL`
        : '1 = 1';
    const hasLegacyMembership = await queryRunner.hasTable(
        qualifiedTableName(queryRunner, 'customer_channels_channel'),
    );
    const withoutChannel = hasLegacyMembership
        ? Number(
              (
                  await sql.query(
                      `SELECT COUNT(*) AS ${sql.c('count')} FROM ${customerTable} c
                       WHERE ${unpooledCustomerWhere}
                         AND NOT EXISTS (
                             SELECT 1 FROM ${sql.t('customer_channels_channel')} m
                             WHERE m.${sql.c('customerId')} = c.${sql.c('id')}
                         )`,
                  )
              )[0].count,
          )
        : (customerCol?.count ?? 0);
    const unpooledFilter = customerCol?.oldColumn
        ? ` AND ${sql.c(customerCol.column.databaseName)} IS NULL`
        : '';
    const unpooledFilterC = customerCol?.oldColumn
        ? ` AND c.${sql.c(customerCol.column.databaseName)} IS NULL`
        : '';
    const duplicateRows: Array<{ id: any; emailAddress: string }> = await sql.query(
        `SELECT c.${sql.c('id')} AS ${sql.c('id')}, LOWER(c.${sql.c('emailAddress')}) AS ${sql.c('emailAddress')}
         FROM ${customerTable} c
         INNER JOIN (
             SELECT LOWER(${sql.c('emailAddress')}) AS ${sql.c('email')}
             FROM ${customerTable}
             WHERE ${sql.c('deletedAt')} IS NULL${unpooledFilter}
             GROUP BY LOWER(${sql.c('emailAddress')})
             HAVING COUNT(*) > 1
         ) d ON LOWER(c.${sql.c('emailAddress')}) = d.${sql.c('email')}
         WHERE c.${sql.c('deletedAt')} IS NULL${unpooledFilterC}
         ORDER BY c.${sql.c('id')}`,
    );
    const byEmail = new Map<string, string[]>();
    for (const row of duplicateRows) {
        addTo(byEmail, row.emailAddress, String(row.id));
    }
    if (!dryRun) {
        const poolIds = new PoolIds(queryRunner);
        const defaultPoolId = await poolIds.get(DEFAULT_CUSTOMER_POOL_CODE);
        await fillAndRequirePools(queryRunner, columns, defaultPoolId);
    }
    const unpooledCustomers = customerCol?.count ?? 0;
    const unpooledGroups = groupCol?.count ?? 0;
    return {
        dryRun,
        assigned: Object.fromEntries(columns.map(c => [c.metadata.tableName, c.count])),
        customersByPool: unpooledCustomers > 0 ? { [DEFAULT_CUSTOMER_POOL_CODE]: unpooledCustomers } : {},
        customerGroupsByPool: unpooledGroups > 0 ? { [DEFAULT_CUSTOMER_POOL_CODE]: unpooledGroups } : {},
        storesByPool: {},
        withoutChannel,
        split: 0,
        copiesCreated: 0,
        duplicateEmails: [...byEmail].map(([emailAddress, customerIds]) => ({
            pool: DEFAULT_CUSTOMER_POOL_CODE,
            emailAddress,
            customerIds,
        })),
        customerGroupsSpanningPools: [],
    };
}

type PoolColumn = {
    metadata: EntityMetadata;
    column: ColumnMetadata;
    table: Table | undefined;
    oldColumn: TableColumn | undefined;
    /** The rows without a pool. */
    count: number;
};

/** The poolId column of each pool-scoped table, and how many rows have no pool. */
async function loadPoolColumns(queryRunner: QueryRunner, dryRun: boolean): Promise<PoolColumn[]> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const result: PoolColumn[] = [];
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        const table = await queryRunner.getTable(metadata.tablePath);
        const oldColumn = table?.findColumnByName(column.databaseName);
        if (!table || (!oldColumn && !dryRun)) {
            throw new Error(
                `The ${metadata.tablePath}.${column.databaseName} column is missing. ${MIGRATION_HELP}`,
            );
        }
        const where = oldColumn ? ` WHERE ${esc(column.databaseName)} IS NULL` : '';
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS ${esc('count')} FROM ${escTable(queryRunner, metadata.tablePath)}${where}`,
        );
        result.push({ metadata, column, table, oldColumn, count: Number(count) });
    }
    return result;
}

function summarize(
    plan: MigrationPlan,
    data: CustomerData,
    pools: ChannelPools,
    columns: PoolColumn[],
    options: CustomerPoolsMigrationOptions,
): CustomerPoolsMigrationResult {
    const customersByPool: Record<string, number> = {};
    const count = (pool: string, n = 1) => (customersByPool[pool] = (customersByPool[pool] ?? 0) + n);
    plan.singlePool.forEach((ids, pool) => count(pool, ids.length));
    for (const split of plan.splits) {
        [split.primary, ...split.others.map(other => other.pool)].forEach(pool => count(pool));
    }
    const customerGroupsByPool: Record<string, number> = {};
    for (const group of plan.groups) {
        customerGroupsByPool[group.pool] = (customerGroupsByPool[group.pool] ?? 0) + 1;
    }
    const storesByPool: Record<string, string[]> = {};
    if (options.poolForChannel) {
        pools.byChannel.forEach((pool, channelId) => (storesByPool[pool] ??= []).push(channelId));
    }
    const liveById = new Map(data.customers.filter(c => c.deletedAt == null).map(c => [String(c.id), c]));
    const byPoolAndEmail = new Map<string, string[]>();
    for (const [customerId, customerPools] of plan.customerPools) {
        const email = liveById.get(customerId)?.emailAddress;
        if (email != null) {
            customerPools.forEach(pool =>
                addTo(byPoolAndEmail, `${pool}\u0000${email.toLowerCase()}`, customerId),
            );
        }
    }
    return {
        dryRun: options.dryRun ?? false,
        assigned: Object.fromEntries(columns.map(c => [c.metadata.tableName, c.count])),
        customersByPool,
        customerGroupsByPool,
        storesByPool,
        withoutChannel: plan.withoutChannel,
        split: plan.splits.length,
        copiesCreated: plan.splits.reduce((sum, s) => sum + s.others.length, 0),
        duplicateEmails: [...byPoolAndEmail]
            .filter(([, ids]) => ids.length > 1)
            .map(([key, customerIds]) => {
                const [pool, emailAddress] = key.split('\u0000');
                return { pool, emailAddress, customerIds };
            }),
        customerGroupsSpanningPools: plan.groups
            .filter(group => group.removed.length)
            .map(group => ({
                customerGroupId: group.id,
                name: group.name,
                pool: group.pool,
                removed: group.removed,
            })),
    };
}

/** The ids of the pools by code. A pool is created the first time its id is asked for. */
class PoolIds {
    private readonly ids = new Map<string, Promise<string>>();

    constructor(private readonly queryRunner: QueryRunner) {}

    get(code: string): Promise<string> {
        let id = this.ids.get(code);
        if (!id) {
            id = this.getOrCreate(code);
            this.ids.set(code, id);
        }
        return id;
    }

    private async getOrCreate(code: string): Promise<string> {
        const repository = this.queryRunner.manager.getRepository(CustomerPool);
        const existing = await repository.findOne({ where: { code } });
        return String((existing ?? (await repository.save(new CustomerPool({ code })))).id);
    }
}

/** Moves the Store of each Channel, which has the Channel's id, to the Channel's pool. */
async function moveStores(sql: Sql, pools: ChannelPools, poolIds: PoolIds) {
    const stores: Array<{ id: any }> = await sql.query(`SELECT ${sql.c('id')} FROM ${sql.t('store')}`);
    const storeIds = new Set(stores.map(store => String(store.id)));
    const withoutStore = [...pools.byChannel.keys()].filter(channelId => !storeIds.has(channelId));
    if (withoutStore.length) {
        throw new Error(
            `The Channels ${withoutStore.join(', ')} have no Store. Call migrateCustomersToPools() after ` +
                `migrateChannelsToStores().`,
        );
    }
    const channelsByPool = new Map<string, string[]>();
    pools.byChannel.forEach((pool, channelId) => addTo(channelsByPool, pool, channelId));
    for (const [pool, channelIds] of channelsByPool) {
        await sql.updateById('store', channelIds, 'poolId', await poolIds.get(pool));
    }
}

async function applyPlan(
    sql: Sql,
    journal: SplitJournal,
    plan: MigrationPlan,
    pools: ChannelPools,
    poolIds: PoolIds,
    options: CustomerPoolsMigrationOptions,
    queryRunner: QueryRunner,
    stopForTest: SplitStopForTest | undefined,
) {
    // One QueryRunner is one connection inside one transaction, so the writes run one after the
    // other.
    for (const [pool, ids] of plan.singlePool) {
        await sql.updateById('customer', ids, 'poolId', await poolIds.get(pool));
    }
    // Copies take the group memberships of the original, so they are made before the groups lose
    // the members of other pools.
    if (plan.splits.length || (await journal.exists())) {
        await journal.open(pools.byChannel);
        for (const split of plan.splits) {
            await applySplit(sql, journal, split, plan, pools, poolIds, options, queryRunner, stopForTest);
        }
        // Every split is complete
        await journal.drop();
    }
    // The members of other pools leave a group before it gets its pool, so that a rerun after a
    // stop in between still removes them.
    for (const group of plan.groups) {
        for (const customerId of group.members) {
            if (plan.customerPools.get(customerId)?.[0] !== group.pool) {
                await sql.query(
                    `DELETE FROM ${sql.t('customer_groups_customer_group')}
                     WHERE ${sql.c('customerGroupId')} = ${sql.p(1)} AND ${sql.c('customerId')} = ${sql.p(2)}`,
                    [group.id, customerId],
                );
            }
        }
        await sql.updateById('customer_group', [group.id], 'poolId', await poolIds.get(group.pool));
    }
}

/**
 * Splits one Customer. Each copy is made in steps which the journal records, each step in one
 * transaction with its record, so a run which stopped part-way is continued by the next run from
 * the recorded step of that exact copy. The Channel memberships move last, since they decide the
 * pools of a rerun, and the original gets its pool after all copies.
 */
async function applySplit(
    sql: Sql,
    journal: SplitJournal,
    split: PlannedSplit,
    plan: MigrationPlan,
    pools: ChannelPools,
    poolIds: PoolIds,
    options: CustomerPoolsMigrationOptions,
    queryRunner: QueryRunner,
    stopForTest: SplitStopForTest | undefined,
) {
    const [original] = await sql.query(
        `SELECT ${sql.c('userId')} FROM ${sql.t('customer')} WHERE ${sql.c('id')} = ${sql.p(1)}`,
        [split.customerId],
    );
    for (const other of split.others) {
        const poolId = await poolIds.get(other.pool);
        const entry = journal.entry(split.customerId, poolId);
        await copyCustomerSteps(
            sql,
            journal,
            entry,
            groupId => plan.groupPool.get(groupId) === other.pool,
            stopForTest,
        );
        const copyId = entry.copyCustomerId;
        if (copyId == null) {
            throw new Error(`The copy of Customer ${split.customerId} was not recorded`);
        }
        await journal.step(entry, SplitStep.Orders, async () => {
            for (const orderId of other.orderIds) {
                await sql.updateById('order', [orderId], 'customerId', copyId);
                // A session of the original User must not keep driving an Order of the copy.
                await sql.query(
                    `UPDATE ${sql.t('session')} SET ${sql.c('activeOrderId')} = NULL
                     WHERE ${sql.c('activeOrderId')} = ${sql.p(1)}`,
                    [orderId],
                );
            }
        });
        await journal.step(entry, SplitStep.Callback, async () => {
            stopForTest?.('before-callback');
            // The copy's Orders are those moved to it, also when a stopped run moved them
            const movedOrders: Array<{ id: any }> = await sql.query(
                `SELECT ${sql.c('id')} FROM ${sql.t('order')} WHERE ${sql.c('customerId')} = ${sql.p(1)}
                 ORDER BY ${sql.c('id')}`,
                [copyId],
            );
            await options.onCustomerSplit?.(queryRunner, {
                originalCustomerId: split.customerId,
                copyCustomerId: copyId,
                originalUserId: original?.userId != null ? String(original.userId) : null,
                copyUserId: entry.copyUserId,
                poolId,
                poolCode: other.pool,
                movedOrderIds: movedOrders.map(order => String(order.id)),
            });
        });
        await journal.step(entry, SplitStep.ChannelMemberships, async () => {
            if (pools.defaultChannelId) {
                // Every Customer stays visible on the default Channel in the Admin API. The copy gets
                // the original's default Channel values.
                await sql.copyMembership(split.customerId, copyId, pools.defaultChannelId, { move: false });
            }
            // A membership row holds the Customer's Store-scoped custom field values in that
            // Channel, so memberships are copied as whole rows rather than re-pointed.
            for (const channelId of other.channelIds) {
                await sql.copyMembership(split.customerId, copyId, channelId, { move: true });
                stopForTest?.('in-channel-memberships');
            }
        });
    }
    await sql.updateById('customer', [split.customerId], 'poolId', await poolIds.get(split.primary));
}

/**
 * Puts the rows which still have no pool, such as those of plugin tables, on the pool of the default
 * Channel, then makes the poolId columns NOT NULL.
 */
async function fillAndRequirePools(queryRunner: QueryRunner, columns: PoolColumn[], fallbackPoolId: string) {
    const dataSource = queryRunner.connection;
    const esc = (name: string) => dataSource.driver.escape(name);
    for (const { metadata, column, table, oldColumn } of columns) {
        if (!table || !oldColumn) {
            continue;
        }
        const tableName = escTable(queryRunner, metadata.tablePath);
        const poolId = esc(column.databaseName);
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS ${esc('count')} FROM ${tableName} WHERE ${poolId} IS NULL`,
        );
        if (Number(count) > 0) {
            const parameter = dataSource.driver.createParameter('poolId', 0);
            await queryRunner.query(
                `UPDATE ${tableName} SET ${poolId} = ${parameter} WHERE ${poolId} IS NULL`,
                [fallbackPoolId],
            );
        }
        if (oldColumn.isNullable && !column.isNullable) {
            const newColumn = new TableColumn(TableUtils.createTableColumnOptions(column, dataSource.driver));
            await queryRunner.changeColumn(table, oldColumn, newColumn);
        }
    }
}

/**
 * Refuses to start while a pool-scoped row has no pool, or a table lacks the `poolId` column. Once
 * {@link migrateCustomersToPools} has run, the columns are NOT NULL and only their definitions are
 * read.
 *
 * @internal
 */
export async function assertCustomerPoolsMigrated(queryRunner: QueryRunner): Promise<void> {
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        const table = await queryRunner.getTable(metadata.tablePath);
        if (!table) {
            // An empty database, which synchronize or the first migration creates
            continue;
        }
        const poolColumn = table.findColumnByName(column.databaseName);
        if (!poolColumn) {
            throw new V4DataMigrationRefusal(
                `The ${metadata.tablePath} table has no ${column.databaseName} column. ${MIGRATION_HELP}`,
            );
        }
        if (!poolColumn.isNullable) {
            continue;
        }
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        const rows = await queryRunner.query(
            `SELECT 1 AS ${esc('found')} FROM ${escTable(queryRunner, metadata.tablePath)} WHERE ${esc(column.databaseName)} IS NULL LIMIT 1`,
        );
        if (rows.length) {
            throw new V4DataMigrationRefusal(
                `Some rows of ${metadata.tablePath} have no CustomerPool. ${MIGRATION_HELP}`,
            );
        }
    }
}

/**
 * With `synchronize`, refuses to start on a database whose Customers or CustomerGroups have no
 * `poolId` column yet. Synchronizing would add it NOT NULL, which fails on existing rows.
 *
 * @internal
 */
export async function assertNoCustomersWithoutPoolToSynchronize(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    for (const { metadata, column } of poolColumns(queryRunner.connection)) {
        if (
            !(await queryRunner.hasTable(metadata.tablePath)) ||
            (await queryRunner.hasColumn(metadata.tablePath, column.databaseName))
        ) {
            continue;
        }
        const rows = await queryRunner.query(
            `SELECT 1 AS ${esc('found')} FROM ${escTable(queryRunner, metadata.tablePath)} LIMIT 1`,
        );
        if (rows.length) {
            throw new Error(
                `The ${metadata.tablePath} table has rows from before v4, without a CustomerPool. ` +
                    `Set synchronize to false and run the v4 migration instead. ${MIGRATION_HELP}`,
            );
        }
    }
}
