import { StoreListingStatus } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { idsAreEqual } from '../../../common/utils';
import {
    StoreAssignmentService,
    storeListingStatusOf,
} from '../../../service/helpers/store-assignment/store-assignment.service';
import { RequestContext } from '../../common/request-context';

/**
 * Resolves the Admin API `storeListingStatus` field of a Product or ProductVariant: how the active
 * Store lists it, from its row there (`ProductStore.enabled`, or the shop's Listing) or, for a
 * member without a row, `LISTED`. `null` in a context without a Store. The entities of one request
 * are read together.
 */
export function resolveStoreListingStatus(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    storeAssignmentService: StoreAssignmentService,
    entityType: Type<any>,
    cacheKey: string,
    entity: { id: ID },
): Promise<StoreListingStatus | null> {
    const storeId = ctx.store?.id;
    if (storeId == null) {
        return Promise.resolve(null);
    }
    // The row loaded with a list of the Store's members
    const loaded = storeAssignmentService.getLoadedAssignment<any>(entityType, entity, storeId);
    if (loaded) {
        const { property, listed } = storeAssignmentService.getMetadataOrThrow(entityType).listedWhen;
        return Promise.resolve(storeListingStatusOf(loaded[property], listed));
    }
    return requestContextCache
        .get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, StoreListingStatus>(async ids => {
                    const statuses = await storeAssignmentService.getStoreListingStatuses(
                        ctx,
                        entityType,
                        [...ids],
                        storeId,
                    );
                    return ids.map(id => statuses.get(String(id)) ?? StoreListingStatus.NOT_LISTED);
                }),
        )
        .load(entity.id);
}

/**
 * Resolves the Admin API `storeIds` field of a Product or ProductVariant: the ids of the Stores of
 * which it is a member. In a context which is not global, only the context's Store, if it is one
 * of them. The entities of one request are read together.
 */
export async function resolveStoreIdsOfMember(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    storeAssignmentService: StoreAssignmentService,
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
                    const storeIdsById = await storeAssignmentService.getStoreIdsOfMembers(ctx, entityType, [
                        ...ids,
                    ]);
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
