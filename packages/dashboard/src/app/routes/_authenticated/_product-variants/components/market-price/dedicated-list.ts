import type { VariablesOf } from '@/vdb/graphql/graphql.js';

import type { VariantPriceList } from '../../../_price-lists/hooks/use-variant-price-lists.js';
import type { createPriceListDocument } from '../../../_price-lists/price-lists.graphql.js';

/**
 * The Market price of a variant is one entry in a dedicated list: owned by the Store, public,
 * undated, for one Market, in the Market's currency and on one tax basis.
 *
 * The list is found again by its code, which this module builds. The code is unique per owner,
 * so two administrators who save the first price at the same time cannot create two lists. The
 * convention belongs to the Dashboard. A core API that creates these lists should adopt it.
 */
export interface MarketPriceTarget {
    storeId: string;
    marketId: string;
    currencyCode: VariantPriceList['currencyCode'];
    pricesIncludeTax: boolean;
}

/**
 * The priority of a new dedicated list. The price list resolver ranks the effective base price at
 * priority 0, also when a global list with a higher priority supplies it, so priority 1 wins over
 * the base and over nothing else. The flow never raises it to win a conflict.
 */
export const MARKET_PRICE_PRIORITY = 1;

const CODE_PREFIX = 'market-price';

export function marketPriceListCode(target: Omit<MarketPriceTarget, 'storeId'>) {
    const basis = target.pricesIncludeTax ? 'incl' : 'excl';
    return `${CODE_PREFIX}-${target.marketId}-${target.currencyCode.toLowerCase()}-${basis}-tax`;
}

/** The codes of both tax bases. A Market whose basis changed may still have a price in the other list. */
export function marketPriceListCodes(target: Omit<MarketPriceTarget, 'storeId' | 'pricesIncludeTax'>) {
    return [true, false].map(pricesIncludeTax => marketPriceListCode({ ...target, pricesIncludeTax }));
}

/**
 * What the flow sets on a new dedicated list. The name is built from codes in one fixed format and
 * is not translated: it is saved, and every administrator sees it, whatever language they use.
 */
export function marketPriceListInput(
    target: MarketPriceTarget,
    marketCode: string,
): VariablesOf<typeof createPriceListDocument>['input'] {
    const basis = target.pricesIncludeTax ? 'incl. tax' : 'excl. tax';
    return {
        owner: { kind: 'STORE', storeId: target.storeId },
        name: `Market price · ${marketCode} · ${target.currencyCode} ${basis}`,
        code: marketPriceListCode(target),
        currencyCode: target.currencyCode,
        marketIds: [target.marketId],
        pricesIncludeTax: target.pricesIncludeTax,
        priority: MARKET_PRICE_PRIORITY,
        enabled: true,
        targets: [{ type: 'public' }],
    };
}

export type MarketPriceListMismatch =
    | 'base'
    | 'currency'
    | 'markets'
    | 'taxBasis'
    | 'audience'
    | 'dates'
    | 'adjustment'
    | 'priority'
    | 'disabled';

type ListFields = Pick<
    VariantPriceList,
    | 'code'
    | 'isBase'
    | 'currencyCode'
    | 'marketIds'
    | 'pricesIncludeTax'
    | 'targets'
    | 'validFrom'
    | 'validUntil'
    | 'percentageAdjustment'
    | 'priority'
    | 'enabled'
>;

/**
 * How a list of the Store with the dedicated code differs from the list this flow creates. Empty
 * means the list is one the flow created and nobody changed in a way that matters for pricing. Any
 * difference means someone else made or changed it, and the flow must not write into it. The name
 * is not compared: renaming a list does not change who pays what. The owner is not compared either:
 * {@link findMarketPriceLists} reads only the Store's own lists.
 */
export function marketPriceListMismatches(
    list: ListFields,
    target: Omit<MarketPriceTarget, 'storeId'>,
): MarketPriceListMismatch[] {
    const mismatches: MarketPriceListMismatch[] = [];
    if (list.isBase) mismatches.push('base');
    if (list.currencyCode !== target.currencyCode) mismatches.push('currency');
    if (list.marketIds.length !== 1 || list.marketIds[0] !== target.marketId) mismatches.push('markets');
    if (list.pricesIncludeTax !== target.pricesIncludeTax) mismatches.push('taxBasis');
    if (list.targets.length !== 1 || list.targets[0].type !== 'public') mismatches.push('audience');
    if (list.validFrom || list.validUntil) mismatches.push('dates');
    if (list.percentageAdjustment != null) mismatches.push('adjustment');
    if (list.priority !== MARKET_PRICE_PRIORITY) mismatches.push('priority');
    if (!list.enabled) mismatches.push('disabled');
    return mismatches;
}

/**
 * Sorts the lists that carry one of the dedicated codes of a Market into the list of the target's
 * tax basis and the list of the other basis. Only the Store's own lists can hold its codes.
 */
export function findMarketPriceLists<L extends ListFields & Pick<VariantPriceList, 'owner'>>(
    lists: readonly L[],
    target: MarketPriceTarget,
) {
    const own = lists.filter(list => list.owner?.kind === 'STORE' && list.owner.storeId === target.storeId);
    const code = marketPriceListCode(target);
    const otherCode = marketPriceListCode({ ...target, pricesIncludeTax: !target.pricesIncludeTax });
    const list = own.find(item => item.code === code);
    const other = own.find(item => item.code === otherCode);
    return {
        list,
        mismatches: list ? marketPriceListMismatches(list, target) : [],
        // A list of the other basis is only cleaned up when it is still the flow's own list.
        other:
            other &&
            marketPriceListMismatches(other, { ...target, pricesIncludeTax: !target.pricesIncludeTax })
                .length === 0
                ? other
                : undefined,
    };
}
