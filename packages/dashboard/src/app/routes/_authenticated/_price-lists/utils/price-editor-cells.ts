import { marketPriceListCodes } from '../../../../common/prices/market-price/dedicated-list.js';
import { MAX_PRICE_COLUMNS } from '../../../../common/prices/price-editor-search.js';
import type { PriceStores, VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import {
    comparePrices,
    type EntryRead,
    inheritedPrice,
    isSharedDefault,
    marketReach,
    type MarketReach,
    type PriceRow,
} from '../../../../common/prices/variant-prices.js';

import { cellKey, parseValue, type Draft } from './price-editor-drafts.js';

/** A stored entry of a variant, as the editor reads it. */
export interface EditorEntry {
    id: string;
    updatedAt: string;
    type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT';
    price?: number | null;
    percentage?: number | null;
    minQuantity: number;
    priceListId: string;
}

/** A row of the editor: a variant with its entries in the lists the editor reads. */
export interface EditorVariant {
    id: string;
    name: string;
    sku: string;
    /** The Stores that list the variant, or have paused it. */
    storeIds: string[];
    entries: EditorEntry[];
}

type Market = PriceStores['items'][number]['store']['markets']['items'][number];

/** The Stores the editor can read, with their Markets. */
export interface EditorStores {
    totalItems: number;
    items: Array<{
        id: string;
        code: string;
        markets: { totalItems: number; items: Market[] };
    }>;
}

/** The Markets a list reaches, and the Stores they belong to. */
export type ColumnReach = MarketReach & { storeIds: Set<string> };

/**
 * The reach of a list as a column: the Markets of every Store the editor can read, not only of the
 * Stores that list one variant. A Seller list reaches the Stores its Seller sells in, which depends
 * on the variant, so its reach stays unknown here.
 */
export function columnReach(
    list: VariantPriceList,
    stores: EditorStores | undefined,
    global: boolean,
): ColumnReach {
    const listings: PriceStores | undefined = stores && {
        totalItems: stores.totalItems,
        items: stores.items.map(store => ({ status: 'LISTED' as const, sellerListings: [], store })),
    };
    const storeIds = new Set(
        stores?.items
            .filter(
                store =>
                    (list.owner?.kind === 'GLOBAL' || list.owner?.storeId === store.id) &&
                    store.markets.items.some(
                        market =>
                            market.currencyCode === list.currencyCode &&
                            (!list.marketIds.length || list.marketIds.includes(market.id)),
                    ),
            )
            .map(store => store.id),
    );
    return { ...marketReach(list, listings, global), storeIds };
}

/** What the first line of a column header says about where the list applies. */
export type ReachLabel =
    | { kind: 'every'; currencyCode: string }
    | { kind: 'markets'; codes: string[] }
    | { kind: 'count'; markets: number; stores: number }
    | { kind: 'none' }
    | { kind: 'unknown' };

export function reachLabel(list: VariantPriceList, reach: ColumnReach): ReachLabel {
    if (!reach.markets.length) {
        return reach.complete ? { kind: 'none' } : { kind: 'unknown' };
    }
    if (list.owner?.kind === 'GLOBAL' && !list.marketIds.length) {
        return { kind: 'every', currencyCode: list.currencyCode };
    }
    if (reach.storeIds.size <= 1 && reach.markets.length <= 3) {
        return { kind: 'markets', codes: reach.markets.map(market => market.code) };
    }
    return { kind: 'count', markets: reach.markets.length, stores: reach.storeIds.size };
}

/**
 * What a cell shows: the price at quantity one of a variant in a list, the price of its first
 * quantity tier when it has none at one, or why there is none.
 */
export type PriceCell =
    | { kind: 'price'; entry: EditorEntry; amount: number }
    | { kind: 'percentage'; entry: EditorEntry; percentage: number }
    | { kind: 'tiered'; entry: EditorEntry }
    /** A tier row without its own entry: the list's nearest tier below it applies. */
    | { kind: 'lowerTier'; entry: EditorEntry }
    | { kind: 'inherited'; amount: number; from: VariantPriceList }
    | { kind: 'listWide'; percentage: number }
    | { kind: 'missing' }
    | { kind: 'notSet' }
    | { kind: 'notListed' }
    /** The variant has more entries than the editor reads, so the cell shows none of them. */
    | { kind: 'overflow' }
    /** The column was added, and its entries are still loading. */
    | { kind: 'loading' };

/**
 * The cell of a variant in a list. A stored entry at quantity one always shows, zero included.
 * Without one, the cell says what buyers get instead: the shared default a Store base list falls
 * back to, the list-wide adjustment, or the first quantity tier of the list. A base list that
 * reaches a Store listing the variant, and has none of these, is missing a price. A list that
 * reaches none of the variant's Stores does not apply to it.
 */
export function priceCell(
    variant: EditorVariant,
    list: VariantPriceList,
    reach: ColumnReach,
    sharedDefaults: VariantPriceList[],
): PriceCell {
    const tiers = storedTiers(variant, list);
    const own = ownCell(tiers, 1);
    if (own) {
        return own;
    }
    if (!appliesTo(variant, list, reach)) {
        return { kind: 'notListed' };
    }
    const amounts = new Map<string, number>();
    const rows: PriceRow[] = sharedDefaults.flatMap(shared => {
        const stored = variant.entries.find(
            item => item.priceListId === shared.id && item.minQuantity === 1 && item.type === 'FIXED_PRICE',
        );
        if (stored?.price == null) {
            return [];
        }
        amounts.set(shared.id, stored.price);
        return [{ list: shared, id: stored.id, minQuantity: 1, type: stored.type, value: '' }];
    });
    const source = inheritedPrice(list, rows);
    const amount = source && amounts.get(source.list.id);
    if (source && amount != null) {
        return { kind: 'inherited', amount, from: source.list };
    }
    if (list.percentageAdjustment != null) {
        return { kind: 'listWide', percentage: list.percentageAdjustment };
    }
    if (tiers.length) {
        return { kind: 'tiered', entry: tiers[0] };
    }
    if (list.isBase && reach.storeIds.size > 0) {
        return { kind: 'missing' };
    }
    return { kind: 'notSet' };
}

/**
 * The cell of a variant's quantity tier in a list: the list's entry at that minimum quantity.
 * Without one, buyers who order that many get the list's nearest tier below it, else the list-wide
 * adjustment, else the next list that applies.
 */
export function tierCell(
    variant: EditorVariant,
    list: VariantPriceList,
    reach: ColumnReach,
    minQuantity: number,
): PriceCell {
    const tiers = storedTiers(variant, list);
    const own = ownCell(tiers, minQuantity);
    if (own) {
        return own;
    }
    if (!appliesTo(variant, list, reach)) {
        return { kind: 'notListed' };
    }
    const below = tiers.filter(item => item.minQuantity < minQuantity);
    if (below.length) {
        return { kind: 'lowerTier', entry: below[below.length - 1] };
    }
    if (list.percentageAdjustment != null) {
        return { kind: 'listWide', percentage: list.percentageAdjustment };
    }
    return { kind: 'notSet' };
}

/** The entries of a variant in a list that hold a value, from the lowest minimum quantity. */
function storedTiers(variant: EditorVariant, list: VariantPriceList) {
    return variant.entries
        .filter(item => item.priceListId === list.id && isStored(item))
        .sort((a, b) => a.minQuantity - b.minQuantity);
}

/** The cell of the list's own entry at a minimum quantity, if it has one. */
function ownCell(tiers: EditorEntry[], minQuantity: number): PriceCell | undefined {
    const entry = tiers.find(item => item.minQuantity === minQuantity);
    if (entry?.type === 'PERCENTAGE_DISCOUNT' && entry.percentage != null) {
        return { kind: 'percentage', entry, percentage: entry.percentage };
    }
    if (entry?.type === 'FIXED_PRICE' && entry.price != null) {
        return { kind: 'price', entry, amount: entry.price };
    }
}

/**
 * Whether a list reaches a Store that lists the variant. The reach of a Seller list, or of a list
 * beyond the Stores the editor read, is unknown. Such a list is taken to apply to every variant
 * that some Store lists.
 */
function appliesTo(variant: EditorVariant, list: VariantPriceList, reach: ColumnReach) {
    const known = reach.complete && list.owner?.kind !== 'SELLER';
    return (
        variant.storeIds.length > 0 &&
        (!known || !reach.storeIds.size || variant.storeIds.some(id => reach.storeIds.has(id)))
    );
}

/** The stored entry of a variant in a list from a quantity, as a change to it expects to find it. */
export function storedEntry(variant: EditorVariant, listId: string, minQuantity = 1): EntryRead | undefined {
    const entry = variant.entries.find(
        item => item.priceListId === listId && item.minQuantity === minQuantity,
    );
    return (
        entry && {
            id: entry.id,
            updatedAt: entry.updatedAt,
            type: entry.type,
            price: entry.price ?? null,
            percentage: entry.percentage ?? null,
        }
    );
}

/**
 * The variants with their drafts in place of their entries: a valid value replaces or adds the
 * entry, and a removal drops it. So every cell shows what buyers get once the drafts are saved,
 * also a Store base list that falls back to a changed shared default. A draft that is not a price
 * changes nothing.
 */
export function withDrafts<V extends EditorVariant>(
    variants: V[],
    drafts: ReadonlyMap<string, Draft>,
    precision: number,
): V[] {
    if (!drafts.size) {
        return variants;
    }
    const byVariant = new Map<string, Draft[]>();
    for (const draft of drafts.values()) {
        byVariant.set(draft.variant.id, [...(byVariant.get(draft.variant.id) ?? []), draft]);
    }
    return variants.map(variant => {
        const own = byVariant.get(variant.id);
        if (!own) {
            return variant;
        }
        const replaced = new Set<string>();
        const added: EditorEntry[] = [];
        for (const draft of own) {
            const { change, read, list, minQuantity } = draft;
            if (change.kind === 'remove') {
                replaced.add(draft.key);
                continue;
            }
            const parsed = parseValue(change, list, precision);
            if (!parsed.ok) {
                continue;
            }
            replaced.add(draft.key);
            added.push({
                id: read?.id ?? '',
                updatedAt: read?.updatedAt ?? '',
                type: change.type,
                ...(change.type === 'FIXED_PRICE'
                    ? { price: parsed.amount, percentage: null }
                    : { price: null, percentage: parsed.amount }),
                minQuantity,
                priceListId: list.id,
            });
        }
        const entries = variant.entries.filter(
            item => !replaced.has(cellKey(item.priceListId, variant.id, item.minQuantity)),
        );
        return { ...variant, entries: [...entries, ...added] };
    });
}

/** Whether an entry holds a value: a fixed price or a discount. */
function isStored(entry: EditorEntry) {
    return entry.type === 'PERCENTAGE_DISCOUNT' ? entry.percentage != null : entry.price != null;
}

/**
 * Whether the entries on screen were read for a column: those of its list and of the shared
 * default of its currency, which a Store base list falls back to. `loadedListIds` holds the lists
 * whose entries were read, or is undefined when the entries of every list were read.
 */
export function columnLoaded(
    list: VariantPriceList,
    sharedDefaults: VariantPriceList[],
    loadedListIds: ReadonlySet<string> | undefined,
) {
    if (!loadedListIds) {
        return true;
    }
    const shared = sharedDefaults.filter(item => item.currencyCode === list.currencyCode);
    return [list, ...shared].every(item => loadedListIds.has(item.id));
}

/**
 * The cell of each row in a column, by row key: loading, too many entries to show, or the price of
 * the variant at the row's minimum quantity.
 */
export function columnCells(
    rows: Array<{ key: string; minQuantity: number; variant: EditorVariant & { overflow: boolean } }>,
    list: VariantPriceList,
    reach: ColumnReach,
    sharedDefaults: VariantPriceList[],
    loadedListIds: ReadonlySet<string> | undefined,
) {
    const loaded = columnLoaded(list, sharedDefaults, loadedListIds);
    return new Map<string, PriceCell>(
        rows.map(({ key, minQuantity, variant }) => [
            key,
            !loaded
                ? { kind: 'loading' }
                : variant.overflow
                  ? { kind: 'overflow' }
                  : minQuantity === 1
                    ? priceCell(variant, list, reach, sharedDefaults)
                    : tierCell(variant, list, reach, minQuantity),
        ]),
    );
}

function sameOwner(a: VariantPriceList, b: VariantPriceList) {
    return (
        a.owner?.kind === b.owner?.kind &&
        (a.owner?.storeId ?? null) === (b.owner?.storeId ?? null) &&
        (a.owner?.sellerId ?? null) === (b.owner?.sellerId ?? null)
    );
}

function uniqueIds(lists: Array<VariantPriceList | undefined>) {
    return [...new Set(lists.flatMap(list => (list ? [list.id] : [])))].slice(0, MAX_PRICE_COLUMNS);
}

/**
 * The columns that a price list opens with: the list, then the base list of its owner and
 * currency, then the shared default of its currency. `candidates` are the lists of its currency.
 */
export function listSourceColumns(list: VariantPriceList, candidates: VariantPriceList[]) {
    const base = candidates.find(item => item.isBase && sameOwner(item, list));
    const shared = candidates.find(item => isSharedDefault(item) && item.currencyCode === list.currencyCode);
    return uniqueIds([list, base, shared]);
}

/**
 * The columns that the missing prices of a Market open with: the base list of its Store in its
 * currency, the shared default of that currency, and the Market's own price lists.
 */
export function missingSourceColumns(
    market: Parameters<typeof marketPriceListCodes>[0] & { storeId: string },
    candidates: VariantPriceList[],
) {
    const own = candidates.filter(
        list =>
            list.owner?.kind === 'STORE' &&
            list.owner.storeId === market.storeId &&
            list.currencyCode === market.currencyCode,
    );
    const codes = marketPriceListCodes(market);
    return uniqueIds([
        own.find(list => list.isBase),
        candidates.find(list => isSharedDefault(list) && list.currencyCode === market.currencyCode),
        ...own.filter(list => codes.includes(list.code)),
    ]);
}

/**
 * The columns that selected variants open with: every list that holds a price of one of them,
 * and the shared default of each of their currencies, in the order of the variant page.
 */
export function entrySourceColumns(lists: VariantPriceList[]) {
    return uniqueIds([...lists].sort(comparePrices));
}
