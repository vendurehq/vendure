import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { Type } from '@vendure/common/lib/shared-types';
import { EntityMetadata, QueryRunner } from 'typeorm';
import type { StoreLink } from '../entity/store-link/store-link.entity';

import { Logger } from '../config/logger/vendure-logger';
import { getStoreLinkOptions } from '../service/helpers/store-link/store-link-visibility';
import { isPoolScoped } from '../service/helpers/utils/pool-scope';

import { escTable, MigrationSql } from './migration-sql';

const CHUNK_SIZE = 500;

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
     * Rows whose Channels have Stores in more than one pool. They are left as they are: decide
     * which pool each belongs to, or copy it, yourself.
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
 * - A row whose Channels are on **several** pools is not split. It is listed in the result's
 *   `conflicts`, and nothing is linked for it.
 *
 * Call it after `migrateChannelsToStores()` and `migrateCustomersToPools()`, which moves Stores to
 * their pools. It can be run again. It leaves the v3 join table in place.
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
    if (!(await sql.hasTable(options.channelJoinTable))) {
        return result;
    }
    const rootColumns = (await sql.columns(options.channelJoinTable)).filter(name => name !== 'channelId');
    if (rootColumns.length !== 1) {
        throw new Error(
            `migratePoolScopedEntity: expected ${options.channelJoinTable} to have the columns channelId ` +
                'and one other, the id of the entity',
        );
    }
    const joinTable = sql.tbl(options.channelJoinTable);
    const rootColumn = e(rootColumns[0]);
    const table = escTable(queryRunner, metadata.tablePath);
    const poolColumn = e(columnName(metadata, 'poolId'));

    const [defaultStore] = await sql.rows<{ id: string | number; poolId: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')}, s.${e('poolId')} AS ${e('poolId')}
         FROM ${sql.tbl('channel')} c INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = c.${e('id')}
         WHERE c.${e('code')} = :code`,
        { code: DEFAULT_CHANNEL_CODE },
    );
    if (!defaultStore) {
        throw new Error(
            'migratePoolScopedEntity: the default Channel has no Store. Call migrateChannelsToStores() first.',
        );
    }

    const memberships = await sql.rows<{ rootId: string | number; poolId: string | number }>(
        `SELECT m.${rootColumn} AS ${e('rootId')}, s.${e('poolId')} AS ${e('poolId')}
         FROM ${joinTable} m INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = m.${e('channelId')}
         WHERE m.${e('channelId')} <> :defaultStoreId`,
        { defaultStoreId: defaultStore.id },
    );
    const poolsByRoot = new Map<string | number, Set<string | number>>();
    for (const { rootId, poolId } of memberships) {
        poolsByRoot.set(rootId, (poolsByRoot.get(rootId) ?? new Set()).add(poolId));
    }
    const rootsByPool = new Map<string | number, Array<string | number>>();
    for (const [rootId, poolIds] of poolsByRoot) {
        if (poolIds.size > 1) {
            const sortedPoolIds = [...poolIds].map(String).sort((a, b) => a.localeCompare(b));
            result.conflicts.push({ id: String(rootId), poolIds: sortedPoolIds });
            continue;
        }
        const [poolId] = poolIds;
        rootsByPool.set(poolId, [...(rootsByPool.get(poolId) ?? []), rootId]);
    }

    const link = options.linkEntity && linkColumns(queryRunner, options.linkEntity);
    for (const [poolId, rootIds] of rootsByPool) {
        for (let i = 0; i < rootIds.length; i += CHUNK_SIZE) {
            const ids = rootIds.slice(i, i + CHUNK_SIZE);
            await sql.run(`UPDATE ${table} SET ${poolColumn} = :poolId WHERE ${e('id')} IN (:...ids)`, {
                poolId,
                ids,
            });
            result.assigned += ids.length;
            if (link) {
                result.linked += await sql.run(
                    `INSERT INTO ${link.table} (${link.rootId}, ${link.storeId})
                     SELECT m.${rootColumn}, m.${e('channelId')} FROM ${joinTable} m
                     WHERE m.${rootColumn} IN (:...ids) AND m.${e('channelId')} <> :defaultStoreId
                     AND EXISTS (SELECT 1 FROM ${sql.tbl('store')} s WHERE s.${e('id')} = m.${e('channelId')})
                     AND NOT EXISTS (
                         SELECT 1 FROM ${link.table} t
                         WHERE t.${link.rootId} = m.${rootColumn} AND t.${link.storeId} = m.${e('channelId')}
                     )`,
                    { ids, defaultStoreId: defaultStore.id },
                );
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
                `several pools and were left as they are: ids ${result.conflicts.map(c => c.id).join(', ')}`,
        );
    }
    Logger.info(
        `migratePoolScopedEntity: ${entity.name}: ${result.assigned} rows given a pool, ` +
            `${result.linked} Store links written`,
    );
    return result;
}

function linkColumns(queryRunner: QueryRunner, linkEntity: Type<StoreLink>) {
    const metadata = queryRunner.connection.getMetadata(linkEntity);
    const column = (property: string) => queryRunner.connection.driver.escape(columnName(metadata, property));
    return {
        table: escTable(queryRunner, metadata.tablePath),
        rootId: column(`${getStoreLinkOptions(linkEntity).entityProperty}Id`),
        storeId: column('storeId'),
    };
}

function columnName(metadata: EntityMetadata, property: string): string {
    const column = metadata.findColumnWithPropertyName(property);
    if (!column) {
        throw new Error(`migratePoolScopedEntity: ${metadata.name} has no ${property} column`);
    }
    return column.databaseName;
}
