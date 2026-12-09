import { ID, Type } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { idsAreEqual } from '../../../common/utils';
import { Channel } from '../../../entity/channel/channel.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { RequestContext } from '../../common/request-context';

/**
 * Resolves the Admin API `enabledInChannel` field of a Product or ProductVariant: whether the
 * Store of the active Channel lists it, from its row there (`ProductStore.enabled`, or an `APPROVED`
 * Listing), or, for an entity listed without a row, `true`. `false` if it is not listed. The
 * entities of one request are read together.
 */
export function resolveEnabledInStore(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    channelAssignmentService: ChannelAssignmentService,
    entityType: Type<any>,
    cacheKey: string,
    entity: { id: ID },
): Promise<boolean> {
    // The row loaded with a list of the Store's entities
    const loaded = channelAssignmentService.getLoadedAssignment<any>(entityType, entity, ctx.storeId);
    if (loaded) {
        const { property, listed } = channelAssignmentService.getMetadataOrThrow(entityType).listedWhen;
        return Promise.resolve(loaded[property] === listed);
    }
    return requestContextCache
        .get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, boolean>(async ids => {
                    const listed = await channelAssignmentService.getIdsListedInStore(
                        ctx,
                        entityType,
                        [...ids],
                        ctx.storeId,
                    );
                    return ids.map(id => listed.has(String(id)));
                }),
        )
        .load(entity.id);
}

/**
 * Resolves the Admin API `channels` field of a Product or ProductVariant: the Channels of the
 * Stores of which it is a member. In a Store context, only the active Channel, if it is one of them.
 * The entities of one request are read together.
 */
export async function resolveChannelsOfMember(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    channelAssignmentService: ChannelAssignmentService,
    entityType: Type<any>,
    cacheKey: string,
    entityId: ID,
): Promise<Channel[]> {
    const channels = await requestContextCache
        .get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, Channel[]>(async ids => {
                    const channelsById = await channelAssignmentService.getChannelsOfMembers(
                        ctx,
                        entityType,
                        [...ids],
                    );
                    return ids.map(id => channelsById.get(String(id)) ?? []);
                }),
        )
        .load(entityId);
    // TODO(v4-channels P11-2): the entity's rows point at Stores; the field lists the Channels of those Stores until Channel is removed.
    return channels.filter(channel =>
        ctx.isGlobal ? true : ctx.store != null && idsAreEqual(channel.id, ctx.store.id),
    );
}

/**
 * Resolves the Admin API `storeIds` field of a Product or ProductVariant: the ids of the Stores of
 * which it is a member. In a context which is not global, only the context's Store, if it is one
 * of them. The entities of one request are read together.
 */
export async function resolveStoreIdsOfMember(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    channelAssignmentService: ChannelAssignmentService,
    entityType: Type<any>,
    cacheKey: string,
    entityId: ID,
): Promise<ID[]> {
    const storeIds = await requestContextCache
        .get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, string[]>(async ids => {
                    const storeIdsById = await channelAssignmentService.getStoreIdsOfMembers(
                        ctx,
                        entityType,
                        [...ids],
                    );
                    return ids.map(id => storeIdsById.get(String(id)) ?? []);
                }),
        )
        .load(entityId);
    if (ctx.isGlobal) {
        return storeIds;
    }
    const storeId = ctx.store?.id;
    return storeIds.filter(id => storeId != null && idsAreEqual(id, storeId));
}
