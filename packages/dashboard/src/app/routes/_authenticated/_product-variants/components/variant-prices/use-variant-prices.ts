import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ResultOf } from 'gql.tada';
import { uiConfig } from 'virtual:vendure-ui-config';

import { variantPriceListEntriesQueryKey } from '../../../_price-lists/hooks/use-variant-price-lists.js';
import {
    deletePriceListEntriesDocument,
    upsertPriceListEntriesDocument,
} from '../../../_price-lists/price-lists.graphql.js';
import {
    priceCatalogDocument,
    variantPriceEntriesDocument,
    variantPurchasableDocument,
} from './variant-prices.graphql.js';

type Catalog = ResultOf<typeof priceCatalogDocument>;
export type PriceListInfo = Catalog['priceLists']['items'][number];
export type StoreInfo = Catalog['stores']['items'][number];
export type MarketInfo = StoreInfo['markets']['items'][number];
export type PriceEntry = NonNullable<
    ResultOf<typeof variantPriceEntriesDocument>['productVariant']
>['priceListEntries']['items'][number];

/** A positive percentage is taken off, rounded half up: the server's rule for derived prices. */
export function applyPercentage(base: number, percentage: number): number {
    const scaled = Math.round(percentage * 10000);
    return Math.floor((base * (1_000_000 - scaled) + 500_000) / 1_000_000);
}

/** One quantity tier of a list: what is stored, and the price a buyer pays from that quantity on. */
export interface PriceTier {
    minQuantity: number;
    entry?: PriceEntry;
    /** `fixed`: the entry's price. `percentage`: the entry takes a share off the base price.
     * `adjustment`: no entry, the list's percentage adjustment applies to the base price. */
    kind: 'fixed' | 'percentage' | 'adjustment';
    /** The price the buyer pays, or null when it can't be derived (no base price). */
    amount: number | null;
    percentage: number | null;
}

/** A list of the Market's Store, other than its base list, which reaches the Market. */
export interface OtherPrice {
    list: PriceListInfo;
    tiers: PriceTier[];
}

/** The prices of one variant in one Market. */
export interface MarketPrice {
    market: MarketInfo;
    store: StoreInfo;
    /** The Store's base list in the Market's currency, which the base price is written to. */
    baseList: PriceListInfo | null;
    /** The variant's entry at quantity 1 in the base list. */
    entry: PriceEntry | null;
    /** Without an entry of its own, a global Product takes the global price of the currency. */
    inherited: { amount: number; list: PriceListInfo } | null;
    /** The other Markets whose base price is held in the same list, so they change together. */
    sharedWith: MarketInfo[];
    others: OtherPrice[];
}

function reachesMarket(list: PriceListInfo, market: MarketInfo) {
    return (
        list.enabled &&
        list.currencyCode === market.currencyCode &&
        (list.marketIds.length === 0 || list.marketIds.includes(market.id))
    );
}

function isValidNow(list: PriceListInfo, now: number) {
    return (
        (!list.validFrom || new Date(list.validFrom).getTime() <= now) &&
        (!list.validUntil || new Date(list.validUntil).getTime() > now)
    );
}

function fixedFirstTier(entries: PriceEntry[]) {
    return entries.find(e => e.minQuantity === 1 && e.type === 'FIXED_PRICE' && e.price != null);
}

function groupByList(entries: PriceEntry[]) {
    const byList = new Map<string, PriceEntry[]>();
    for (const entry of entries) {
        byList.set(entry.priceListId, [...(byList.get(entry.priceListId) ?? []), entry]);
    }
    return byList;
}

function tiersOf(list: PriceListInfo, entries: PriceEntry[], base: number | null): PriceTier[] {
    const tiers: PriceTier[] = [...entries]
        .sort((a, b) => a.minQuantity - b.minQuantity)
        .map(entry =>
            entry.type === 'FIXED_PRICE'
                ? {
                      minQuantity: entry.minQuantity,
                      entry,
                      kind: 'fixed',
                      amount: entry.price ?? null,
                      percentage: null,
                  }
                : {
                      minQuantity: entry.minQuantity,
                      entry,
                      kind: 'percentage',
                      amount:
                          base != null && entry.percentage != null
                              ? applyPercentage(base, entry.percentage)
                              : null,
                      percentage: entry.percentage ?? null,
                  },
        );
    if (!tiers.length && list.percentageAdjustment != null) {
        tiers.push({
            minQuantity: 1,
            kind: 'adjustment',
            amount: base != null ? applyPercentage(base, list.percentageAdjustment) : null,
            percentage: list.percentageAdjustment,
        });
    }
    return tiers;
}

/**
 * The prices of a variant in every Market of every Store, as the server resolves them (see
 * `price-list-resolver.reference.ts` in core): the base price of a Market is the entry at quantity 1
 * in the Store's base list of the Market's currency. Without one, a global Product takes the global
 * price: the enabled public global list of the currency with the highest priority, then the lowest
 * price. The Store's other lists which reach the Market apply on top of it.
 */
export function buildMarketPrices(
    catalog: Catalog | undefined,
    entries: PriceEntry[],
    productIsGlobal: boolean,
): MarketPrice[] {
    if (!catalog) {
        return [];
    }
    const now = Date.now();
    const lists = catalog.priceLists.items.filter(list => list.owner?.kind !== 'SELLER');
    const entriesByList = groupByList(entries);
    const baseListOf = (store: StoreInfo, market: MarketInfo) =>
        lists.find(
            list =>
                list.isBase &&
                list.owner?.kind === 'STORE' &&
                list.owner.storeId === store.id &&
                reachesMarket(list, market),
        ) ?? null;
    // Each Store's default Market (the one with the Store's code) first, then the others by name
    const marketsOf = (store: StoreInfo) =>
        [...store.markets.items].sort(
            (a, b) =>
                Number(b.code === store.code) - Number(a.code === store.code) || a.code.localeCompare(b.code),
        );
    const rows = catalog.stores.items.flatMap(store =>
        marketsOf(store).map(market => {
            const baseList = baseListOf(store, market);
            const entry = (baseList && fixedFirstTier(entriesByList.get(baseList.id) ?? [])) ?? null;
            let inherited: MarketPrice['inherited'] = null;
            if (!entry && productIsGlobal) {
                const globalPrices = lists
                    .filter(
                        list =>
                            list.owner?.kind === 'GLOBAL' &&
                            reachesMarket(list, market) &&
                            isValidNow(list, now) &&
                            list.targets.some(target => target.type === 'public'),
                    )
                    .map(list => ({ list, entry: fixedFirstTier(entriesByList.get(list.id) ?? []) }))
                    .filter(c => c.entry?.price != null)
                    .sort(
                        (a, b) =>
                            b.list.priority - a.list.priority ||
                            (a.entry?.price ?? 0) - (b.entry?.price ?? 0),
                    );
                inherited = globalPrices[0]
                    ? { amount: globalPrices[0].entry?.price ?? 0, list: globalPrices[0].list }
                    : null;
            }
            const base = entry?.price ?? inherited?.amount ?? null;
            const others = lists
                .filter(
                    list =>
                        !list.isBase &&
                        list.owner?.kind === 'STORE' &&
                        list.owner.storeId === store.id &&
                        reachesMarket(list, market),
                )
                .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
                .map(list => ({ list, tiers: tiersOf(list, entriesByList.get(list.id) ?? [], base) }))
                .filter(other => other.tiers.length > 0);
            return { market, store, baseList, entry, inherited, sharedWith: [], others } as MarketPrice;
        }),
    );
    for (const row of rows) {
        row.sharedWith = rows
            .filter(other => other !== row && row.baseList && other.baseList?.id === row.baseList.id)
            .map(other => other.market);
    }
    return rows;
}

export const priceCatalogQueryKey = ['priceCatalog'];

export function variantPriceEntriesQueryKey(productVariantId: string) {
    return ['variantPriceEntries', productVariantId];
}

/** Every price list and Market, read without the Store headers so that every Store is in it. */
export function usePriceCatalog() {
    return useQuery({
        queryKey: priceCatalogQueryKey,
        queryFn: () => api.query(priceCatalogDocument, {}, WITHOUT_SCOPE_HEADERS),
        staleTime: 30_000,
    });
}

/** The prices of a variant in every Market, the same for every administrator who opens it. */
export function useVariantPrices(productVariantId: string | undefined) {
    const catalog = usePriceCatalog();
    const entries = useQuery({
        queryKey: variantPriceEntriesQueryKey(productVariantId ?? ''),
        queryFn: () =>
            api.query(variantPriceEntriesDocument, { id: productVariantId ?? '' }, WITHOUT_SCOPE_HEADERS),
        enabled: !!productVariantId,
        placeholderData: undefined,
    });
    const variant = entries.data?.productVariant;
    const items = variant?.priceListEntries.items ?? [];
    return {
        markets: buildMarketPrices(catalog.data, items, variant?.product.owner?.kind !== 'STORE'),
        entries: items,
        isLoading: catalog.isLoading || entries.isLoading,
        error: catalog.error ?? entries.error,
    };
}

/** Whether a variant can be bought in each Market, each read with that Store's and Market's headers. */
export function useMarketPurchasable(productVariantId: string | undefined, markets: MarketInfo[]) {
    const results = useQueries({
        queries: markets.map(market => ({
            queryKey: ['variantPurchasableInMarket', productVariantId, market.id],
            queryFn: () =>
                api.query(
                    variantPurchasableDocument,
                    { id: productVariantId ?? '' },
                    getScopeHeaders(
                        { kind: 'STORE', storeId: market.storeId, marketCode: market.code },
                        uiConfig.api,
                    ),
                ),
            enabled: !!productVariantId,
        })),
    });
    return new Map(markets.map((market, i) => [market.id, results[i]]));
}

/**
 * A price as edited and not yet saved. `null` removes the entry. The key names the variant, the list
 * and the quantity tier, see {@link draftKey}.
 */
export type DraftValue =
    | { type: 'FIXED_PRICE'; price: number }
    | { type: 'PERCENTAGE_DISCOUNT'; percentage: number }
    | null;
export type PriceDraft = Record<string, DraftValue>;

export function draftKey(productVariantId: string, priceListId: string, minQuantity = 1) {
    return `${productVariantId}|${priceListId}|${minQuantity}`;
}

/** The saved entries of variants, by {@link draftKey}, to compare a draft with. */
export function entriesByDraftKey(variants: Array<{ id: string; entries: PriceEntry[] }>) {
    const byKey = new Map<string, PriceEntry>();
    for (const variant of variants) {
        for (const entry of variant.entries) {
            byKey.set(draftKey(variant.id, entry.priceListId, entry.minQuantity), entry);
        }
    }
    return byKey;
}

function isUnchanged(value: DraftValue, saved: PriceEntry | undefined) {
    if (!value) {
        return !saved;
    }
    if (!saved || saved.type !== value.type) {
        return false;
    }
    return value.type === 'FIXED_PRICE' ? saved.price === value.price : saved.percentage === value.percentage;
}

/** The keys of a draft which differ from what is saved. */
export function changedDraftKeys(draft: PriceDraft, saved: Map<string, PriceEntry>) {
    return Object.keys(draft).filter(key => !isUnchanged(draft[key], saved.get(key)));
}

/**
 * Writes the changed prices of a draft: one `upsertPriceListEntries` per list for the set prices and
 * one `deletePriceListEntries` per list for the cleared ones. Returns the number of changed prices.
 */
export async function savePriceDraft(draft: PriceDraft, saved: Map<string, PriceEntry>) {
    const upserts = new Map<
        string,
        Array<{
            productVariantId: string;
            type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT';
            price?: number;
            percentage?: number;
            minQuantity: number;
        }>
    >();
    const deletes = new Map<string, string[]>();
    const keys = changedDraftKeys(draft, saved);
    for (const key of keys) {
        const [productVariantId, priceListId, minQuantity] = key.split('|');
        const value = draft[key];
        if (!value) {
            const entry = saved.get(key);
            if (entry) {
                deletes.set(priceListId, [...(deletes.get(priceListId) ?? []), entry.id]);
            }
            continue;
        }
        upserts.set(priceListId, [
            ...(upserts.get(priceListId) ?? []),
            {
                productVariantId,
                type: value.type,
                price: value.type === 'FIXED_PRICE' ? value.price : undefined,
                percentage: value.type === 'PERCENTAGE_DISCOUNT' ? value.percentage : undefined,
                minQuantity: Number(minQuantity),
            },
        ]);
    }
    for (const [priceListId, entries] of upserts) {
        await api.mutate(upsertPriceListEntriesDocument, { priceListId, entries }, WITHOUT_SCOPE_HEADERS);
    }
    for (const [priceListId, ids] of deletes) {
        await api.mutate(deletePriceListEntriesDocument, { priceListId, ids }, WITHOUT_SCOPE_HEADERS);
    }
    return keys.length;
}

/** Refetches everything which shows a variant's prices, after they were saved. */
export function useRefreshPrices() {
    const queryClient = useQueryClient();
    return (productVariantIds: string[]) =>
        Promise.all([
            queryClient.invalidateQueries({ queryKey: ['variantPriceEntries'] }),
            queryClient.invalidateQueries({ queryKey: ['productPriceEntries'] }),
            queryClient.invalidateQueries({ queryKey: ['variantPurchasableInMarket'] }),
            ...productVariantIds.map(id =>
                queryClient.invalidateQueries({ queryKey: variantPriceListEntriesQueryKey(id) }),
            ),
        ]);
}
