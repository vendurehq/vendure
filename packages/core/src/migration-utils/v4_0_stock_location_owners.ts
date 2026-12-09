import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { IsNull, QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { Channel } from '../entity/channel/channel.entity';
import { StockLocation } from '../entity/stock-location/stock-location.entity';
import { getStoreIdOfChannel } from '../service/helpers/utils/owner-scope';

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
    const { manager } = queryRunner;
    const repository = manager.getRepository(StockLocation);
    const defaultChannel = await manager
        .getRepository(Channel)
        .findOneOrFail({ where: { code: DEFAULT_CHANNEL_CODE } });
    const locations = await repository.find({
        where: { ownerStoreId: IsNull(), ownerSellerId: IsNull() },
        relations: { channels: true },
        order: { id: 'ASC' },
    });
    const shared: SharedStockLocation[] = [];
    for (const location of locations) {
        const channels = [...location.channels].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const { owner, shared: isShared } = chooseStockLocationOwner(channels, defaultChannel);
        const ownerStoreId = getStoreIdOfChannel(owner.id);
        await repository.update(location.id, { ownerStoreId });
        if (isShared) {
            shared.push({
                stockLocationId: location.id,
                name: location.name,
                ownerStoreId,
                storeIds: channels.map(c => getStoreIdOfChannel(c.id)),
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
