import { ListingStatus } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { sellerPriceListCondition, storePriceListCondition } from '../price-list/store-price-lists';
import { previewOverlayOf } from '../price-preview/preview-context';

// A ProductVariant is on sale in a Store only with an entry in a PriceList that can price it there:
// an enabled list of the Store, or a global list (which prices only global variants), in any
// currency. So an ALL_EXCEPT Store sells a global variant without a Listing, at its global price. The
// Shop API checks and the order item checks apply this rule through these functions. A variant
// with a price only in another currency is listed, and its reason is PRICE_MISSING. The search
// index is stricter: it disables a row which has no price in its currency.

/**
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * variant at `alias` has a price in the Store.
 *
 * @internal
 */
export function pricedInStoreCondition(qb: SelectQueryBuilder<any>, alias: string, storeId: ID): string {
    const entryAlias = `${alias}__price`;
    const listAlias = `${alias}__priceList`;
    const priced = qb
        .subQuery()
        .select('1')
        .from(PriceListEntry, entryAlias)
        .innerJoin(PriceList, listAlias, `${listAlias}.id = ${entryAlias}.priceListId`)
        .where(`${entryAlias}.productVariantId = ${alias}.id`)
        .andWhere(storePriceListCondition(qb, listAlias, storeId))
        .getQuery();
    return `EXISTS ${priced}`;
}

/**
 * Adds the parameters of an SQL condition to the query, and returns the condition: that a Seller
 * sells the variant at `alias` in the Store. The Seller has a `LISTED` {@link Listing} of it
 * there and a price for it in one of its enabled PriceLists. A Seller's offer without a price
 * cannot be bought, so the Shop API leaves it out, as it does a shop offer without a price.
 *
 * @internal
 */
export function sellerPricedInStoreCondition(
    qb: SelectQueryBuilder<any>,
    alias: string,
    storeId: ID,
): string {
    const listingAlias = `${alias}__sellerOffer`;
    const entryAlias = `${alias}__sellerPrice`;
    const listAlias = `${alias}__sellerPriceList`;
    const storeParam = `${listingAlias}StoreId`;
    const listedParam = `${listingAlias}Listed`;
    qb.setParameter(storeParam, storeId);
    qb.setParameter(listedParam, ListingStatus.LISTED);
    const priced = qb
        .subQuery()
        .select('1')
        .from(PriceListEntry, entryAlias)
        .innerJoin(PriceList, listAlias, `${listAlias}.id = ${entryAlias}.priceListId`)
        .where(`${entryAlias}.productVariantId = ${alias}.id`)
        .andWhere(sellerPriceListCondition(qb, listAlias, `${listingAlias}.sellerId`))
        .getQuery();
    const offered = qb
        .subQuery()
        .select('1')
        .from(Listing, listingAlias)
        .where(`${listingAlias}.productVariantId = ${alias}.id`)
        .andWhere(`${listingAlias}.storeId = :${storeParam}`)
        .andWhere(`${listingAlias}.sellerId IS NOT NULL`)
        .andWhere(`${listingAlias}.status = :${listedParam}`)
        .andWhere(`EXISTS ${priced}`)
        .getQuery();
    return `EXISTS ${offered}`;
}

/**
 * Returns the ids of the given variants which have a price in the Store.
 *
 * @internal
 */
export async function getIdsPricedInStore(
    connection: TransactionalConnection,
    ctx: RequestContext,
    variantIds: readonly ID[],
    storeId: ID,
): Promise<Set<string>> {
    if (!variantIds.length) {
        return new Set();
    }
    const qb = connection
        .getRepository(ctx, PriceListEntry)
        .createQueryBuilder('entry')
        .innerJoin(PriceList, 'list', 'list.id = entry.priceListId')
        .select('entry.productVariantId', 'variantId')
        .distinct(true)
        .where('entry.productVariantId IN (:...variantIds)', { variantIds: [...variantIds] });
    const load = async () => {
        const rows = await qb
            .andWhere(storePriceListCondition(qb, 'list', storeId))
            .getRawMany<{ variantId: ID }>();
        return new Set(rows.map(row => String(row.variantId)));
    };
    const overlay = previewOverlayOf(ctx);
    return overlay ? overlay.existsInStore(qb, 'entry', variantIds, load) : load();
}
