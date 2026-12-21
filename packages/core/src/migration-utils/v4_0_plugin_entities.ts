import { Type } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { DataSource, EntityMetadata, QueryRunner, TableColumn } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { TableUtils } from 'typeorm/schema-builder/util/TableUtils';

import { Logger } from '../config/logger/vendure-logger';
import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';
import { getScopedEntities } from '../entity/scoped-entity-registry';

import { escTable, MigrationSql, withSqliteForeignKeysOff } from './migration-sql';
import {
    defaultChannelJoinTableName,
    findDefaultStore,
    readChannelJoinTable,
    readSellerChannels,
} from './plugin-entity-channels';
import { isPureSellerChannelSql, SELLER_CHANNEL_TABLE } from './seller-channel-record';

type RawId = string | number;

/** The number of conflicting rows named in the warning. The result lists all of them. */
const LOGGED_CONFLICTS = 20;

/**
 * @description
 * Options for {@link migrateStoreAwareEntity}, {@link migrateStoreRecordEntity} and
 * {@link migrateOwnedEntity}.
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export interface PluginEntityMigrationOptions {
    /**
     * @description
     * The name, without the `entityPrefix`, of the v3 join table of the entity's `channels`
     * relation. Besides `channelId` it has one column, with the id of the entity. Pass it when the
     * relation had `@JoinTable({ name })`. When the table does not exist, the helper logs a warning
     * and does nothing, as on a re-run after the v3 tables were dropped.
     *
     * @default the name the naming strategy of the connection gives the join table of a channels relation, such as brand_channels_channel
     */
    channelJoinTable?: string;
    /**
     * @description
     * Where the helper writes its messages, such as the `log` of `migrateChannelsFromV3()`.
     *
     * @default the Vendure Logger
     */
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

const defaultLog: Required<PluginEntityMigrationOptions>['log'] = {
    info: message => Logger.info(message),
    warn: message => Logger.warn(message),
};

/**
 * @description
 * Why a row was left as it was by a plugin entity migration:
 *
 * - `severalChannels`: a Store record in more than one Channel other than the default Channel.
 * - `noChannel`: a Store record in no Channel at all.
 * - `channelWithoutStore`: a row in a Channel which has no Store. Call `migrateChannelsToStores()`
 *   first.
 * - `pureSellerChannelOnly`: a StoreAware row which is only in the Channels of pure Sellers (see
 *   `detectSellerChannels()`), so it gets no Store assignment. Assign it to the Stores which need it.
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export type PluginEntityConflictReason =
    | 'severalChannels'
    | 'noChannel'
    | 'channelWithoutStore'
    | 'pureSellerChannelOnly';

/**
 * @description
 * A row which a plugin entity migration left as it was. Decide what to do with it yourself.
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export interface PluginEntityConflict {
    /** The id of the row. */
    id: string;
    reason: PluginEntityConflictReason;
    /**
     * The Channels of the row which caused the conflict: those other than the default Channel for
     * `severalChannels`, the Channels without a Store for `channelWithoutStore`, and none for
     * `noChannel`.
     */
    channelIds: string[];
}

/**
 * @description
 * The result of {@link migrateStoreAwareEntity}, {@link migrateStoreRecordEntity} and
 * {@link migrateOwnedEntity}.
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export interface PluginEntityMigrationResult {
    /**
     * The rows written: Store assignments for a StoreAware entity, and rows given their Store or
     * their owner Store for a Store record or an Owned entity. A second run writes none.
     */
    migrated: number;
    /** The rows which were left as they are, with the reason. */
    conflicts: PluginEntityConflict[];
}

interface EntityChannels {
    id: RawId;
    /**
     * The row's Channels which have a Store, with the Store, the default Channel's included. A
     * pure Seller's Channel has the Store its SalesChannel moved to. A Channel which was converted
     * to a Seller has the Seller.
     */
    stores: Array<{ channelId: RawId; storeId: RawId; sellerId?: RawId; pureSeller?: boolean }>;
    /** The row's Channels which have no Store. */
    channelsWithoutStore: RawId[];
}

interface PluginEntityContext {
    sql: MigrationSql;
    table: string;
    defaultStoreId: RawId;
    joinTable: string;
    rootColumn: string;
    channelsOf: Map<string, EntityChannels>;
}

/**
 * @description
 * v4.0 data migration for a plugin entity which was `ChannelAware` in v3 and is {@link StoreAware}
 * in v4. Each v3 Channel assignment becomes an assignment to the Channel's Store, which has the
 * Channel's id. The default Channel's assignments are copied too, so the default Store lists what
 * the default Channel did.
 *
 * A row in a Channel without a Store is listed in the result's `conflicts`, and that assignment is
 * not copied. The assignments to the Channel of a pure Seller (see `detectSellerChannels()`) are
 * not copied either: the Seller sells in the marketplace's Stores through its Listings. Call it
 * after `migrateChannelsToStores()`. It can be run again: it copies only the assignments which are
 * missing. It leaves the v3 join table in place.
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * const { conflicts } = await migrateStoreAwareEntity(queryRunner, Brand);
 * ```
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @docsWeight 0
 * @since 4.0.0
 */
export async function migrateStoreAwareEntity(
    queryRunner: QueryRunner,
    entity: Type<any>,
    options: PluginEntityMigrationOptions = {},
): Promise<PluginEntityMigrationResult> {
    const helper = 'migrateStoreAwareEntity';
    const metadata = queryRunner.connection.getMetadata(entity);
    const stores = storesJunction(queryRunner, metadata, helper);
    const context = await readPluginEntity(queryRunner, metadata, helper, options);
    if (!context) {
        return { migrated: 0, conflicts: [] };
    }
    const { sql, joinTable, rootColumn } = context;
    const e = sql.esc;
    // A pure Seller sells in the marketplace's Stores through its Listings, so its Channel's
    // assignments are not copied
    const notAPureSeller = (await sql.hasTable(SELLER_CHANNEL_TABLE))
        ? `AND NOT ${isPureSellerChannelSql(e, sql.tbl(SELLER_CHANNEL_TABLE), `m.${e('channelId')}`)}`
        : '';
    const migrated = await sql.run(
        `INSERT INTO ${stores.table} (${stores.entityId}, ${stores.storeId})
         SELECT m.${rootColumn}, m.${e('channelId')} FROM ${joinTable} m
         WHERE EXISTS (SELECT 1 FROM ${sql.tbl('store')} s WHERE s.${e('id')} = m.${e('channelId')})
         ${notAPureSeller}
         AND NOT EXISTS (
             SELECT 1 FROM ${stores.table} t
             WHERE t.${stores.entityId} = m.${rootColumn} AND t.${stores.storeId} = m.${e('channelId')}
         )`,
    );
    const conflicts: PluginEntityConflict[] = [];
    for (const row of context.channelsOf.values()) {
        if (row.channelsWithoutStore.length) {
            conflicts.push(conflict(row.id, 'channelWithoutStore', row.channelsWithoutStore));
        } else if (row.stores.length && row.stores.every(store => store.pureSeller)) {
            // Only in the Channels of pure Sellers, so it gets no Store at all
            conflicts.push(
                conflict(
                    row.id,
                    'pureSellerChannelOnly',
                    row.stores.map(store => store.channelId),
                ),
            );
        }
    }
    return report(helper, entity, 'Store assignments copied', { migrated, conflicts }, options);
}

/** The storeId column of each StoreRecord entity of the DataSource. */
function storeRecordColumns(
    dataSource: DataSource,
): Array<{ metadata: EntityMetadata; column: ColumnMetadata }> {
    const result: Array<{ metadata: EntityMetadata; column: ColumnMetadata }> = [];
    for (const target of getScopedEntities('storeRecord')) {
        if (!dataSource.hasMetadata(target)) {
            continue;
        }
        const metadata = dataSource.getMetadata(target);
        const column = metadata.findColumnWithPropertyName('storeId');
        if (column) {
            result.push({ metadata, column });
        }
    }
    return result;
}

/**
 * The storeId columns of StoreRecord tables which exist without one: plugin tables from before v4.
 */
async function storeRecordColumnsMissing(
    queryRunner: QueryRunner,
    includeNullable = false,
): Promise<ColumnMetadata[]> {
    const missing: ColumnMetadata[] = [];
    for (const { metadata, column } of storeRecordColumns(queryRunner.connection)) {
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
 * Runs `fn` with the `storeId` columns of StoreRecord entities which the database lacks declared
 * nullable, as the v4 schema migration must add them to a v3 database before
 * {@link migrateStoreRecordEntity} fills them. Columns which already exist keep their definition,
 * so a NOT NULL column is never relaxed. With `includeNullable`, the columns which exist and are
 * nullable stay nullable too, as a schema migration which stopped part way on MySQL or MariaDB left
 * them. The metadata is restored afterwards.
 *
 * @internal
 */
export async function withMissingStoreRecordColumnsNullable<T>(
    dataSource: DataSource,
    fn: (columnsAdded: number) => Promise<T>,
    { includeNullable = false }: { includeNullable?: boolean } = {},
): Promise<T> {
    const queryRunner = dataSource.createQueryRunner();
    let columns: ColumnMetadata[];
    try {
        columns = await storeRecordColumnsMissing(queryRunner, includeNullable);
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
 * v4.0 data migration for a plugin entity which was `ChannelAware` in v3 and is a
 * {@link StoreRecord} in v4. Each row without a `storeId` gets the Store of its one Channel:
 *
 * - The default Channel is ignored, as v3 gave every entity to it, unless it is the row's only
 *   Channel. Then the row goes to the default Channel's Store.
 * - A row in the Channel of a pure Seller (see `detectSellerChannels()`) goes to the Store of the
 *   marketplace, which the Seller's SalesChannel moved to.
 * - A row in several other Channels, in none, or in a Channel without a Store, is not given a
 *   Store. It is listed in the result's `conflicts`, without a guess.
 *
 * The v4 schema migration must add the `storeId` column nullable: add it so in the generated
 * migration, call this helper, and make the column NOT NULL once `conflicts` is empty. Call it
 * after `migrateChannelsToStores()`. It can be run again: it fills only the rows without a
 * `storeId`. It leaves the v3 join table in place.
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * const { conflicts } = await migrateStoreRecordEntity(queryRunner, ShoppingList);
 * ```
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export async function migrateStoreRecordEntity(
    queryRunner: QueryRunner,
    entity: Type<any>,
    options: PluginEntityMigrationOptions = {},
): Promise<PluginEntityMigrationResult> {
    const helper = 'migrateStoreRecordEntity';
    const metadata = queryRunner.connection.getMetadata(entity);
    const storeColumn = shapeColumns(metadata, helper, 'a Store record', ['storeId'])[0];
    const context = await readPluginEntity(queryRunner, metadata, helper, options);
    if (!context) {
        return { migrated: 0, conflicts: [] };
    }
    const { sql, table, defaultStoreId } = context;
    const e = sql.esc;
    const rows = await sql.rows<{ id: RawId }>(
        `SELECT ${e('id')} AS ${e('id')} FROM ${table} WHERE ${storeColumn} IS NULL`,
    );
    const conflicts: PluginEntityConflict[] = [];
    const idsByStore = new IdsByOwner();
    for (const { id } of rows) {
        const channels = context.channelsOf.get(String(id));
        if (!channels) {
            conflicts.push(conflict(id, 'noChannel', []));
            continue;
        }
        if (channels.channelsWithoutStore.length) {
            conflicts.push(conflict(id, 'channelWithoutStore', channels.channelsWithoutStore));
            continue;
        }
        const others = otherStores(channels, defaultStoreId);
        if (others.length > 1) {
            conflicts.push(
                conflict(
                    id,
                    'severalChannels',
                    others.map(o => o.channelId),
                ),
            );
            continue;
        }
        idsByStore.add(others[0]?.storeId ?? defaultStoreId, id);
    }
    const migrated = await idsByStore.update(sql, table, storeColumn, `${storeColumn} IS NULL`);
    return report(helper, entity, 'rows given their Store', { migrated, conflicts }, options);
}

/**
 * Makes the `storeId` column of a StoreRecord plugin entity NOT NULL, as its entity declares it,
 * once every row has a Store. The v4 schema migration adds the column nullable, and
 * {@link migrateStoreRecordEntity} fills it. While a row has no Store, such as a conflict of that
 * helper, the column stays nullable and this returns the number of such rows.
 *
 * @internal
 */
export async function requireStoreRecordStores(queryRunner: QueryRunner, entity: Type<any>): Promise<number> {
    const metadata = queryRunner.connection.getMetadata(entity);
    const column = metadata.findColumnWithPropertyName('storeId');
    const table = await queryRunner.getTable(metadata.tablePath);
    const oldColumn = column && table?.findColumnByName(column.databaseName);
    if (!column || !table || !oldColumn?.isNullable || column.isNullable) {
        return 0;
    }
    const sql = new MigrationSql(queryRunner);
    const [{ n }] = await sql.rows<{ n: unknown }>(
        `SELECT COUNT(*) AS ${sql.esc('n')} FROM ${escTable(queryRunner, metadata.tablePath)}
         WHERE ${sql.esc(column.databaseName)} IS NULL`,
    );
    if (Number(n) > 0) {
        return Number(n);
    }
    // On MySQL and MariaDB this re-declares the column with its type; on SQLite it rebuilds the table
    const newColumn = new TableColumn(
        TableUtils.createTableColumnOptions(column, queryRunner.connection.driver),
    );
    await withSqliteForeignKeysOff(queryRunner, () => queryRunner.changeColumn(table, oldColumn, newColumn));
    return 0;
}

/**
 * @description
 * v4.0 data migration for a plugin entity which was `ChannelAware` in v3 and is {@link Owned} in
 * v4. It applies the rule of the catalog (see `migrateStoreCatalog()`): a row in exactly one
 * Channel other than the default Channel becomes owned by that Channel's Store, or by its Seller
 * when the Channel was converted to a Seller (see `detectSellerChannels()`). Every other row stays
 * global.
 *
 * Only global rows are changed. A row in a Channel without a Store stays global, and is listed in
 * the result's `conflicts`. Call it after `migrateChannelsToStores()`. It can be run again: a row
 * it made owned is not global any more. It leaves the v3 join table in place.
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * await migrateOwnedEntity(queryRunner, Warranty);
 * ```
 *
 * @docsCategory migration
 * @docsPage Plugin entity migrations
 * @since 4.0.0
 */
export async function migrateOwnedEntity(
    queryRunner: QueryRunner,
    entity: Type<any>,
    options: PluginEntityMigrationOptions = {},
): Promise<PluginEntityMigrationResult> {
    const helper = 'migrateOwnedEntity';
    const metadata = queryRunner.connection.getMetadata(entity);
    const [ownerStore, ownerSeller] = shapeColumns(metadata, helper, 'Owned', [
        'ownerStoreId',
        'ownerSellerId',
    ]);
    const context = await readPluginEntity(queryRunner, metadata, helper, options);
    if (!context) {
        return { migrated: 0, conflicts: [] };
    }
    const { sql, table, defaultStoreId } = context;
    const e = sql.esc;
    const globalRows = new Set(
        (
            await sql.rows<{ id: RawId }>(
                `SELECT ${e('id')} AS ${e('id')} FROM ${table}
                 WHERE ${ownerStore} IS NULL AND ${ownerSeller} IS NULL`,
            )
        ).map(row => String(row.id)),
    );
    const conflicts: PluginEntityConflict[] = [];
    const idsByStore = new IdsByOwner();
    const idsBySeller = new IdsByOwner();
    for (const channels of context.channelsOf.values()) {
        if (!globalRows.has(String(channels.id))) {
            continue;
        }
        if (channels.channelsWithoutStore.length) {
            conflicts.push(conflict(channels.id, 'channelWithoutStore', channels.channelsWithoutStore));
            continue;
        }
        const others = otherStores(channels, defaultStoreId);
        if (others.length === 1) {
            // The row of a Seller's Channel goes to the Seller, as its Products do
            const { sellerId, storeId } = others[0];
            if (sellerId != null) {
                idsBySeller.add(sellerId, channels.id);
            } else {
                idsByStore.add(storeId, channels.id);
            }
        }
    }
    const stillGlobal = `${ownerStore} IS NULL AND ${ownerSeller} IS NULL`;
    const migrated =
        (await idsByStore.update(sql, table, ownerStore, stillGlobal)) +
        (await idsBySeller.update(sql, table, ownerSeller, stillGlobal));
    return report(
        helper,
        entity,
        'rows made owned by their Store or Seller',
        { migrated, conflicts },
        options,
    );
}

/**
 * The row's Channels other than the default Channel, with their Stores. The default Store has the
 * default Channel's id. A pure Seller's Channel is kept even when its SalesChannel moved to the
 * default Store.
 */
function otherStores(channels: EntityChannels, defaultStoreId: RawId) {
    return channels.stores.filter(({ channelId }) => String(channelId) !== String(defaultStoreId));
}

/**
 * Row ids grouped by the Store or Seller they go to, written with one UPDATE per owner and chunk.
 */
class IdsByOwner {
    private readonly groups = new Map<string, { ownerId: RawId; ids: RawId[] }>();

    add(ownerId: RawId, id: RawId) {
        const group = this.groups.get(String(ownerId)) ?? { ownerId, ids: [] };
        group.ids.push(id);
        this.groups.set(String(ownerId), group);
    }

    /** Sets the column to each group's owner, on the rows which still match the condition. */
    async update(sql: MigrationSql, table: string, column: string, condition: string): Promise<number> {
        let updated = 0;
        for (const { ownerId, ids } of this.groups.values()) {
            for (const idChunk of chunk(ids, IN_LIST_CHUNK_SIZE)) {
                updated += await sql.run(
                    `UPDATE ${table} SET ${column} = :ownerId WHERE ${sql.esc('id')} IN (:...ids) AND ${condition}`,
                    { ownerId, ids: idChunk },
                );
            }
        }
        return updated;
    }
}

async function readPluginEntity(
    queryRunner: QueryRunner,
    metadata: EntityMetadata,
    helper: string,
    options: PluginEntityMigrationOptions,
): Promise<PluginEntityContext | undefined> {
    const sql = new MigrationSql(queryRunner);
    const e = sql.esc;
    const joinTableName = options.channelJoinTable ?? defaultChannelJoinTableName(queryRunner, metadata);
    const join = await readChannelJoinTable(sql, helper, joinTableName);
    if (!join) {
        (options.log ?? defaultLog).warn(
            `${helper}: ${metadata.name}: there is no ${sql.qualified(joinTableName)} table, so nothing ` +
                'was migrated. Pass channelJoinTable if the v3 join table has another name.',
        );
        return undefined;
    }
    const defaultStore = await findDefaultStore(sql, helper);
    const memberships = await sql.rows<{ rootId: RawId; channelId: RawId; storeId: RawId | null }>(
        `SELECT m.${join.rootColumn} AS ${e('rootId')}, m.${e('channelId')} AS ${e('channelId')},
                s.${e('id')} AS ${e('storeId')}
         FROM ${join.table} m LEFT JOIN ${sql.tbl('store')} s ON s.${e('id')} = m.${e('channelId')}`,
    );
    const sellerChannels = await readSellerChannels(sql);
    const channelsOf = new Map<string, EntityChannels>();
    for (const { rootId, channelId, storeId } of memberships) {
        const key = String(rootId);
        const row = channelsOf.get(key) ?? { id: rootId, stores: [], channelsWithoutStore: [] };
        const seller = sellerChannels.get(String(channelId));
        const resolvedStoreId = seller?.marketplaceStoreId ?? storeId;
        if (resolvedStoreId == null) {
            row.channelsWithoutStore.push(channelId);
        } else {
            row.stores.push({
                channelId,
                storeId: resolvedStoreId,
                sellerId: seller?.sellerId,
                pureSeller: seller?.marketplaceStoreId != null,
            });
        }
        channelsOf.set(key, row);
    }
    return {
        sql,
        table: escTable(queryRunner, metadata.tablePath),
        defaultStoreId: defaultStore.id,
        joinTable: join.table,
        rootColumn: join.rootColumn,
        channelsOf,
    };
}

/**
 * The escaped columns of a shape, after checking that the entity has them.
 */
function shapeColumns(metadata: EntityMetadata, helper: string, shape: string, properties: string[]) {
    const names: string[] = [];
    for (const property of properties) {
        const column = metadata.findColumnWithPropertyName(property);
        if (!column) {
            throw new Error(
                `${helper}: ${metadata.name} is not ${shape}: it has no ${properties.join(' or ')}`,
            );
        }
        names.push(metadata.connection.driver.escape(column.databaseName));
    }
    return names;
}

function storesJunction(queryRunner: QueryRunner, metadata: EntityMetadata, helper: string) {
    const relation = metadata.findRelationWithPropertyPath('stores');
    const junction = relation?.junctionEntityMetadata;
    if (
        !relation?.isManyToMany ||
        !relation.isOwning ||
        !junction ||
        relation.inverseEntityMetadata.name !== 'Store'
    ) {
        throw new Error(
            `${helper}: ${metadata.name} is not StoreAware: it needs a many-to-many stores relation ` +
                'to Store, with the join table on its side',
        );
    }
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    return {
        table: escTable(queryRunner, junction.tablePath),
        entityId: esc(junction.ownerColumns[0].databaseName),
        storeId: esc(junction.inverseColumns[0].databaseName),
    };
}

/** Numeric ids in numeric order, uuids in text order. */
function compareIds(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true });
}

function conflict(id: RawId, reason: PluginEntityConflictReason, channelIds: RawId[]): PluginEntityConflict {
    return {
        id: String(id),
        reason,
        channelIds: channelIds.map(String).sort(compareIds),
    };
}

function report(
    helper: string,
    entity: Type<any>,
    what: string,
    result: PluginEntityMigrationResult,
    { log = defaultLog }: PluginEntityMigrationOptions,
): PluginEntityMigrationResult {
    result.conflicts.sort((a, b) => compareIds(a.id, b.id));
    if (result.conflicts.length) {
        const listed = result.conflicts.slice(0, LOGGED_CONFLICTS).map(c => `${c.id} (${c.reason})`);
        const more = result.conflicts.length - listed.length;
        log.warn(
            `${helper}: ${result.conflicts.length} ${entity.name} rows were left as they are: ` +
                listed.join(', ') +
                (more > 0 ? ` and ${more} more, listed in the result` : ''),
        );
    }
    log.info(`${helper}: ${entity.name}: ${result.migrated} ${what}`);
    return result;
}
