import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { Injector } from '../../../common/injector';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { sellerPriceListCondition } from '../price-list/store-price-lists';
import { PriceListResolutionScope, PriceResolver } from '../price-resolver/price-resolver';
import { catalogGateFailsCondition } from '../store-enabled-checker/catalog-gates';

import { finding, noMarketFinding } from './store-readiness-types';
import { listedVariants, storeListsInCurrency, unpricedVariants } from './variant-queries';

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
export class PricesCheck implements StoreReadinessCheck {
    readonly name = 'prices';
    private connection: TransactionalConnection;
    private priceResolver: PriceResolver;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.priceResolver = injector.get(PriceResolver);
    }

    async check(ctx: RequestContext, { store }: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!store) {
            return [];
        }
        const { connection } = this;
        const storeId = store.id;
        const markets = await connection
            .getRepository(ctx, Market)
            .find({ where: { storeId }, order: { id: 'ASC' } });
        if (markets.length === 0) {
            return [noMarketFinding(ctx, store)];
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
                const missing = await unpricedVariants(ctx, connection, scope).getCount();
                if (missing > 0) {
                    findings.push(
                        finding(ctx, {
                            code: 'store.market.missing-prices',
                            severity: StoreReadinessSeverity.ERROR,
                            message: 'missing-prices',
                            variables: {
                                store: store.code,
                                market: market.code,
                                currencyCode,
                                missing: String(missing),
                            },
                            storeId: store.id,
                            entityType: 'Market',
                            entityId: market.id,
                            missingPrices: {
                                storeId: store.id,
                                marketId: market.id,
                                marketCode: market.code,
                                currencyCode,
                                totalItems: missing,
                            },
                        }),
                    );
                }
                for (const id of await findRisingPrices(ctx, this.priceResolver, scope, tiers.quantities)) {
                    rising.add(id);
                }
            }
        }
        if (rising.size) {
            findings.push(
                finding(ctx, {
                    code: 'store.price-rises-with-quantity',
                    severity: StoreReadinessSeverity.WARNING,
                    message: sampled ? 'price-rises-with-quantity-sampled' : 'price-rises-with-quantity',
                    variables: { store: store.code, variants: String(rising.size) },
                    storeId: store.id,
                }),
            );
        }
        findings.push(...(await checkSellerListingPrices(ctx, connection, store, currencies)));
        return findings;
    }
}

async function checkSellerListingPrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    store: Store,
    currencies: Set<CurrencyCode>,
): Promise<StoreReadinessFinding[]> {
    const storeId = store.id;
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
        const rows = await qb
            .innerJoin(ProductVariant, 'variant', 'variant.id = listing.productVariantId')
            .innerJoin(Seller, 'seller', 'seller.id = listing.sellerId')
            .where('listing.storeId = :storeId', { storeId })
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
        for (const { sellerId, sellerName, missing } of rows) {
            findings.push(
                finding(ctx, {
                    code: 'store.seller-listings-missing-prices',
                    severity: StoreReadinessSeverity.WARNING,
                    message: 'seller-listings-missing-prices',
                    variables: {
                        store: store.code,
                        sellerName,
                        currencyCode,
                        missing: String(Number(missing)),
                    },
                    storeId: store.id,
                    entityType: 'Seller',
                    entityId: sellerId,
                }),
            );
        }
    }
    return findings;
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
    priceResolver: PriceResolver,
    scope: PriceListResolutionScope,
    tiers: Map<ID, number[]>,
): Promise<string[]> {
    const items = Array.from(tiers).flatMap(([productVariantId, quantities]) =>
        [1, ...quantities.sort((a, b) => a - b)].map(quantity => ({ productVariantId, quantity })),
    );
    if (items.length === 0) {
        return [];
    }
    const prices = await priceResolver.resolveBuyerPrices(ctx, items, { ...scope, targetKeys: [] });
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
