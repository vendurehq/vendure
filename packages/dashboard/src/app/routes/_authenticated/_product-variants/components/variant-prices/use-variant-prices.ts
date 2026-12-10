import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ResultOf } from 'gql.tada';

import { variantPriceListEntriesQueryKey } from '../../../_price-lists/hooks/use-variant-price-lists.js';
import {
    deletePriceListEntriesDocument,
    upsertPriceListEntriesDocument,
} from '../../../_price-lists/price-lists.graphql.js';
import { variantPricesDocument } from './variant-prices.graphql.js';

type Data = ResultOf<typeof variantPricesDocument>;
export type PriceListInfo = Data['priceLists']['items'][number];
export type PriceEntry = NonNullable<Data['productVariant']>['priceListEntries']['items'][number];
export type MarketInfo = Data['stores']['items'][number]['markets']['items'][number];
export type StoreInfo = Data['stores']['items'][number];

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

export interface BasePrice {
    amount: number;
    list: PriceListInfo;
}

/** A price list as the variant sees it. */
export interface VariantPriceRow {
    list: PriceListInfo;
    /** The Store which owns the list, or null for a global or Seller list. */
    store: StoreInfo | null;
    /** The Markets the list's prices reach. */
    markets: MarketInfo[];
    /** True when the list names no Market, so it reaches every Market of its currency. */
    everyMarket: boolean;
    tiers: PriceTier[];
    /** The price a percentage derives from: the owner's base list, else the global price. */
    base: BasePrice | null;
}

export interface VariantPriceModel {
    rows: VariantPriceRow[];
    stores: StoreInfo[];
    markets: MarketInfo[];
    currencies: string[];
}

function fixedFirstTier(entries: PriceEntry[]) {
    return entries.find(e => e.minQuantity === 1 && e.type === 'FIXED_PRICE' && e.price != null);
}

/**
 * The base a non-base list derives from, as the server picks it for a buyer at quantity 1: the
 * owner Store's base list in the currency, else the winner among the global lists.
 */
function findBase(
    list: PriceListInfo,
    lists: PriceListInfo[],
    entriesByList: Map<string, PriceEntry[]>,
): BasePrice | null {
    if (list.isBase) {
        return null;
    }
    const sameCurrency = lists.filter(l => l.currencyCode === list.currencyCode && l.enabled);
    const storeId = list.owner?.kind === 'STORE' ? list.owner.storeId : null;
    if (storeId) {
        const baseList = sameCurrency.find(l => l.isBase && l.owner?.storeId === storeId);
        const entry = baseList && fixedFirstTier(entriesByList.get(baseList.id) ?? []);
        if (baseList && entry?.price != null) {
            return { amount: entry.price, list: baseList };
        }
    }
    const globals = sameCurrency
        .filter(l => l.owner?.kind === 'GLOBAL' && l.id !== list.id)
        .map(l => ({ list: l, entry: fixedFirstTier(entriesByList.get(l.id) ?? []) }))
        .filter(c => c.entry?.price != null)
        .sort((a, b) => b.list.priority - a.list.priority || a.entry!.price! - b.entry!.price!);
    return globals[0] ? { amount: globals[0].entry!.price!, list: globals[0].list } : null;
}

export function buildVariantPriceModel(data: Data | undefined): VariantPriceModel {
    const lists = data?.priceLists.items ?? [];
    const entries = data?.productVariant?.priceListEntries.items ?? [];
    const stores = data?.stores.items ?? [];
    const markets = stores.flatMap(store => store.markets.items);
    const entriesByList = new Map<string, PriceEntry[]>();
    for (const entry of entries) {
        const listEntries = entriesByList.get(entry.priceListId) ?? [];
        listEntries.push(entry);
        entriesByList.set(entry.priceListId, listEntries);
    }
    const rows = lists
        .filter(list => list.owner?.kind !== 'SELLER')
        .map(list => {
            const storeId = list.owner?.kind === 'STORE' ? list.owner.storeId : null;
            const store = stores.find(s => s.id === storeId) ?? null;
            const everyMarket = list.marketIds.length === 0;
            const reached = everyMarket
                ? markets.filter(
                      m => m.currencyCode === list.currencyCode && (!storeId || m.storeId === storeId),
                  )
                : markets.filter(m => list.marketIds.includes(m.id));
            const base = findBase(list, lists, entriesByList);
            const listEntries = [...(entriesByList.get(list.id) ?? [])].sort(
                (a, b) => a.minQuantity - b.minQuantity,
            );
            const tiers: PriceTier[] = listEntries.map(entry =>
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
                              base && entry.percentage != null
                                  ? applyPercentage(base.amount, entry.percentage)
                                  : null,
                          percentage: entry.percentage ?? null,
                      },
            );
            if (!tiers.length && list.percentageAdjustment != null) {
                tiers.push({
                    minQuantity: 1,
                    kind: 'adjustment',
                    amount: base ? applyPercentage(base.amount, list.percentageAdjustment) : null,
                    percentage: list.percentageAdjustment,
                });
            }
            return { list, store, markets: reached, everyMarket, tiers, base } satisfies VariantPriceRow;
        })
        // Base lists first, then by priority, as the server orders a variant's entries.
        .sort(
            (a, b) =>
                a.list.currencyCode.localeCompare(b.list.currencyCode) ||
                Number(b.list.isBase) - Number(a.list.isBase) ||
                b.list.priority - a.list.priority ||
                a.list.name.localeCompare(b.list.name),
        );
    const currencies = [...new Set(rows.map(r => r.list.currencyCode))].sort();
    return { rows, stores, markets, currencies };
}

export function variantPricesQueryKey(productVariantId: string) {
    return ['variantPrices', productVariantId];
}

/**
 * Every price of a variant, read without the sidebar's Store so that the page shows the same
 * prices whatever is picked there, and the mutations which change one entry at a time.
 */
export function useVariantPrices(productVariantId: string) {
    const queryClient = useQueryClient();
    const queryKey = variantPricesQueryKey(productVariantId);
    const { data, isLoading, error } = useQuery({
        queryKey,
        queryFn: () => api.query(variantPricesDocument, { id: productVariantId }, WITHOUT_SCOPE_HEADERS),
        placeholderData: undefined,
    });
    const refresh = () =>
        Promise.all([
            queryClient.invalidateQueries({ queryKey }),
            queryClient.invalidateQueries({ queryKey: variantPriceListEntriesQueryKey(productVariantId) }),
        ]);
    const upsert = useMutation({
        mutationFn: (input: {
            priceListId: string;
            minQuantity: number;
            type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT';
            price?: number;
            percentage?: number;
        }) =>
            api.mutate(
                upsertPriceListEntriesDocument,
                {
                    priceListId: input.priceListId,
                    entries: [
                        {
                            productVariantId,
                            type: input.type,
                            price: input.type === 'FIXED_PRICE' ? input.price : undefined,
                            percentage: input.type === 'PERCENTAGE_DISCOUNT' ? input.percentage : undefined,
                            minQuantity: input.minQuantity,
                        },
                    ],
                },
                WITHOUT_SCOPE_HEADERS,
            ),
        onSuccess: refresh,
    });
    const remove = useMutation({
        mutationFn: (input: { priceListId: string; entryId: string }) =>
            api.mutate(
                deletePriceListEntriesDocument,
                { priceListId: input.priceListId, ids: [input.entryId] },
                WITHOUT_SCOPE_HEADERS,
            ),
        onSuccess: refresh,
    });
    return {
        model: buildVariantPriceModel(data),
        isLoading,
        error,
        upsert,
        remove,
    };
}
