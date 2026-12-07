import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { SearchPrice } from '../../../plugin/default-search-plugin/entities/search-price.entity';
import { SYNTHETIC_VARIANT_ID } from '../../../plugin/default-search-plugin/indexer/index-item-utils';
import { getStoreIdOfChannel } from '../utils/owner-scope';

import {
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';
import { countIndexedVariants } from './variant-queries';

const REBUILD = 'rebuild the search index with the reindex mutation';

export const searchIndexMissing = defineError<{ channel: Channel; market: Market; variants: number }>({
    code: 'store.search.index-missing',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, market, variants }) =>
        `The search index has no entries for Market "${market.code}" of channel "${channel.code}", which ` +
        `sells ${variants} product variant(s), so customers in that Market cannot find any of them. ` +
        `The index skips a Market without a default tax zone; if it has one, ${REBUILD}.`,
});

export const searchIndexIncomplete = defineError<{
    channel: Channel;
    market: Market;
    indexed: number;
    variants: number;
}>({
    code: 'store.search.index-incomplete',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, market, indexed, variants }) =>
        `The search index of Market "${market.code}" of channel "${channel.code}" holds ${indexed} of ` +
        `its ${variants} product variant(s), so customers in that Market cannot find the rest. To fix it, ${REBUILD}.`,
});

export const searchIndexStale = defineError<{
    channel: Channel;
    market: Market;
    changedAt: Date;
    indexedAt: Date;
}>({
    code: 'store.search.index-stale',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, market, changedAt, indexedAt }) =>
        `The search index of Market "${market.code}" of channel "${channel.code}" may be out of date: ` +
        `the Market or a price list which prices it changed at ${changedAt.toISOString()}, after the ` +
        `index was last written at ${indexedAt.toISOString()}. This is expected while search index ` +
        `jobs are queued. If none are, ${REBUILD}.`,
});

/**
 * The search index has entries for the Store's variants in each of its Markets, and they are newer
 * than the last change to the Market or its prices. The check reads the DefaultSearchPlugin's index.
 * With another search plugin it finds nothing to compare and reports nothing, so a store is never
 * flagged by mistake.
 *
 * Each check is a count or a newest timestamp per Market, not a comparison of rows, so it is cheap
 * for a large catalog:
 *
 * * `index-missing` (error): the Market has no entries while the Store has variants to index.
 * * `index-incomplete` (warning): the Market has fewer entries than the Store has variants. The
 *   index has an entry for an excluded variant too (it is disabled there), so exclusions don't
 *   change the count.
 * * `index-stale` (warning): the newest entry of the Market is older than the Market, or than the
 *   newest change to a price list or price list entry which prices the Market. A change which the
 *   indexer does not act on, such as renaming a price list, also counts until the next index write
 *   in the Market. A deleted entry leaves no trace, so it is not reported.
 */
export async function checkSearchIndex(
    { ctx, channel, markets }: ChannelReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    if (!connection.rawConnection.hasMetadata(SearchPrice)) {
        return [];
    }
    const storeId = getStoreIdOfChannel(channel.id);
    const variants = await countIndexedVariants(ctx, connection, storeId);
    if (variants === 0) {
        return [];
    }
    const target = { channelId: channel.id, dashboardUrl: '/products' };
    const findings: StoreReadinessFinding[] = [];
    for (const market of markets) {
        const indexed = await countMarketEntries(ctx, connection, market.id);
        if (indexed === 0) {
            findings.push(
                toFinding(
                    searchIndexMissing,
                    StoreReadinessSeverity.ERROR,
                    { channel, market, variants },
                    target,
                ),
            );
            continue;
        }
        if (indexed < variants) {
            findings.push(
                toFinding(
                    searchIndexIncomplete,
                    StoreReadinessSeverity.WARNING,
                    { channel, market, indexed, variants },
                    target,
                ),
            );
        }
        const stale = await findStaleness(ctx, connection, storeId, market);
        if (stale) {
            findings.push(
                toFinding(
                    searchIndexStale,
                    StoreReadinessSeverity.WARNING,
                    { channel, market, ...stale },
                    target,
                ),
            );
        }
    }
    return findings;
}

/** The number of variants with an entry in the Market, leaving out the entries of Products without variants. */
async function countMarketEntries(
    ctx: RequestContext,
    connection: TransactionalConnection,
    marketId: ID,
): Promise<number> {
    const row = await connection
        .getRepository(ctx, SearchPrice)
        .createQueryBuilder('price')
        .select('COUNT(DISTINCT price.productVariantId)', 'indexed')
        .where('price.marketId = :marketId', { marketId })
        .andWhere('price.productVariantId != :synthetic', { synthetic: SYNTHETIC_VARIANT_ID })
        .getRawOne<{ indexed: number | string }>();
    return Number(row?.indexed ?? 0);
}

/**
 * The newest change to the Market or its prices, and the newest index write in the Market, if the
 * change is the newer one.
 */
async function findStaleness(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    market: Market,
): Promise<{ changedAt: Date; indexedAt: Date } | undefined> {
    const newestEntry = await connection.getRepository(ctx, SearchPrice).findOne({
        select: { marketId: true, productId: true, productVariantId: true, indexedAt: true },
        where: { marketId: market.id },
        order: { indexedAt: 'DESC' },
    });
    if (!newestEntry) {
        return;
    }
    const listQb = connection.getRepository(ctx, PriceList).createQueryBuilder('list');
    const newestList = await listQb
        .select(['list.id', 'list.updatedAt'])
        .where(`list.id IN ${pricingListsOfMarket(listQb, storeId, market)}`)
        .orderBy('list.updatedAt', 'DESC')
        .getOne();
    const entryQb = connection.getRepository(ctx, PriceListEntry).createQueryBuilder('entry');
    const newestPrice = newestList
        ? await entryQb
              .select(['entry.id', 'entry.updatedAt'])
              .where(`entry.priceListId IN ${pricingListsOfMarket(entryQb, storeId, market)}`)
              .orderBy('entry.updatedAt', 'DESC')
              .getOne()
        : undefined;
    const changedAt = [market.updatedAt, newestList?.updatedAt, newestPrice?.updatedAt]
        .filter((date): date is Date => date != null)
        .reduce((newest, date) => (date > newest ? date : newest));
    const { indexedAt } = newestEntry;
    return changedAt > indexedAt ? { changedAt, indexedAt } : undefined;
}

/**
 * A subquery of the ids of the lists whose changes the indexer acts on for the Market: enabled
 * lists in the Market's currency, in their validity window and for every buyer (a `public` target, or none), which are the
 * Store's, global or of a Seller with an approved Listing in the Store, and either name the Market or
 * name no Market.
 */
function pricingListsOfMarket(qb: SelectQueryBuilder<any>, storeId: ID, market: Market): string {
    qb.setParameters({
        pricingStoreId: storeId,
        pricingMarketId: market.id,
        pricingCurrencyCode: market.currencyCode,
        pricingEnabled: true,
        pricingNow: new Date(),
        pricingApproved: ListingStatus.APPROVED,
        pricingPublic: PUBLIC_BUYER_TARGET_TYPE,
    });
    const sellers = qb
        .subQuery()
        .select('listing.sellerId')
        .from(Listing, 'listing')
        .where('listing.storeId = :pricingStoreId')
        .andWhere('listing.sellerId IS NOT NULL')
        .andWhere('listing.status = :pricingApproved')
        .getQuery();
    const anyTarget = qb
        .subQuery()
        .select('1')
        .from(PriceListTarget, 'anyTarget')
        .where('anyTarget.priceListId = pricing.id')
        .getQuery();
    const publicTarget = qb
        .subQuery()
        .select('1')
        .from(PriceListTarget, 'publicTarget')
        .where('publicTarget.priceListId = pricing.id')
        .andWhere('publicTarget.type = :pricingPublic')
        .getQuery();
    const anyMarket = qb
        .subQuery()
        .select('1')
        .from(PriceList, 'anyMarketList')
        .innerJoin('anyMarketList.markets', 'anyMarket')
        .where('anyMarketList.id = pricing.id')
        .getQuery();
    const thisMarket = qb
        .subQuery()
        .select('1')
        .from(PriceList, 'thisMarketList')
        .innerJoin('thisMarketList.markets', 'thisMarket', 'thisMarket.id = :pricingMarketId')
        .where('thisMarketList.id = pricing.id')
        .getQuery();
    return qb
        .subQuery()
        .select('pricing.id')
        .from(PriceList, 'pricing')
        .where('pricing.currencyCode = :pricingCurrencyCode')
        .andWhere('pricing.enabled = :pricingEnabled')
        .andWhere('(pricing.validFrom IS NULL OR pricing.validFrom <= :pricingNow)')
        .andWhere('(pricing.validUntil IS NULL OR pricing.validUntil > :pricingNow)')
        .andWhere(
            '((pricing.ownerStoreId = :pricingStoreId AND pricing.ownerSellerId IS NULL) ' +
                'OR (pricing.ownerStoreId IS NULL AND pricing.ownerSellerId IS NULL) ' +
                `OR pricing.ownerSellerId IN ${sellers})`,
        )
        .andWhere(`(NOT EXISTS ${anyTarget} OR EXISTS ${publicTarget})`)
        .andWhere(`(NOT EXISTS ${anyMarket} OR EXISTS ${thisMarket})`)
        .getQuery();
}
