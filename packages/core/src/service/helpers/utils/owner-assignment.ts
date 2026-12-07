import { OwnerInput, Permission } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { FindOptionsWhere, In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { ChannelAware, Owned } from '../../../common/types/common-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Channel } from '../../../entity/channel/channel.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { ChangeChannelEvent } from '../../../event-bus/events/change-channel-event';
import { ChannelService } from '../../services/channel.service';
import { OwnerAccessChecker, STORE_OR_SELLER_OWNED } from '../owner-access-checker/owner-access-checker';

import {
    getAdminReadChannelId,
    getOwnerChannelIds,
    hasSameOwner,
    OwnerColumnValues,
    readsEveryOwner,
} from './owner-scope';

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
    const owner = await deps.ownerAccessChecker.resolveCreateOwner(
        ctx,
        input,
        permissions,
        STORE_OR_SELLER_OWNED,
    );
    if (hasSameOwner(previous, owner)) {
        return;
    }
    await deps.connection.bulkUpdate(ctx, entityType, { id: entity.id } as FindOptionsWhere<T>, owner as any);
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
 * none, so a Seller-owned id throws.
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
    const entities = readsEveryOwner(ctx)
        ? await connection.getRepository(ctx, entityType).find({ where: { id: In(ids) } as any })
        : await connection.findByIdsInChannel(ctx, entityType, ids, channelId, {});
    if (entities.some(entity => entity.ownerSellerId != null)) {
        throw new UserInputError('error.seller-owned-cannot-be-assigned-to-channel');
    }
    return entities;
}

/**
 * Assigns a new, unsaved entity to its owner's Channel and publishes the event which
 * `ChannelService.assignToCurrentChannel()` publishes. That method is not used, because it also
 * assigns the default Channel, whose shop would then offer another Store's or Seller's row.
 *
 * @internal
 */
export async function assignToOwnerChannel(
    ctx: RequestContext,
    eventBus: EventBus,
    entity: OwnedChannelAware,
    owner: OwnerColumnValues,
): Promise<void> {
    const channelIds = getOwnerChannelIds(owner);
    entity.channels = channelIds.map(id => ({ id })) as Channel[];
    if (channelIds.length) {
        // TODO(v4-channels P11-2): ChangeChannelEvent goes with Channel.
        await eventBus.publish(new ChangeChannelEvent(ctx, entity, channelIds, 'assigned'));
    }
}
