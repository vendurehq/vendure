import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { IsNull, QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { StockLocation } from '../entity/stock-location/stock-location.entity';

import { MigrationSql } from './migration-sql';
import { findPureSellerChannelIds } from './v4_0_seller_channel_table';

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
 * Gives each v3 StockLocation an owner Store and copies v3 `stock_location_channels_channel`
 * memberships into `stock_location_store` (excluding pure Seller channels). Run it after
 * `migrateChannelsToStores()`.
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
    const { manager } = queryRunner;
    const repository = manager.getRepository(StockLocation);
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;

    const hasChannelTable = await sql.hasTable('channel');
    const hasLegacyJoin = await sql.hasTable('stock_location_channels_channel');
    const hasStoreJoin = await sql.hasTable('stock_location_store');

    const channels = hasChannelTable
        ? await sql.rows<{ id: ID; code: string; createdAt: string | Date }>(
              `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}, ${esc('createdAt')} AS ${esc('createdAt')} FROM ${tbl('channel')} ORDER BY ${esc('createdAt')} ASC, ${esc('id')} ASC`,
          )
        : await sql.rows<{ id: ID; code: string; createdAt: string | Date }>(
              `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}, ${esc('createdAt')} AS ${esc('createdAt')} FROM ${tbl('store')} ORDER BY ${esc('createdAt')} ASC, ${esc('id')} ASC`,
          );

    const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE) ?? channels[0];
    if (!defaultChannel) {
        return { migrated: 0, shared: [] };
    }
    const channelById = new Map(
        channels.map(c => [
            String(c.id),
            {
                id: c.id,
                code: c.code,
                createdAt: c.createdAt instanceof Date ? c.createdAt : new Date(c.createdAt),
            },
        ]),
    );
    const pureSellerChannelIds = await findPureSellerChannelIds(manager);

    const legacyLinks = hasLegacyJoin
        ? await sql.rows<{ stockLocationId: ID; channelId: ID }>(
              `SELECT ${esc('stockLocationId')} AS ${esc('stockLocationId')}, ${esc('channelId')} AS ${esc('channelId')} FROM ${tbl('stock_location_channels_channel')}`,
          )
        : [];
    const storeLinks = hasStoreJoin
        ? await sql.rows<{ stockLocationId: ID; storeId: ID }>(
              `SELECT ${esc('stockLocationId')} AS ${esc('stockLocationId')}, ${esc('storeId')} AS ${esc('storeId')} FROM ${tbl('stock_location_store')}`,
          )
        : [];

    const existingStoreLinks = new Set(storeLinks.map(r => `${String(r.stockLocationId)}:${String(r.storeId)}`));
    const channelIdsByLocation = new Map<string, ID[]>();
    for (const link of legacyLinks) {
        const key = String(link.stockLocationId);
        const list = channelIdsByLocation.get(key) ?? [];
        list.push(link.channelId);
        channelIdsByLocation.set(key, list);
    }
    if (!hasLegacyJoin) {
        for (const link of storeLinks) {
            const key = String(link.stockLocationId);
            const list = channelIdsByLocation.get(key) ?? [];
            list.push(link.storeId);
            channelIdsByLocation.set(key, list);
        }
    }

    // Copy any legacy v3 stock_location_channels_channel rows into stock_location_store
    // (excluding pure seller channels which have no Store row)
    if (hasLegacyJoin && hasStoreJoin) {
        const storeRows = await sql.rows<{ id: ID }>(`SELECT ${esc('id')} AS ${esc('id')} FROM ${tbl('store')}`);
        const validStoreIds = new Set(storeRows.map(s => String(s.id)));
        const now = new Date();
        for (const link of legacyLinks) {
            if (pureSellerChannelIds.has(String(link.channelId))) {
                continue;
            }
            const storeId = link.channelId;
            if (!validStoreIds.has(String(storeId))) {
                continue;
            }
            const key = `${String(link.stockLocationId)}:${String(storeId)}`;
            if (!existingStoreLinks.has(key)) {
                await sql.run(
                    `INSERT INTO ${tbl('stock_location_store')} (${esc('createdAt')}, ${esc('updatedAt')}, ${esc('stockLocationId')}, ${esc('storeId')}) VALUES (:now, :now, :stockLocationId, :storeId)`,
                    { now, stockLocationId: link.stockLocationId, storeId },
                );
                existingStoreLinks.add(key);
            }
        }
    }

    const locations = await repository.find({
        where: { ownerStoreId: IsNull(), ownerSellerId: IsNull() },
        order: { id: 'ASC' },
    });
    const shared: SharedStockLocation[] = [];
    for (const location of locations) {
        const locationChannels = (channelIdsByLocation.get(String(location.id)) ?? [])
            .map(id => channelById.get(String(id)))
            .filter((c): c is { id: ID; code: string; createdAt: Date } => c != null)
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const { owner, shared: isShared } = chooseStockLocationOwner(locationChannels, defaultChannel);
        const ownerStoreId = owner.id;
        await repository.update(location.id, { ownerStoreId });
        if (hasStoreJoin && !existingStoreLinks.has(`${String(location.id)}:${String(ownerStoreId)}`)) {
            const now = new Date();
            await sql.run(
                `INSERT INTO ${tbl('stock_location_store')} (${esc('createdAt')}, ${esc('updatedAt')}, ${esc('stockLocationId')}, ${esc('storeId')}) VALUES (:now, :now, :stockLocationId, :storeId)`,
                { now, stockLocationId: location.id, storeId: ownerStoreId },
            );
            existingStoreLinks.add(`${String(location.id)}:${String(ownerStoreId)}`);
        }
        if (isShared) {
            shared.push({
                stockLocationId: location.id,
                name: location.name,
                ownerStoreId,
                storeIds: locationChannels.map(c => c.id),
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
 * The owner of a v3 StockLocation, from its Channels, oldest first: the one Channel other than the
 * default Channel, or, when several others had it, the default Channel if it had it, and
 * otherwise the oldest. `shared` is true when several Channels other than the default one had it.
 * The migration report predicts the owners with it.
 *
 * @internal
 */
export function chooseStockLocationOwner<C extends { id: ID }>(
    channelsOldestFirst: C[],
    defaultChannel: C,
): { owner: C; shared: boolean } {
    const others = channelsOldestFirst.filter(c => !idsAreEqual(c.id, defaultChannel.id));
    const owner =
        others.length === 1
            ? others[0]
            : (channelsOldestFirst.find(c => idsAreEqual(c.id, defaultChannel.id)) ??
              channelsOldestFirst[0] ??
              defaultChannel);
    return { owner, shared: others.length > 1 };
}
