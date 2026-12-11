import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { PriceListResolutionScope, PriceListResolver } from '../price-list-resolver/price-list-resolver';
import { sellerPriceListCondition } from '../price-list/store-price-lists';

import {
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';
import { storeListsInCurrency, variantsInChannel } from './variant-queries';

export const missingPrices = defineError<{
    channel: Channel;
    marketCode: string;
    currencyCode: CurrencyCode;
    missing: number;
}>({
    code: 'store.channel.missing-prices',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, marketCode, currencyCode, missing }) =>
        `${missing} product variant(s) in channel "${channel.code}" have no price in ${currencyCode} ` +
        `in market "${marketCode}", so they cannot be bought there.`,
});

export const sellerListingsMissingPrices = defineError<{
    channel: Channel;
    sellerName: string;
    currencyCode: CurrencyCode;
    missing: number;
}>({
    code: 'store.channel.seller-listings-missing-prices',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, sellerName, currencyCode, missing }) =>
        `${missing} approved listing(s) of seller "${sellerName}" in channel "${channel.code}" have no ` +
        `price in ${currencyCode} in the seller's price lists, so their offers may not be purchasable ` +
        `in that currency.`,
});

export const noMarkets = defineError<{ channel: Channel }>({
    code: 'store.channel.no-market',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel }) =>
        `Channel "${channel.code}" has no market, so none of its product variants have a price.`,
});

export const pricesRiseWithQuantity = defineError<{ channel: Channel; variants: number; atLeast: boolean }>({
    code: 'store.channel.price-rises-with-quantity',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, variants, atLeast }) =>
        `${atLeast ? 'At least ' : ''}${variants} product variant(s) in channel "${channel.code}" have a ` +
        `price which rises with quantity, so buying more costs more per unit. Check the quantity tiers ` +
        `of their price lists.`,
});

/**
 * How many variants with quantity tiers, per currency, have their public price resolved to find
 * rises across lists.
 */
export const RISING_PRICE_SAMPLE = 500;

/**
 * Every variant which the Store lists has a catalog price in each of its Markets, in the Market's
 * currency, and no price rises with quantity: an error for a missing price, as the shop's own
 * offer can't be bought. And every `APPROVED` Listing of a Seller in the Store has a price in each
 * currency of the Store's Markets in the Seller's lists: a warning for each Seller, as the shop's
 * offer, or another Seller's, may still sell the variant. The Markets, validity and buyer targets
 * of the Seller's lists are not checked.
 *
 * Cost, per currency: one count query per Market of the currency for the missing prices, one
 * query for the rises within a list, and the resolution of at most {@link RISING_PRICE_SAMPLE}
 * tiered variants per Market. No query returns all the Store's variants. A rise across lists in a
 * variant beyond the sample is not reported, and the count then reads "at least".
 *
 * On Postgres, with 100,000 variants, 3 currencies and 5 Markets, the whole check took about 3
 * seconds.
 */
export async function checkPrices(
    { ctx, channel }: ChannelReadinessInput,
    connection: TransactionalConnection,
    priceListResolver: PriceListResolver,
): Promise<StoreReadinessFinding[]> {
    // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
    const storeId = channel.id;
    const markets = await connection
        .getRepository(ctx, Market)
        .find({ where: { storeId }, order: { id: 'ASC' } });
    const target = { channelId: channel.id, dashboardUrl: '/products' };
    if (markets.length === 0) {
        return [toFinding(noMarkets, StoreReadinessSeverity.ERROR, { channel }, { channelId: channel.id })];
    }
    // A Market sells in its own currency only, so the Store's currencies are its Markets'
    const currencies = new Set(markets.map(market => market.currencyCode));
    const findings: StoreReadinessFinding[] = [];
    const rising = new Set<string>();
    let sampled = false;

    for (const currencyCode of currencies) {
        const tiers = await findTierQuantities(ctx, connection, storeId, currencyCode);
        sampled ||= tiers.truncated;
        for (const id of await findRisingTiers(ctx, connection, storeId, currencyCode)) {
            rising.add(String(id));
        }
        for (const market of markets.filter(m => m.currencyCode === currencyCode)) {
            const scope = { storeId, marketId: market.id, currencyCode };
            const missing = await countUnpricedVariants(ctx, connection, scope);
            if (missing > 0) {
                findings.push(
                    toFinding(
                        missingPrices,
                        StoreReadinessSeverity.ERROR,
                        { channel, marketCode: market.code, currencyCode, missing },
                        target,
                    ),
                );
            }
            for (const id of await findRisingPrices(ctx, priceListResolver, scope, tiers.quantities)) {
                rising.add(id);
            }
        }
    }
    if (rising.size) {
        findings.push(
            toFinding(
                pricesRiseWithQuantity,
                StoreReadinessSeverity.WARNING,
                { channel, variants: rising.size, atLeast: sampled },
                target,
            ),
        );
    }
    findings.push(...(await checkSellerListingPrices(ctx, connection, channel, currencies)));
    return findings;
}

async function checkSellerListingPrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    channel: Channel,
    currencies: Set<CurrencyCode>,
): Promise<StoreReadinessFinding[]> {
    const findings: StoreReadinessFinding[] = [];
    for (const currencyCode of currencies) {
        // One query per currency, counting the Listings without a price per Seller
        const qb = connection.getRepository(ctx, Listing).createQueryBuilder('listing');
        const priced = qb
            .subQuery()
            .select('1')
            .from(PriceListEntry, 'price')
            .innerJoin(PriceList, 'priceList', 'priceList.id = price.priceListId')
            .where('price.productVariantId = listing.productVariantId')
            .andWhere('price.minQuantity = 1')
            .andWhere(sellerPriceListCondition(qb, 'priceList', 'listing.sellerId'))
            .andWhere('priceList.currencyCode = :priceCurrencyCode')
            .getQuery();
        // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
        const rows = await qb
            .innerJoin(ProductVariant, 'variant', 'variant.id = listing.productVariantId')
            .innerJoin(Seller, 'seller', 'seller.id = listing.sellerId')
            .where('listing.storeId = :storeId', { storeId: channel.id })
            .andWhere('listing.status = :approved', { approved: ListingStatus.APPROVED })
            .andWhere('variant.deletedAt IS NULL')
            .andWhere(`NOT EXISTS ${priced}`, { priceCurrencyCode: currencyCode })
            .select('seller.id', 'sellerId')
            .addSelect('seller.name', 'sellerName')
            .addSelect('COUNT(DISTINCT listing.productVariantId)', 'missing')
            .groupBy('seller.id')
            .addGroupBy('seller.name')
            .orderBy('seller.id', 'ASC')
            .getRawMany<{ sellerId: string | number; sellerName: string; missing: string | number }>();
        for (const { sellerName, missing } of rows) {
            findings.push(
                toFinding(
                    sellerListingsMissingPrices,
                    StoreReadinessSeverity.WARNING,
                    { channel, sellerName, currencyCode, missing: Number(missing) },
                    { channelId: channel.id },
                ),
            );
        }
    }
    return findings;
}

function listedVariants(ctx: RequestContext, connection: TransactionalConnection, storeId: ID) {
    return variantsInChannel(ctx, connection, storeId).andWhere('variant.deletedAt IS NULL');
}

/**
 * Counts the listed variants without a catalog price, without resolving any. A variant has one
 * exactly when it has a fixed entry at quantity 1 in a public list which applies: a percentage only
 * changes a price which such an entry gives. These are the conditions of the `PriceListResolver`,
 * which must change with them.
 */
function countUnpricedVariants(
    ctx: RequestContext,
    connection: TransactionalConnection,
    { storeId, marketId, currencyCode }: PriceListResolutionScope,
): Promise<number> {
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
    return qb
        .andWhere(`NOT EXISTS ${price}`)
        .setParameters({
            publicTarget: PUBLIC_BUYER_TARGET_TYPE,
            fixedPrice: PriceListEntryType.FIXED_PRICE,
            listEnabled: true,
            currencyCode,
            storeId,
            marketId,
            now: new Date(),
        })
        .getCount();
}

/**
 * The quantities above 1 at which a sample of the listed variants have an entry, and whether there
 * are tiered variants beyond the sample.
 */
async function findTierQuantities(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    currencyCode: CurrencyCode,
): Promise<{ quantities: Map<ID, number[]>; truncated: boolean }> {
    const tiered = () => {
        const qb = listedVariants(ctx, connection, storeId);
        return qb.innerJoin(
            PriceListEntry,
            'tier',
            `tier.productVariantId = variant.id AND tier.minQuantity > 1 ` +
                `AND tier.priceListId IN ${storeListsInCurrency(qb, storeId, currencyCode)}`,
        );
    };
    const sample = await tiered()
        .select('variant.id', 'id')
        .groupBy('variant.id')
        .orderBy('variant.id', 'ASC')
        .limit(RISING_PRICE_SAMPLE + 1)
        .getRawMany<{ id: ID }>();
    const ids = sample.slice(0, RISING_PRICE_SAMPLE).map(row => row.id);
    const quantities = new Map<ID, number[]>();
    if (ids.length) {
        const rows = await tiered()
            .andWhere('variant.id IN (:...sampleIds)', { sampleIds: ids })
            .select('variant.id', 'id')
            .addSelect('tier.minQuantity', 'quantity')
            .distinct(true)
            .getRawMany<{ id: ID; quantity: number | string }>();
        for (const { id, quantity } of rows) {
            quantities.set(id, [...(quantities.get(id) ?? []), Number(quantity)]);
        }
    }
    return { quantities, truncated: sample.length > ids.length };
}

/**
 * The variants with a list whose own entry at a higher quantity is dearer, or takes less off, than
 * at a lower one. This includes lists for particular buyers, which the catalog price leaves out.
 */
async function findRisingTiers(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    currencyCode: CurrencyCode,
): Promise<ID[]> {
    const qb = listedVariants(ctx, connection, storeId);
    const rows = await qb
        .innerJoin(
            PriceListEntry,
            'low',
            `low.productVariantId = variant.id ` +
                `AND low.priceListId IN ${storeListsInCurrency(qb, storeId, currencyCode)}`,
        )
        .innerJoin(
            PriceListEntry,
            'high',
            'high.priceListId = low.priceListId AND high.productVariantId = low.productVariantId ' +
                'AND high.minQuantity > low.minQuantity AND high.type = low.type ' +
                'AND ((low.type = :fixed AND high.price > low.price) ' +
                'OR (low.type = :percentage AND high.percentage < low.percentage))',
            {
                fixed: PriceListEntryType.FIXED_PRICE,
                percentage: PriceListEntryType.PERCENTAGE_DISCOUNT,
            },
        )
        .select('variant.id', 'id')
        .distinct(true)
        .getRawMany<{ id: ID }>();
    return rows.map(row => row.id);
}

/**
 * The variants whose catalog price rises from one tier quantity to a higher one, across lists: for
 * example a Store's entry at quantity 10 above the global price at quantity 1.
 *
 * @internal
 */
export async function findRisingPrices(
    ctx: RequestContext,
    priceListResolver: PriceListResolver,
    scope: PriceListResolutionScope,
    tiers: Map<ID, number[]>,
): Promise<string[]> {
    const items = Array.from(tiers).flatMap(([productVariantId, quantities]) =>
        [1, ...quantities.sort((a, b) => a - b)].map(quantity => ({ productVariantId, quantity })),
    );
    if (items.length === 0) {
        return [];
    }
    const prices = await priceListResolver.resolveBuyerPrices(ctx, items, { ...scope, targetKeys: [] });
    const previous = new Map<string, number>();
    const rising = new Set<string>();
    items.forEach(({ productVariantId }, i) => {
        const id = String(productVariantId);
        const price = prices[i]?.price;
        if (price === undefined) {
            return;
        }
        if (price > (previous.get(id) ?? price)) {
            rising.add(id);
        }
        previous.set(id, price);
    });
    return Array.from(rising);
}
