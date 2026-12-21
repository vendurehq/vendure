import type { ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';

import type { VariantPriceList } from '../../../_price-lists/hooks/use-variant-price-lists.js';
import type { priceListEntriesDocument } from '../../../_price-lists/price-lists.graphql.js';
import type { EntryRead } from '../../utils/variant-prices.js';

import { MARKET_PRICE_PRIORITY, type MarketPriceTarget } from './dedicated-list.js';
import type {
    marketPriceChannelsDocument,
    marketPriceMarketsDocument,
    marketPricePreviewDocument,
    saveMarketPriceDocument,
} from './market-price.graphql.js';

export type PriceMarket = ResultOf<typeof marketPriceMarketsDocument>['markets']['items'][number];
export type PriceSalesChannel = ResultOf<
    typeof marketPriceChannelsDocument
>['salesChannels']['items'][number];
export type MarketPriceEntry = ResultOf<typeof priceListEntriesDocument>['priceListEntries']['items'][number];
export type BuyerPriceRow = ResultOf<typeof marketPricePreviewDocument>['previewBuyerPrices'][number];
export type PreviewInput = VariablesOf<typeof marketPricePreviewDocument>['input'];
export type SaveInput = VariablesOf<typeof saveMarketPriceDocument>['input'];
export type SaveFailure = ResultOf<
    typeof saveMarketPriceDocument
>['savePriceListEntryChanges']['failures'][number];

/** An empty list of allowed Markets means every Market of the Store. */
export function allowsMarket(channel: Pick<PriceSalesChannel, 'allowedMarkets'>, marketId: string) {
    return !channel.allowedMarkets.length || channel.allowedMarkets.some(market => market.id === marketId);
}

/** The preview accepts 10 contexts. Each destination and each other Market is one. */
export const MAX_PREVIEW_CONTEXTS = 10;

/** What the dialog knows about the dedicated lists of the Market when the operator decides. */
export interface MarketPriceState {
    list?: VariantPriceList;
    /** The quantity-one entry of the variant in `list`, as it was read. */
    entry?: MarketPriceEntry;
    /** An unchanged dedicated list of the other tax basis, and its entry for the variant. */
    other?: VariantPriceList;
    otherEntry?: MarketPriceEntry;
}

export type MarketPriceChange = { kind: 'set'; price: number } | { kind: 'remove' };

/**
 * The sales channel the estimate uses by default: the Store's default channel when it sells in
 * the Market, else the first one that does.
 */
export function defaultChannel(channels: readonly PriceSalesChannel[], marketId: string) {
    const selling = channels.filter(channel => allowsMarket(channel, marketId));
    return selling.find(channel => channel.isDefault) ?? selling[0];
}

export interface Destination {
    marketId: string;
    /** Omitted for a Market without countries, or another Market, which use the Market's own tax setup. */
    countryCode?: string;
    label: string;
    /** True for the Market the price is for. */
    target: boolean;
}

/**
 * Where to estimate the buyer price: each enabled country of the target Market, then the other
 * Markets of the Store in the same currency that the sales channel sells in, so the operator sees
 * that they keep their price. At most {@link MAX_PREVIEW_CONTEXTS}.
 */
export function previewDestinations(
    market: PriceMarket,
    markets: readonly PriceMarket[],
    channel: PriceSalesChannel | undefined,
) {
    const countries = market.countries.filter(country => country.enabled);
    const own: Destination[] = countries.length
        ? countries.map(country => ({
              marketId: market.id,
              countryCode: country.code,
              label: country.name,
              target: true,
          }))
        : [{ marketId: market.id, label: market.code, target: true }];
    const others: Destination[] = markets
        .filter(
            other =>
                other.id !== market.id &&
                other.currencyCode === market.currencyCode &&
                !!channel &&
                allowsMarket(channel, other.id),
        )
        .map(other => ({ marketId: other.id, label: other.code, target: false }));
    const all = [...own, ...others];
    return {
        destinations: all.slice(0, MAX_PREVIEW_CONTEXTS),
        hidden: Math.max(0, all.length - MAX_PREVIEW_CONTEXTS),
    };
}

/**
 * The proposed changes a preview simulates. A first price is a new Market price; a dedicated
 * list that exists takes an upsert. An entry left in the dedicated list of the other tax basis
 * is removed with it, so the two never compete. Nothing is proposed while the dedicated list
 * belongs to someone else.
 */
export function previewChanges(
    change: MarketPriceChange | undefined,
    state: MarketPriceState,
    target: MarketPriceTarget,
    productVariantId: string,
): Pick<PreviewInput, 'upserts' | 'removals' | 'newMarketPrices'> {
    if (!change) {
        return {};
    }
    const removeOther = state.other && state.otherEntry ? [removal(state.other.id, productVariantId)] : [];
    if (change.kind === 'remove') {
        return state.list && state.entry ? { removals: [removal(state.list.id, productVariantId)] } : {};
    }
    const entry = fixedEntry(productVariantId, change.price);
    if (state.list) {
        return {
            upserts: [{ priceListId: state.list.id, entry }],
            ...(removeOther.length ? { removals: removeOther } : {}),
        };
    }
    return {
        newMarketPrices: [
            {
                storeId: target.storeId,
                marketId: target.marketId,
                productVariantId,
                price: change.price,
                pricesIncludeTax: target.pricesIncludeTax,
            },
        ],
        ...(removeOther.length ? { removals: removeOther } : {}),
    };
}

/**
 * The changes to save, each based on the entry the operator saw. If any of those entries changed
 * since, the server saves none of them.
 */
export function saveChanges(
    change: MarketPriceChange,
    state: MarketPriceState,
    listId: string,
    productVariantId: string,
): SaveInput {
    const others =
        state.other && state.otherEntry
            ? [
                  {
                      ...removal(state.other.id, productVariantId),
                      expected: expectation(state.otherEntry),
                  },
              ]
            : [];
    if (change.kind === 'remove') {
        return { removals: [{ ...removal(listId, productVariantId), expected: expectation(state.entry) }] };
    }
    // An entry read from another list (a list created by someone else in the meantime) is not the
    // base of this change: expect no entry, and let the server report the one it finds.
    const seen = state.list?.id === listId ? state.entry : undefined;
    return {
        upserts: [
            {
                priceListId: listId,
                entry: fixedEntry(productVariantId, change.price),
                expected: expectation(seen),
            },
        ],
        ...(others.length ? { removals: others } : {}),
    };
}

/** What a change expects to find. It names exactly the fields the server compares. */
export function expectation(entry: EntryRead | undefined) {
    if (!entry) {
        return { exists: false };
    }
    return {
        exists: true,
        id: entry.id,
        updatedAt: entry.updatedAt,
        type: entry.type,
        ...(entry.type === 'FIXED_PRICE' ? { price: entry.price } : { percentage: entry.percentage }),
    };
}

function fixedEntry(productVariantId: string, price: number) {
    return { productVariantId, type: 'FIXED_PRICE' as const, price, minQuantity: 1 };
}

function removal(priceListId: string, productVariantId: string) {
    return { priceListId, productVariantId, minQuantity: 1 };
}

/** The failures that mean another save got there first. The operator can check and save again. */
export function isStaleFailure(failure: Pick<SaveFailure, 'code'>) {
    return ['ENTRY_EXISTS', 'ENTRY_CHANGED', 'ENTRY_MISSING', 'ENTRY_REPLACED'].includes(failure.code);
}

export interface MarketConflict {
    list: VariantPriceList;
    /** `wins`: a higher priority beats the Market price for its audience. `competes`: same priority, the lower price wins. */
    effect: 'wins' | 'competes';
    /** The list starts later. */
    scheduled: boolean;
}

/**
 * The Store's own lists that can beat or tie the Market price for some buyers: enabled, not
 * expired, reaching the Market, with an entry for the variant or a list-wide adjustment, at the
 * Market price's priority or above. Global lists only supply the base price, which the Market
 * price always beats, and base lists rank at priority 0.
 */
export function marketConflicts(
    lists: readonly VariantPriceList[],
    target: MarketPriceTarget,
    pricedListIds: ReadonlySet<string>,
    excludeListIds: ReadonlySet<string>,
    now = Date.now(),
): MarketConflict[] {
    const seen = new Set<string>();
    const conflicts: MarketConflict[] = [];
    for (const list of lists) {
        if (
            seen.has(list.id) ||
            excludeListIds.has(list.id) ||
            list.owner?.kind !== 'STORE' ||
            list.owner.storeId !== target.storeId ||
            list.isBase ||
            !list.enabled ||
            list.currencyCode !== target.currencyCode ||
            (list.marketIds.length > 0 && !list.marketIds.includes(target.marketId)) ||
            (list.validUntil && Date.parse(list.validUntil) <= now) ||
            list.priority < MARKET_PRICE_PRIORITY ||
            (!pricedListIds.has(list.id) && list.percentageAdjustment == null)
        ) {
            continue;
        }
        seen.add(list.id);
        conflicts.push({
            list,
            effect: list.priority > MARKET_PRICE_PRIORITY ? 'wins' : 'competes',
            scheduled: !!list.validFrom && Date.parse(list.validFrom) > now,
        });
    }
    return conflicts.sort(
        (a, b) => b.list.priority - a.list.priority || a.list.name.localeCompare(b.list.name),
    );
}
