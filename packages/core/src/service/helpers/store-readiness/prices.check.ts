import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListResolutionScope, PriceListResolver } from '../price-list-resolver/price-list-resolver';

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

export const pricesRiseWithQuantity = defineError<{ channel: Channel; variants: number }>({
    code: 'store.channel.price-rises-with-quantity',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, variants }) =>
        `${variants} product variant(s) in channel "${channel.code}" have a price which rises with ` +
        `quantity, so buying more costs more per unit. Check the quantity tiers of their price lists.`,
});

/**
 * Every variant which the Store lists has a catalog price in each of its Markets, in every currency
 * of the Channel, and no price rises with quantity. Prices are resolved in sets, not variant by
 * variant.
 */
export async function checkPrices(
    { ctx, channel }: ChannelReadinessInput,
    connection: TransactionalConnection,
    priceListResolver: PriceListResolver,
): Promise<StoreReadinessFinding[]> {
    // TODO(v4-channels P11-2): the Channel's Store has the Channel's id while Channel exists.
    const storeId = channel.id;
    const variantIds = (
        await listedVariants(ctx, connection, storeId).select('variant.id', 'id').getRawMany<{ id: ID }>()
    ).map(row => row.id);
    if (variantIds.length === 0) {
        return [];
    }
    const markets = await connection
        .getRepository(ctx, Market)
        .find({ where: { storeId }, order: { id: 'ASC' } });
    // TODO(v4-channels P3-1): a Market's only currency is its currencyCode.
    const currencies = new Set([channel.defaultCurrencyCode, ...(channel.availableCurrencyCodes ?? [])]);
    const findings: StoreReadinessFinding[] = [];
    const target = { channelId: channel.id, dashboardUrl: '/products' };
    const rising = new Set<string>();

    for (const currencyCode of currencies) {
        const tiers = await findTierQuantities(ctx, connection, storeId, currencyCode);
        for (const id of await findRisingTiers(ctx, connection, storeId, currencyCode)) {
            rising.add(String(id));
        }
        for (const market of markets) {
            const scope = { storeId, marketId: market.id, currencyCode };
            const priced = await priceListResolver.resolveCatalogPrices(ctx, variantIds, scope);
            const missing = variantIds.length - priced.size;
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
            for (const id of await findRisingPrices(ctx, priceListResolver, scope, tiers)) {
                rising.add(id);
            }
        }
    }
    if (rising.size) {
        findings.push(
            toFinding(
                pricesRiseWithQuantity,
                StoreReadinessSeverity.WARNING,
                { channel, variants: rising.size },
                target,
            ),
        );
    }
    return findings;
}

function listedVariants(ctx: RequestContext, connection: TransactionalConnection, storeId: ID) {
    return variantsInChannel(ctx, connection, storeId).andWhere('variant.deletedAt IS NULL');
}

/** The quantities above 1 at which each listed variant has an entry. */
async function findTierQuantities(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeId: ID,
    currencyCode: CurrencyCode,
): Promise<Map<ID, number[]>> {
    const qb = listedVariants(ctx, connection, storeId);
    const rows = await qb
        .innerJoin(
            PriceListEntry,
            'tier',
            `tier.productVariantId = variant.id AND tier.minQuantity > 1 ` +
                `AND tier.priceListId IN ${storeListsInCurrency(qb, storeId, currencyCode)}`,
        )
        .select('variant.id', 'id')
        .addSelect('tier.minQuantity', 'quantity')
        .distinct(true)
        .getRawMany<{ id: ID; quantity: number | string }>();
    const tiers = new Map<ID, number[]>();
    for (const { id, quantity } of rows) {
        tiers.set(id, [...(tiers.get(id) ?? []), Number(quantity)]);
    }
    return tiers;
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
 */
async function findRisingPrices(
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
