import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../../api/common/request-context';
import type { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import type { BuyerTargetScope } from '../../../config/catalog/buyer-target-strategy';
import type { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';

/**
 * Returns the ids of the Stores in which the Seller has at least one `APPROVED` Listing: the
 * Stores the Seller sells in. Cached for the request.
 *
 * @internal Injectables use `ListingService.getStoreIdsOfSeller()`.
 */
export function getStoreIdsOfSeller(
    ctx: RequestContext,
    connection: TransactionalConnection,
    cache: RequestContextCacheService,
    sellerId: ID,
): Promise<ID[]> {
    // TODO(v4-channels P6-1): provisional (Q9), a Seller reaches the Stores of its approved Listings, computed per request.
    return cache.get(ctx, `ListingService.storeIdsOfSeller:${String(sellerId)}`, () =>
        connection
            .getRepository(ctx, Listing)
            .createQueryBuilder('listing')
            .select('DISTINCT listing.storeId', 'storeId')
            .where('listing.sellerId = :sellerId', { sellerId })
            .andWhere('listing.status = :approved', { approved: ListingStatus.APPROVED })
            .getRawMany<{ storeId: ID }>()
            .then(rows => rows.map(row => row.storeId)),
    );
}

/**
 * Returns the ids of the Stores within reach of a list's owner, whose buyers it may target: the
 * owner Store, or the Stores a Seller sells in (see {@link getStoreIdsOfSeller}). `undefined` for a
 * global owner, which reaches every Store.
 *
 * @internal
 */
export async function getStoreIdsInReach(
    ctx: RequestContext,
    connection: TransactionalConnection,
    cache: RequestContextCacheService,
    { storeId, sellerId }: BuyerTargetScope,
): Promise<ID[] | undefined> {
    if (sellerId != null) {
        return getStoreIdsOfSeller(ctx, connection, cache, sellerId);
    }
    return storeId != null ? [storeId] : undefined;
}
