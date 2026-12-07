import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { TaxZoneStrategy } from '../../../config/tax/tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Listing } from '../../../entity/listing/listing.entity';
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
        `To fix it, ${REBUILD}.`,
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
        `the Market or a price list which prices it changed at ${changedAt.toISOString()}, since the ` +
        `last index write in the Market at ${indexedAt.toISOString()}. The search index jobs which ` +
        `are queued bring it up to date.`,
});

/**
 * Clock skew between the server and the database. The index stamps its rows with the server's
 * clock and `updatedAt` comes from the database's, so a change within this margin of the last index
 * write is not reported.
 */
// TODO(v4 timestamptz): the server and the database must also agree on the time zone of
// `timestamp` columns until Postgres date columns are `timestamptz`.
const CLOCK_TOLERANCE_MS = 2000;

/**
 * The search index has rows for the Store's variants in each of its Markets, and they are newer
 * than the last change to the Market or its prices. The check reads the DefaultSearchPlugin's index.
 * With another search plugin it finds nothing to compare and reports nothing, so a store is never
 * flagged by mistake.
 *
 * Each check is a count or a newest timestamp per Market, not a comparison of rows, so it is cheap
 * for a large catalog. A Market for which the {@link TaxZoneStrategy} picks no Zone without an
 * Order is skipped, as the indexer skips it: it cannot price it, and the tax checks report it.
 *
 * * `index-missing` (error): the Market has no rows while the Store has variants to index.
 * * `index-incomplete` (warning): the Market has fewer rows than the Store has variants. The
 *   index has a row for an excluded variant too (it is disabled there), so exclusions don't
 *   change the count.
 * * `index-stale` (warning): the newest row of the Market is older than the newest change to the
 *   Market or to a price list in its reach (an update, or a `validFrom` or `validUntil` which has
 *   passed), or to an entry of a list which sets its prices. Any update counts, also one which the
 *   indexer does not act on, such as renaming the Market or a list, until the next index write in
 *   the Market. A deleted entry leaves no trace, and neither does a list moved out of the Market or
 *   to another currency, as the list is no longer in the Market's reach, so neither is reported.
 */
export async function checkSearchIndex(
    { ctx, channel, markets, allZones }: ChannelReadinessInput,
    connection: TransactionalConnection,
    taxZoneStrategy: TaxZoneStrategy,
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
        // The indexer prices each Market in the Zone which the strategy picks without an Order, and
        // skips a Market for which it picks none
        if (!(await taxZoneStrategy.determineTaxZone(ctx, allZones, market))) {
            continue;
        }
        const { indexed, indexedAt } = await readMarketIndex(ctx, connection, market.id);
        if (indexed === 0 || !indexedAt) {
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
        const changedAt = await findNewestChange(ctx, connection, storeId, market);
        if (changedAt.getTime() > indexedAt.getTime() + CLOCK_TOLERANCE_MS) {
            findings.push(
                toFinding(
                    searchIndexStale,
                    StoreReadinessSeverity.WARNING,
                    { channel, market, changedAt, indexedAt },
                    target,
                ),
            );
        }
    }
    return findings;
}

/**
 * The number of variants with a row in the Market, leaving out the rows of Products without
 * variants, and the newest index write there.
 */
async function readMarketIndex(
    ctx: RequestContext,
    connection: TransactionalConnection,
    marketId: ID,
): Promise<{ indexed: number; indexedAt?: Date }> {
    const row = await connection
        .getRepository(ctx, SearchPrice)
        .createQueryBuilder('price')
        .select('COUNT(DISTINCT price.productVariantId)', 'indexed')
        .addSelect('MAX(price.indexedAt)', 'indexedAt')
        .where('price.marketId = :marketId', { marketId })
        .andWhere('price.productVariantId != :synthetic', { synthetic: SYNTHETIC_VARIANT_ID })
        .getRawOne<{ indexed: number | string; indexedAt: unknown }>();
    return {
        indexed: Number(row?.indexed ?? 0),
        indexedAt: hydrateDate(connection, SearchPrice, 'indexedAt', row?.indexedAt),
    };
}

/** The newest change to the Market, the price lists in its reach and their entries. */
async function findNewestChange(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    market: Market,
): Promise<Date> {
    const now = new Date();
    const listQb = connection.getRepository(ctx, PriceList).createQueryBuilder('list');
    const lists = await listQb
        .select('MAX(list.updatedAt)', 'updatedAt')
        .addSelect('MAX(CASE WHEN list.validFrom <= :changeNow THEN list.validFrom END)', 'validFrom')
        .addSelect('MAX(CASE WHEN list.validUntil <= :changeNow THEN list.validUntil END)', 'validUntil')
        .where(listsInReachCondition(listQb, 'list', storeId, market))
        .setParameter('changeNow', now)
        .getRawOne<{ updatedAt: unknown; validFrom: unknown; validUntil: unknown }>();
    const entryQb = connection.getRepository(ctx, PriceListEntry).createQueryBuilder('entry');
    const settingQb = entryQb.subQuery().select('setting.id').from(PriceList, 'setting');
    const settingLists = settingQb
        .where(listsInReachCondition(settingQb, 'setting', storeId, market))
        .andWhere(listSetsPricesCondition(settingQb, 'setting', now))
        .getQuery();
    const entries = await entryQb
        .select('MAX(entry.updatedAt)', 'updatedAt')
        .where(`entry.priceListId IN ${settingLists}`)
        .getRawOne<{ updatedAt: unknown }>();
    return [
        market.updatedAt,
        hydrateDate(connection, PriceList, 'updatedAt', lists?.updatedAt),
        hydrateDate(connection, PriceList, 'validFrom', lists?.validFrom),
        hydrateDate(connection, PriceList, 'validUntil', lists?.validUntil),
        hydrateDate(connection, PriceListEntry, 'updatedAt', entries?.updatedAt),
    ]
        .filter((date): date is Date => date != null)
        .reduce((newest, date) => (date > newest ? date : newest));
}

/**
 * The SQL condition that the PriceList at `alias` is in the Market's reach, as the indexer maps
 * list changes to Markets: in the Market's currency, owned by the Store, global, or a Seller's
 * whose Seller has a Listing in the Store (and, if the list names a Store, this one), and naming
 * either no Market or this one.
 */
function listsInReachCondition(
    qb: SelectQueryBuilder<ObjectLiteral>,
    alias: string,
    storeId: ID,
    market: Market,
): string {
    qb.setParameters({
        reachStoreId: storeId,
        reachMarketId: market.id,
        reachCurrencyCode: market.currencyCode,
    });
    const sellers = qb
        .subQuery()
        .select('reachListing.sellerId')
        .from(Listing, 'reachListing')
        .where('reachListing.storeId = :reachStoreId')
        .andWhere('reachListing.sellerId IS NOT NULL')
        .getQuery();
    const anyMarket = qb
        .subQuery()
        .select('1')
        .from(PriceList, `${alias}AnyMarketList`)
        .innerJoin(`${alias}AnyMarketList.markets`, `${alias}AnyMarket`)
        .where(`${alias}AnyMarketList.id = ${alias}.id`)
        .getQuery();
    const thisMarket = qb
        .subQuery()
        .select('1')
        .from(PriceList, `${alias}ThisMarketList`)
        .innerJoin(
            `${alias}ThisMarketList.markets`,
            `${alias}ThisMarket`,
            `${alias}ThisMarket.id = :reachMarketId`,
        )
        .where(`${alias}ThisMarketList.id = ${alias}.id`)
        .getQuery();
    return (
        `${alias}.currencyCode = :reachCurrencyCode ` +
        `AND ((${alias}.ownerSellerId IS NULL AND ${alias}.ownerStoreId = :reachStoreId) ` +
        `OR (${alias}.ownerSellerId IS NULL AND ${alias}.ownerStoreId IS NULL) ` +
        `OR (${alias}.ownerSellerId IN ${sellers} ` +
        `AND (${alias}.ownerStoreId IS NULL OR ${alias}.ownerStoreId = :reachStoreId))) ` +
        `AND (NOT EXISTS ${anyMarket} OR EXISTS ${thisMarket})`
    );
}

/**
 * The SQL condition that the PriceList at `alias` sets catalog prices now, so the indexer acts on
 * changes to its entries: enabled, in its validity window and for every buyer (a `public` target,
 * or none).
 */
function listSetsPricesCondition(qb: SelectQueryBuilder<ObjectLiteral>, alias: string, now: Date): string {
    qb.setParameters({ settingEnabled: true, settingNow: now, settingPublic: PUBLIC_BUYER_TARGET_TYPE });
    const anyTarget = qb
        .subQuery()
        .select('1')
        .from(PriceListTarget, 'anyTarget')
        .where(`anyTarget.priceListId = ${alias}.id`)
        .getQuery();
    const publicTarget = qb
        .subQuery()
        .select('1')
        .from(PriceListTarget, 'publicTarget')
        .where(`publicTarget.priceListId = ${alias}.id`)
        .andWhere('publicTarget.type = :settingPublic')
        .getQuery();
    return (
        `${alias}.enabled = :settingEnabled ` +
        `AND (${alias}.validFrom IS NULL OR ${alias}.validFrom <= :settingNow) ` +
        `AND (${alias}.validUntil IS NULL OR ${alias}.validUntil > :settingNow) ` +
        `AND (NOT EXISTS ${anyTarget} OR EXISTS ${publicTarget})`
    );
}

/** A date from a raw query, hydrated as TypeORM hydrates the entity's column on this database. */
function hydrateDate(
    connection: TransactionalConnection,
    entity: typeof SearchPrice | typeof PriceList | typeof PriceListEntry,
    property: string,
    value: unknown,
): Date | undefined {
    if (value == null) {
        return;
    }
    const { rawConnection } = connection;
    const column = rawConnection.getMetadata(entity).findColumnWithPropertyName(property);
    const hydrated = column ? rawConnection.driver.prepareHydratedValue(value, column) : value;
    return hydrated instanceof Date ? hydrated : new Date(hydrated as string);
}
