import { ListingStatus } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import type { RequestContext } from '../../../api/common/request-context';
import type { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import type { BuyerTargetScope } from '../../../config/catalog/buyer-target-strategy';
import type { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

/**
 * @description
 * Limits a query of Listings at `alias` to the offers by which a Seller sells in a Store: a
 * Seller's `LISTED` Listing of a ProductVariant which is not deleted. Pass `sellerId` for the
 * offers of one Seller. `StoreService.sellerSellsInStore()`, {@link getStoreIdsOfSeller} and the
 * Seller offers of the Store catalog use it, so they agree on where a Seller sells.
 *
 * @internal
 */
export function whereSellerSells<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    sellerId?: ID,
): SelectQueryBuilder<T> {
    const variantAlias = `${alias}__sellsvariant`;
    const live = qb
        .subQuery()
        .select('1')
        .from(ProductVariant, variantAlias)
        .where(`${variantAlias}.id = ${alias}.productVariantId`)
        .andWhere(`${variantAlias}.deletedAt IS NULL`);
    if (sellerId != null) {
        qb.andWhere(`${alias}.sellerId = :${alias}__sellsSellerId`, {
            [`${alias}__sellsSellerId`]: sellerId,
        });
    } else {
        qb.andWhere(`${alias}.sellerId IS NOT NULL`);
    }
    return qb
        .andWhere(`${alias}.status = :${alias}__sellsListed`, {
            [`${alias}__sellsListed`]: ListingStatus.LISTED,
        })
        .andWhere(`EXISTS ${live.getQuery()}`);
}

/**
 * Returns the ids of the Stores in which the Seller sells (see {@link whereSellerSells}). Cached
 * for the request.
 *
 * @internal Injectables use `ListingService.getStoreIdsOfSeller()`.
 */
export function getStoreIdsOfSeller(
    ctx: RequestContext,
    connection: TransactionalConnection,
    cache: RequestContextCacheService,
    sellerId: ID,
): Promise<ID[]> {
    return cache.get(ctx, `ListingService.storeIdsOfSeller:${String(sellerId)}`, () =>
        whereSellerSells(
            connection
                .getRepository(ctx, Listing)
                .createQueryBuilder('listing')
                .select('DISTINCT listing.storeId', 'storeId'),
            'listing',
            sellerId,
        )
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
