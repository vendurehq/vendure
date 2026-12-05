import { OwnerInput, Permission } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { ChannelAware, Owned } from '../../../common/types/common-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { ChannelService } from '../../services/channel.service';
import { OwnerAccessChecker } from '../owner-access-checker/owner-access-checker';

import { getAdminReadChannelId, getOwnerChannelIds, hasSameOwner, OwnerColumnValues } from './owner-scope';

type OwnedChannelAware = Owned & ChannelAware & VendureEntity;

/**
 * Moves an entity which a Store or Seller owns to the owner given in an update input, with its
 * Channel assignment. Returns the previous owner if it changed, and `undefined` otherwise.
 *
 * @internal
 */
export async function changeOwner<T extends OwnedChannelAware>(
    ctx: RequestContext,
    deps: {
        connection: TransactionalConnection;
        channelService: ChannelService;
        ownerAccessChecker: OwnerAccessChecker;
    },
    entityType: Type<T>,
    entity: T,
    input: OwnerInput | null | undefined,
    permissions: Permission[],
): Promise<OwnerColumnValues | undefined> {
    if (!input) {
        return;
    }
    const previous = { ownerStoreId: entity.ownerStoreId, ownerSellerId: entity.ownerSellerId };
    const owner = await deps.ownerAccessChecker.resolveCreateOwner(ctx, input, permissions, {
        neverGlobal: true,
    });
    if (hasSameOwner(previous, owner)) {
        return;
    }
    await deps.connection.getRepository(ctx, entityType).update(entity.id, owner as any);
    const channelIds = getOwnerChannelIds(owner);
    if (channelIds.length) {
        await deps.channelService.assignToChannels(ctx, entityType, entity.id, channelIds);
    }
    const previousChannelIds = getOwnerChannelIds(previous);
    if (previousChannelIds.length) {
        await deps.channelService.removeFromChannels(ctx, entityType, entity.id, previousChannelIds);
    }
    return previous;
}

/**
 * The entities with the ids which the context may assign to a Channel. A Seller's are assigned to
 * none, so they can't be.
 *
 * @internal
 */
export async function findOwnedForAssignment<T extends OwnedChannelAware>(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entityType: Type<T>,
    ids: ID[],
): Promise<T[]> {
    // Source entities must be visible in the active Channel (GHSA-422x-jq57-j238).
    const channelId = getAdminReadChannelId(ctx);
    const entities =
        channelId == null
            ? await connection.getRepository(ctx, entityType).find({ where: { id: In(ids) } as any })
            : await connection.findByIdsInChannel(ctx, entityType, ids, channelId, {});
    return entities.filter(entity => entity.ownerSellerId == null);
}
