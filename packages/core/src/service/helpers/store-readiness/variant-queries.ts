import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import {
    restrictToChannel,
    storeCatalogConditionOrThrow,
} from '../channel-assignment/store-catalog-membership';
import { storePriceListCondition } from '../price-list/store-price-lists';

/**
 * A query of the variants which the Store of the Channel lists, with or without a Listing, at the
 * alias `variant`.
 */
// TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
export function variantsInChannel(
    ctx: RequestContext,
    connection: TransactionalConnection,
    channelId: ID,
): SelectQueryBuilder<ProductVariant> {
    const qb = connection.getRepository(ctx, ProductVariant).createQueryBuilder('variant');
    restrictToChannel(qb, ProductVariant, 'variant', channelId);
    return qb;
}

/**
 * A subquery of the ids of the lists which can price the Store's variants in the currency: the
 * enabled lists of the Store and the global lists, leaving out those which have ended.
 */
export function storeListsInCurrency(
    qb: SelectQueryBuilder<ProductVariant>,
    storeId: ID,
    currencyCode: CurrencyCode,
): string {
    qb.setParameters({ priceCurrencyCode: currencyCode, priceListsNow: new Date() });
    return qb
        .subQuery()
        .select('priceList.id')
        .from(PriceList, 'priceList')
        .where('priceList.currencyCode = :priceCurrencyCode')
        .andWhere('(priceList.validUntil IS NULL OR priceList.validUntil > :priceListsNow)')
        .andWhere(storePriceListCondition(qb, 'priceList', storeId))
        .getQuery();
}

/**
 * Joins, at the alias `price`, the variant's entries at quantity 1 in the lists of
 * `storeListsInCurrency()`. This is looser than the resolver: such a list may not have started yet,
 * or may be limited to other Markets or to particular buyers.
 */
export function joinPriceInCurrency(
    qb: SelectQueryBuilder<ProductVariant>,
    storeId: ID,
    currencyCode: CurrencyCode,
): SelectQueryBuilder<ProductVariant> {
    return qb.innerJoin(
        PriceListEntry,
        'price',
        `price.productVariantId = variant.id AND price.minQuantity = 1 ` +
            `AND price.priceListId IN ${storeListsInCurrency(qb, storeId, currencyCode)}`,
    );
}

/**
 * The number of variants which the search index has an entry for in each Market of the Store,
 * leaving out deleted ones: the members of the Store's catalog, and the variants which a Seller has
 * an approved Listing for in the Store.
 */
export function countIndexedVariants(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
): Promise<number> {
    const qb = connection.getRepository(ctx, ProductVariant).createQueryBuilder('variant');
    const member = storeCatalogConditionOrThrow(qb, ProductVariant, 'variant', storeId, 'member');
    const sellerListing = qb
        .subQuery()
        .select('1')
        .from(Listing, 'sellerListing')
        .where('sellerListing.productVariantId = variant.id')
        .andWhere('sellerListing.storeId = :sellerListingStoreId')
        .andWhere('sellerListing.sellerId IS NOT NULL')
        .andWhere('sellerListing.status = :sellerListingApproved')
        .getQuery();
    return qb
        .setParameters({ sellerListingStoreId: storeId, sellerListingApproved: ListingStatus.APPROVED })
        .where('variant.deletedAt IS NULL')
        .andWhere(`(${member} OR EXISTS ${sellerListing})`)
        .getCount();
}

/** The IDs of the tax categories that the Channel's variants use. */
export async function findChannelTaxCategoryIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    channelId: ID,
): Promise<ID[]> {
    const rows = await variantsInChannel(ctx, connection, channelId)
        .andWhere('variant.deletedAt IS NULL')
        .select('DISTINCT variant.taxCategoryId', 'taxCategoryId')
        .getRawMany<{ taxCategoryId: ID }>();
    return rows.map(row => row.taxCategoryId).filter(id => id != null);
}

/**
 * The first enabled variant of an enabled product in the Channel that has a price in the given
 * currency, ordered by ID, so repeated checks use the same one.
 */
export async function findSampleVariant(
    ctx: RequestContext,
    connection: TransactionalConnection,
    channelId: ID,
    currencyCode: CurrencyCode,
): Promise<ProductVariant | undefined> {
    // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
    const variant = await joinPriceInCurrency(
        variantsInChannel(ctx, connection, channelId).innerJoin('variant.product', 'product'),
        channelId,
        currencyCode,
    )
        .andWhere('variant.deletedAt IS NULL')
        .andWhere('variant.enabled = :enabled', { enabled: true })
        .andWhere('product.deletedAt IS NULL')
        .andWhere('product.enabled = :enabled', { enabled: true })
        .orderBy('variant.id', 'ASC')
        .getOne();
    return variant ?? undefined;
}
