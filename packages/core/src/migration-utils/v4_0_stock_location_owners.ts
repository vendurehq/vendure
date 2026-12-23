import { ID } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';

import { MigrationSql } from './migration-sql';
import { chooseStockLocationOwner, storeIdOfChannel, V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { isEmptyV3Database } from './v3-empty-database';

/**
 * @description
 * A StockLocation which several Stores use, with the owner which
 * {@link migrateStockLocationOwners} chose.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface SharedStockLocation {
    stockLocationId: ID;
    name: string;
    ownerStoreId: ID;
    storeIds: ID[];
}

/**
 * @description
 * The result of {@link migrateStockLocationOwners}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface StockLocationOwnersMigrationResult {
    /** The number of v3 StockLocations which were given an owner. */
    migrated: number;
    /** Check these: an owner can be changed by hand. */
    shared: SharedStockLocation[];
}

/**
 * @description
 * Gives each v3 StockLocation an owner Store. Run it after `migrateChannelsToStores()`. The Channel
 * assignments stay, and are the Stores which the location serves.
 *
 * The default Channel had every location in v3, so a location in exactly one other Channel belongs
 * to that Channel's Store. A location shared by several is owned by the default Channel's Store if
 * the default Channel had it, and otherwise by the oldest of them.
 *
 * Locations which already have an owner are left alone, so it is safe to run again.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateStockLocationOwners(
    queryRunner: QueryRunner,
): Promise<StockLocationOwnersMigrationResult> {
    // Raw SQL on the v3 tables: Vendure v4 has no Channel entity
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const [defaultChannel] = await sql.rows<{ id: ID }>(
        `SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('channel')} WHERE ${esc('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    if (!defaultChannel) {
        if (await isEmptyV3Database(sql)) {
            return { migrated: 0, shared: [] };
        }
        throw new Error('migrateStockLocationOwners: the database has no default Channel.');
    }
    const locations = await sql.rows<{ id: ID; name: string }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('name')} AS ${esc('name')} FROM ${tbl('stock_location')}
         WHERE ${esc('ownerStoreId')} IS NULL AND ${esc('ownerSellerId')} IS NULL ORDER BY ${esc('id')}`,
    );
    const channelsOf = await loadLocationChannels(
        sql,
        locations.map(l => l.id),
    );
    const shared: SharedStockLocation[] = [];
    for (const location of locations) {
        const channels = channelsOf.get(String(location.id)) ?? [];
        const { owner, shared: isShared } = chooseStockLocationOwner(channels, defaultChannel);
        const ownerStoreId = storeIdOfChannel(owner.id);
        await sql.run(
            `UPDATE ${tbl('stock_location')} SET ${esc('ownerStoreId')} = :ownerStoreId WHERE ${esc('id')} = :id`,
            {
                ownerStoreId,
                id: location.id,
            },
        );
        if (isShared) {
            shared.push({
                stockLocationId: location.id,
                name: location.name,
                ownerStoreId,
                storeIds: channels.map(c => storeIdOfChannel(c.id)),
            });
        }
    }
    for (const location of shared) {
        Logger.info(
            `StockLocation "${location.name}" is used by several Stores and is owned by Store ${String(location.ownerStoreId)}`,
        );
    }
    return { migrated: locations.length, shared };
}

/**
 * The Channels of each StockLocation, oldest first, by location id: from `stock_location_store`,
 * which `migrateStockLocationsToStores()` fills before this step and whose Stores have the ids of
 * their Channels, or else from the v3 join table. None once the tables are gone.
 */
async function loadLocationChannels(
    sql: MigrationSql,
    locationIds: ID[],
): Promise<Map<string, Array<{ id: ID }>>> {
    const { esc, tbl } = sql;
    const result = new Map<string, Array<{ id: ID; createdAt: number }>>();
    const [assignments, channelColumn] = (await sql.hasTable('stock_location_store'))
        ? ['stock_location_store', 'storeId']
        : ['stock_location_channels_channel', 'channelId'];
    if (!locationIds.length || !(await sql.hasTable(assignments))) {
        return result;
    }
    for (const idBatch of chunk(locationIds, IN_LIST_CHUNK_SIZE)) {
        const rows = await sql.rows<{ stockLocationId: ID; id: ID; createdAt: Date | string }>(
            `SELECT a.${esc('stockLocationId')} AS ${esc('stockLocationId')}, c.${esc('id')} AS ${esc('id')},
                c.${esc('createdAt')} AS ${esc('createdAt')}
             FROM ${tbl(assignments)} a
             INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = a.${esc(channelColumn)}
             WHERE a.${esc('stockLocationId')} IN (:...ids) ORDER BY c.${esc('id')}`,
            { ids: idBatch },
        );
        for (const row of rows) {
            const list = result.get(String(row.stockLocationId)) ?? [];
            list.push({ id: row.id, createdAt: new Date(row.createdAt).getTime() });
            result.set(String(row.stockLocationId), list);
        }
    }
    // Stable, so Channels created at the same time stay in the order of their ids
    result.forEach(list => list.sort((a, b) => a.createdAt - b.createdAt));
    return result;
}

export { chooseStockLocationOwner };
