import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { variantOfferedInStoreCondition } from '../../../connection/scope/store-catalog-membership';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { storePriceListCondition } from '../price-list/store-price-lists';
import type { PriceListResolutionScope } from '../price-resolver/price-resolver';
import { catalogGateFailsCondition } from '../store-enabled-checker/catalog-gates';

/**
 * A query of the variants which the Store lists, with or without a Listing, at the alias `variant`.
 */
export function variantsInStore(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
): SelectQueryBuilder<ProductVariant> {
    const qb = connection.getRepository(ctx, ProductVariant).createQueryBuilder('variant');
    qb.andWhere(variantOfferedInStoreCondition(qb, 'variant', storeId));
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
 * The number of variants which the search index has a row for in each Market of the Store: those
 * offered in the Store, leaving out deleted variants and the variants of deleted Products, as the
 * indexer does.
 */
export function countIndexedVariants(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
): Promise<number> {
    const qb = connection
        .getRepository(ctx, ProductVariant)
        .createQueryBuilder('variant')
        .innerJoin('variant.product', 'product');
    return qb
        .where('variant.deletedAt IS NULL')
        .andWhere('product.deletedAt IS NULL')
        .andWhere(variantOfferedInStoreCondition(qb, 'variant', storeId))
        .getCount();
}

/** The IDs of the tax categories that the Store's variants use. */
export async function findStoreTaxCategoryIds(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
): Promise<ID[]> {
    const rows = await variantsInStore(ctx, connection, storeId)
        .andWhere('variant.deletedAt IS NULL')
        .select('DISTINCT variant.taxCategoryId', 'taxCategoryId')
        .getRawMany<{ taxCategoryId: ID }>();
    return rows.map(row => row.taxCategoryId).filter(id => id != null);
}

/**
 * The first enabled variant of an enabled product in the Store that has a price in the given
 * currency, ordered by ID, so repeated checks use the same one.
 */
export async function findSampleVariant(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    currencyCode: CurrencyCode,
): Promise<ProductVariant | undefined> {
    const variant = await joinPriceInCurrency(
        variantsInStore(ctx, connection, storeId).innerJoin('variant.product', 'product'),
        storeId,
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

/** The variants which the Store lists, at the alias `variant`, without the deleted ones. */
export function listedVariants(ctx: RequestContext, connection: TransactionalConnection, storeId: ID) {
    return variantsInStore(ctx, connection, storeId).andWhere('variant.deletedAt IS NULL');
}

/**
 * A query of the listed variants without a catalog price in the Market, at the alias `variant`,
 * which resolves no price. A variant has one exactly when it has a fixed entry at quantity 1 in a
 * public list which applies: a percentage only changes a price which such an entry gives. These are
 * the conditions of the `PriceResolver`, which must change with them. A variant which the
 * Market excludes is left out, by the gate the purchasable status uses.
 *
 * The `store.market.missing-prices` finding counts this query, and `storeReadinessMissingPrices`
 * pages through it, so the count and the list cannot disagree.
 *
 * @internal
 */
export function unpricedVariants(
    ctx: RequestContext,
    connection: TransactionalConnection,
    { storeId, marketId, currencyCode }: PriceListResolutionScope,
): SelectQueryBuilder<ProductVariant> {
    const qb = listedVariants(ctx, connection, storeId).innerJoin('variant.product', 'pricedProduct');
    const publicTarget = qb
        .subQuery()
        .select('1')
        .from(PriceListTarget, 'target')
        .where('target.priceListId = list.id')
        .andWhere('target.type = :publicTarget')
        .getQuery();
    const price = qb
        .subQuery()
        .select('1')
        .from(PriceListEntry, 'entry')
        .innerJoin('entry.priceList', 'list')
        .leftJoin('list.markets', 'listMarket')
        .where('entry.productVariantId = variant.id')
        .andWhere('entry.minQuantity = 1')
        .andWhere('entry.type = :fixedPrice')
        .andWhere('list.currencyCode = :currencyCode')
        .andWhere('list.enabled = :listEnabled')
        .andWhere('list.ownerSellerId IS NULL')
        .andWhere(
            '(list.ownerStoreId = :storeId OR (list.ownerStoreId IS NULL ' +
                'AND pricedProduct.ownerStoreId IS NULL AND pricedProduct.ownerSellerId IS NULL))',
        )
        .andWhere('(list.validFrom IS NULL OR list.validFrom <= :now)')
        .andWhere('(list.validUntil IS NULL OR list.validUntil > :now)')
        .andWhere('(listMarket.id IS NULL OR listMarket.id = :marketId)')
        .andWhere(`EXISTS ${publicTarget}`)
        .getQuery();
    // A variant the Market excludes cannot be bought there with a price either, so it is no gap
    const excluded = catalogGateFailsCondition(qb, { marketId }, 'variant', 'NOT_IN_MARKET');
    if (excluded) {
        qb.andWhere(`NOT ${excluded}`);
    }
    return qb.andWhere(`NOT EXISTS ${price}`).setParameters({
        publicTarget: PUBLIC_BUYER_TARGET_TYPE,
        fixedPrice: PriceListEntryType.FIXED_PRICE,
        listEnabled: true,
        currencyCode,
        storeId,
        marketId,
        now: new Date(),
    });
}
