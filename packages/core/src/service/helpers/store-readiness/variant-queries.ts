import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { restrictToChannel } from '../channel-assignment/store-catalog-membership';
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
 * Joins, at the alias `price`, the variant's entries at quantity 1 in the enabled lists of the Store,
 * and in the global lists, in the currency: those that can give it a catalog price there. The
 * resolver's other rules (Markets, validity, targets) are not checked.
 */
// TODO(v4-channels P2-8): the store check reuses the resolver's SQL for the catalog price per Market.
export function joinPriceInCurrency(
    qb: SelectQueryBuilder<ProductVariant>,
    storeId: ID,
    currencyCode: CurrencyCode,
): SelectQueryBuilder<ProductVariant> {
    const lists = qb
        .subQuery()
        .select('priceList.id')
        .from(PriceList, 'priceList')
        .where('priceList.currencyCode = :priceCurrencyCode')
        .andWhere(storePriceListCondition(qb, 'priceList', storeId))
        .getQuery();
    return qb.innerJoin(
        PriceListEntry,
        'price',
        `price.productVariantId = variant.id AND price.minQuantity = 1 AND price.priceListId IN ${lists}`,
        { priceCurrencyCode: currencyCode },
    );
}

/** The number of variants assigned to the Channel, leaving out deleted ones. */
export function countChannelVariants(
    ctx: RequestContext,
    connection: TransactionalConnection,
    channelId: ID,
): Promise<number> {
    return variantsInChannel(ctx, connection, channelId).andWhere('variant.deletedAt IS NULL').getCount();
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
