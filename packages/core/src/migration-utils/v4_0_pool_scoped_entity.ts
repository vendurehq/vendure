import { Type } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';
import { isPoolScoped } from '../connection/scope/pool-scope';
import type { StoreLink } from '../entity/store-link/store-link.entity';
import { getStoreLinkOptions } from '../service/helpers/store-link/store-link-visibility';

import { escTable, MigrationSql } from './migration-sql';
import { columnName, readChannelJoinTable, readSellerChannels } from './plugin-entity-channels';
import { findDefaultStore } from './v3-empty-database';

const HELPER = 'migratePoolScopedEntity';

type RawId = string | number;

/**
 * @description
 * Options for {@link migratePoolScopedEntity}.
 *
 * @docsCategory migration
 * @docsPage migratePoolScopedEntity
 * @since 4.0.0
 */
export interface PoolScopedEntityMigrationOptions {
    /**
     * @description
     * The name, without the `entityPrefix`, of the v3 join table of the entity's `channels`
     * relation, such as `buyer_account_channels_channel`. Besides `channelId` it has one column,
     * with the id of the entity.
     */
    channelJoinTable: string;
    /**
     * @description
     * The {@link StoreLink} subclass of the entity. With it, each Channel of a row becomes a link
     * to the Channel's Store.
     */
    linkEntity?: Type<StoreLink>;
}

/**
 * @description
 * The result of {@link migratePoolScopedEntity}.
 *
 * @docsCategory migration
 * @docsPage migratePoolScopedEntity
 * @since 4.0.0
 */
export interface PoolScopedEntityMigrationResult {
    /** The rows which were given the pool of their Channels. */
    assigned: number;
    /** The Store links written. */
    linked: number;
    /**
     * Rows whose Channels have Stores in more than one pool, or whose Channels have no Store, with
     * no `poolIds`. They are left as they are: decide which pool each belongs to, or copy it,
     * yourself.
     */
    conflicts: Array<{ id: string; poolIds: string[] }>;
}

/**
 * @description
 * v4.0 data migration for a plugin entity which was `ChannelAware` in v3 and is {@link PoolScoped}
 * in v4. Each row goes to the pool of the Stores of its Channels, and, with a `linkEntity`, is
 * linked to those Stores.
 *
 * - The memberships of the default Channel are ignored, as v3 gave them to every entity. A row
 *   with no other Channel keeps its pool, or goes to the pool of the default Channel's Store, and
 *   is not linked.
 * - A row whose Channels are on **one** pool goes to that pool and is linked to each of those
 *   Stores.
 * - The Channel of a pure Seller (see `detectSellerChannels()`) counts as the Store which its
 *   SalesChannel moved to, as `migrateStoreRecordEntity()` counts it. This is also so when that is
 *   the default Channel's Store: v3 did not give the Seller's Channel to every entity, so the row is
 *   linked to that Store.
 * - A row whose Channels are on **several** pools is not split. It is listed in the result's
 *   `conflicts`, and nothing is linked for it. So is a row whose Channels have no Store.
 *
 * Call it after `migrateChannelsToStores()` and `migrateCustomersToPools()`, which moves Stores to
 * their pools, and after the Channels of Sellers are converted, as `migrateChannelsFromV3()` does.
 *
 * It can be run again. It leaves the v3 join table in place.
 *
 * @example
 * ```ts
 * await migrateChannelsToStores(queryRunner);
 * await migrateCustomersToPools(queryRunner);
 * const { conflicts } = await migratePoolScopedEntity(queryRunner, BuyerAccount, {
 *     channelJoinTable: 'buyer_account_channels_channel',
 *     linkEntity: BuyerAccountStore,
 * });
 * ```
 *
 * @docsCategory migration
 * @docsPage migratePoolScopedEntity
 * @docsWeight 0
 * @since 4.0.0
 */
export async function migratePoolScopedEntity(
    queryRunner: QueryRunner,
    entity: Type<any>,
    options: PoolScopedEntityMigrationOptions,
): Promise<PoolScopedEntityMigrationResult> {
    const sql = new MigrationSql(queryRunner);
    const e = sql.esc;
    const result: PoolScopedEntityMigrationResult = { assigned: 0, linked: 0, conflicts: [] };
    const metadata = queryRunner.connection.getMetadata(entity);
    if (!isPoolScoped(metadata)) {
        throw new Error(`migratePoolScopedEntity: ${entity.name} is not PoolScoped`);
    }
    const join = await readChannelJoinTable(sql, HELPER, options.channelJoinTable);
    if (!join) {
        return result;
    }
    const joinTable = join.table;
    const rootColumn = join.rootColumn;
    const table = escTable(queryRunner, metadata.tablePath);
    const poolColumn = e(columnName(metadata, 'poolId', HELPER));
    const defaultStore = await findDefaultStore(sql, HELPER, metadata.tablePath);
    if (!defaultStore) {
        return result;
    }

    // A pure Seller's Channel has no Store: its rows go to the Store its SalesChannel moved to, as
    // migrateStoreRecordEntity() gives them
    const sellerChannels = await readSellerChannels(sql);
    const stores = new Map(
        (
            await sql.rows<{ id: RawId; poolId: RawId }>(
                `SELECT ${e('id')} AS ${e('id')}, ${e('poolId')} AS ${e('poolId')} FROM ${sql.tbl('store')}`,
            )
        ).map(store => [String(store.id), store]),
    );
    const memberships = await sql.rows<{ rootId: RawId; channelId: RawId }>(
        `SELECT m.${rootColumn} AS ${e('rootId')}, m.${e('channelId')} AS ${e('channelId')}
         FROM ${joinTable} m WHERE m.${e('channelId')} <> :defaultStoreId`,
        { defaultStoreId: defaultStore.id },
    );
    const storesByRoot = new Map<
        string,
        { rootId: RawId; stores: Map<string, { id: RawId; poolId: RawId }> }
    >();
    for (const { rootId, channelId } of memberships) {
        const entry = storesByRoot.get(String(rootId)) ?? { rootId, stores: new Map() };
        const storeId = sellerChannels.get(String(channelId))?.marketplaceStoreId ?? channelId;
        const store = stores.get(String(storeId));
        if (store) {
            entry.stores.set(String(store.id), store);
        }
        storesByRoot.set(String(rootId), entry);
    }
    const rootsByPool = new Map<
        string,
        { poolId: RawId; roots: Array<{ rootId: RawId; storeIds: RawId[] }> }
    >();
    for (const { rootId, stores: rootStores } of storesByRoot.values()) {
        const poolIds = [...new Set([...rootStores.values()].map(store => String(store.poolId)))];
        // In several pools, or only in Channels without a Store
        if (poolIds.length !== 1) {
            const sortedPoolIds = poolIds.sort((a, b) => a.localeCompare(b));
            result.conflicts.push({ id: String(rootId), poolIds: sortedPoolIds });
            continue;
        }
        const [first] = rootStores.values();
        const group = rootsByPool.get(poolIds[0]) ?? { poolId: first.poolId, roots: [] };
        group.roots.push({ rootId, storeIds: [...rootStores.values()].map(store => store.id) });
        rootsByPool.set(poolIds[0], group);
    }

    const link = options.linkEntity && linkColumns(queryRunner, options.linkEntity);
    for (const { poolId, roots } of rootsByPool.values()) {
        for (const idChunk of chunk(roots, IN_LIST_CHUNK_SIZE)) {
            const ids = idChunk.map(root => root.rootId);
            await sql.run(`UPDATE ${table} SET ${poolColumn} = :poolId WHERE ${e('id')} IN (:...ids)`, {
                poolId,
                ids,
            });
            result.assigned += ids.length;
            if (link) {
                result.linked += await writeLinks(sql, link, idChunk);
            }
        }
    }
    // Rows which no Channel gives a pool, when migrateCustomersToPools() has not given them one
    await sql.run(
        `UPDATE ${table} SET ${poolColumn} = :poolId WHERE ${poolColumn} IS NULL AND ${e('id')} NOT IN (
             SELECT m.${rootColumn} FROM ${joinTable} m WHERE m.${e('channelId')} <> :defaultStoreId
         )`,
        { poolId: defaultStore.poolId, defaultStoreId: defaultStore.id },
    );
    if (result.conflicts.length) {
        Logger.warn(
            `migratePoolScopedEntity: ${result.conflicts.length} ${entity.name} rows have Channels in ` +
                `several pools, or only Channels without a Store, and were left as they are: ids ${result.conflicts.map(c => c.id).join(', ')}`,
        );
    }
    Logger.info(
        `migratePoolScopedEntity: ${entity.name}: ${result.assigned} rows given a pool, ` +
            `${result.linked} Store links written`,
    );
    return result;
}

/** Writes the Store links which the rows lack, and returns how many. */
async function writeLinks(
    sql: MigrationSql,
    link: ReturnType<typeof linkColumns>,
    roots: Array<{ rootId: RawId; storeIds: RawId[] }>,
): Promise<number> {
    const e = sql.esc;
    const existing = new Set(
        (
            await sql.rows<{ rootId: RawId; storeId: RawId }>(
                `SELECT ${link.rootId} AS ${e('rootId')}, ${link.storeId} AS ${e('storeId')}
                 FROM ${link.table} WHERE ${link.rootId} IN (:...ids)`,
                { ids: roots.map(root => root.rootId) },
            )
        ).map(row => `${String(row.rootId)}:${String(row.storeId)}`),
    );
    const missing = roots.flatMap(({ rootId, storeIds }) =>
        storeIds
            .filter(storeId => !existing.has(`${String(rootId)}:${String(storeId)}`))
            .map(storeId => ({ rootId, storeId })),
    );
    let written = 0;
    for (const idChunk of chunk(missing, IN_LIST_CHUNK_SIZE)) {
        const parameters: Record<string, RawId> = {};
        const values = idChunk.map(({ rootId, storeId }, i) => {
            parameters[`root${i}`] = rootId;
            parameters[`store${i}`] = storeId;
            return `(:root${i}, :store${i})`;
        });
        written += await sql.run(
            `INSERT INTO ${link.table} (${link.rootId}, ${link.storeId}) VALUES ${values.join(', ')}`,
            parameters,
        );
    }
    return written;
}

function linkColumns(queryRunner: QueryRunner, linkEntity: Type<StoreLink>) {
    const metadata = queryRunner.connection.getMetadata(linkEntity);
    const column = (property: string) =>
        queryRunner.connection.driver.escape(columnName(metadata, property, HELPER));
    return {
        table: escTable(queryRunner, metadata.tablePath),
        rootId: column(`${getStoreLinkOptions(linkEntity).entityProperty}Id`),
        storeId: column('storeId'),
    };
}
