import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { CurrencyCode } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { sellerPriceListCondition } from '../price-list/store-price-lists';

import {
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';
import { countChannelVariants, joinPriceInCurrency, variantsInChannel } from './variant-queries';

export const missingPrices = defineError<{ channel: Channel; currencyCode: CurrencyCode; missing: number }>({
    code: 'store.channel.missing-prices',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, currencyCode, missing }) =>
        `${missing} product variant(s) in channel "${channel.code}" have no price in ${currencyCode}, ` +
        `so they cannot be bought in that currency.`,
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

/**
 * Every currency of the Channel has a price for every variant of the Channel: an error, as the
 * shop's own offer can't be bought. And for every `APPROVED` Listing of a Seller in the Store, in
 * the Seller's lists: a warning for each Seller, as the shop's offer, or another Seller's, may
 * still sell the variant. As for the shop's prices, the Markets, validity and buyer targets of the
 * lists are not checked.
 */
export async function checkPrices(
    { ctx, channel }: ChannelReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    const total = await countChannelVariants(ctx, connection, channel.id);
    if (total === 0) {
        return [];
    }
    const currencies = new Set([channel.defaultCurrencyCode, ...(channel.availableCurrencyCodes ?? [])]);
    const findings: StoreReadinessFinding[] = [];
    for (const currencyCode of currencies) {
        // One query per currency, counting the priced variants together rather than variant by variant.
        // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
        const priced = await joinPriceInCurrency(
            variantsInChannel(ctx, connection, channel.id),
            channel.id,
            currencyCode,
        )
            .andWhere('variant.deletedAt IS NULL')
            .select('COUNT(DISTINCT price.productVariantId)', 'count')
            .getRawOne<{ count: string | number }>();
        const missing = total - Number(priced?.count ?? 0);
        if (missing > 0) {
            findings.push(
                toFinding(
                    missingPrices,
                    StoreReadinessSeverity.ERROR,
                    { channel, currencyCode, missing },
                    { channelId: channel.id, dashboardUrl: '/products' },
                ),
            );
        }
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
