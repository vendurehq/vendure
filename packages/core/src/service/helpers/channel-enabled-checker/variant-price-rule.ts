import { ID } from '@vendure/common/lib/shared-types';
import { In, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductVariantPrice } from '../../../entity/product-variant/product-variant-price.entity';

// A ProductVariant is on sale in a Channel only with a ProductVariantPrice row there: an ALL Store
// lists a global variant without a Listing, also before it has priced it. The Shop API checks, the
// order item checks and the search index all apply this rule through these functions.
// TODO(v4-channels P2-4): the price row of the Channel; the variant needs a price-list entry for its Market instead.

/**
 * Whether the variant, loaded with its `productVariantPrices`, has a price in the Channel.
 *
 * @internal
 */
export function isPricedInChannel(prices: Array<Pick<ProductVariantPrice, 'channelId'>>, channelId: ID) {
    return prices.some(price => idsAreEqual(price.channelId, channelId));
}

/**
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * variant at `alias` has a price in the Channel.
 *
 * @internal
 */
export function pricedInChannelCondition(qb: SelectQueryBuilder<any>, alias: string, channelId: ID): string {
    const priceAlias = `${alias}__price`;
    const channelParam = `${priceAlias}ChannelId`;
    const priced = qb
        .subQuery()
        .select('1')
        .from(ProductVariantPrice, priceAlias)
        .where(`${priceAlias}.variantId = ${alias}.id`)
        .andWhere(`${priceAlias}.channelId = :${channelParam}`)
        .getQuery();
    qb.setParameter(channelParam, channelId);
    return `EXISTS ${priced}`;
}

/**
 * Returns the ids of the given variants which have a price in the Channel.
 *
 * @internal
 */
export async function getIdsPricedInChannel(
    connection: TransactionalConnection,
    ctx: RequestContext,
    variantIds: readonly ID[],
    channelId: ID,
): Promise<Set<string>> {
    const prices = await connection.getRepository(ctx, ProductVariantPrice).find({
        select: { variantId: true },
        where: { variantId: In([...variantIds]), channelId },
    });
    return new Set(prices.map(price => String(price.variantId)));
}
