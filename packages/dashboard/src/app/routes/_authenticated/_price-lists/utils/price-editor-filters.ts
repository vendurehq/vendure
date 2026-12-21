import {
    validatePriceEditorSearch,
    type PriceEditorFilter,
    type PriceEditorSearch,
} from '../../../../common/prices/price-editor-search.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import { isSharedDefault } from '../../../../common/prices/variant-prices.js';

import { priceCell, type ColumnReach, type EditorVariant } from './price-editor-cells.js';
import { parseValue, type Draft } from './price-editor-drafts.js';

/**
 * The most variants a filter of stored prices reads. Up to this many, the filter covers the whole
 * source. A larger source is filtered one page at a time, because no query returns the variants
 * that have, or lack, an entry in a set of lists.
 */
export const MAX_FILTERED_VARIANTS = 500;

/**
 * The most entries a filter reads of a price list. A list is read by its entries, one per tier,
 * so a list of `MAX_FILTERED_VARIANTS` variants with several tiers each still fits.
 */
export const MAX_FILTERED_ENTRIES = 5000;

/** The variants, or price list entries, per read while a filter reads a whole source. */
export const FILTER_READ_SIZE = 100;

/** The filters that read the stored prices of every row. */
export type StoredFilter = Extract<PriceEditorFilter, 'missing' | 'overrides'>;

export function isStoredFilter(filter: PriceEditorFilter | undefined): filter is StoredFilter {
    return filter === 'missing' || filter === 'overrides';
}

/** The variants whose name or SKU contains the term. */
export function searchFilter(term: string) {
    return { _or: [{ name: { contains: term } }, { sku: { contains: term } }] };
}

/**
 * Whether a variant's own price in a list replaces the shared default it would otherwise get,
 * such as a Store base list's price where the shared default of its currency has one too.
 */
function overridesSharedDefault(
    variant: EditorVariant,
    list: VariantPriceList,
    reach: ColumnReach,
    sharedDefaults: VariantPriceList[],
) {
    if (isSharedDefault(list)) {
        return false;
    }
    const own = priceCell(variant, list, reach, sharedDefaults);
    if (own.kind !== 'price' && own.kind !== 'percentage') {
        return false;
    }
    const entries = variant.entries.filter(
        entry => !(entry.priceListId === list.id && entry.minQuantity === 1),
    );
    return priceCell({ ...variant, entries }, list, reach, sharedDefaults).kind === 'inherited';
}

/**
 * Whether a variant shows under a filter of its stored prices, in the editor's columns. Missing:
 * a base list has no price for a variant that a Store it reaches lists. Overrides: a list holds
 * its own price where the variant would get the shared default. A variant with more entries than
 * the editor reads shows none of them, so it matches neither.
 */
export function storedMatch(
    filter: StoredFilter,
    variant: EditorVariant & { overflow?: boolean },
    columns: ReadonlyArray<{ list: VariantPriceList; reach: ColumnReach }>,
    sharedDefaults: VariantPriceList[],
) {
    if (variant.overflow) {
        return false;
    }
    return columns.some(({ list, reach }) =>
        filter === 'missing'
            ? priceCell(variant, list, reach, sharedDefaults).kind === 'missing'
            : overridesSharedDefault(variant, list, reach, sharedDefaults),
    );
}

/** The variants that hold the drafts that `matches` accepts, once each, in the drafts' order. */
export function draftedVariantIds(drafts: Iterable<Draft>, matches: (draft: Draft) => boolean = () => true) {
    const ids = new Set<string>();
    for (const draft of drafts) {
        if (matches(draft)) {
            ids.add(draft.variant.id);
        }
    }
    return [...ids];
}

/** Whether a draft shows an error: a value that is not a price, or a save that failed for it. */
export function draftHasError(draft: Draft, failures: ReadonlyMap<string, unknown>, precision: number) {
    return (
        failures.has(draft.key) ||
        (draft.change.kind === 'set' && !parseValue(draft.change, draft.list, precision).ok)
    );
}

/** The parts of the editor's URL that a saved selection keeps. The page always starts at 1. */
const SELECTION_KEYS = ['source', 'lists', 'filter', 'q', 'tiers'] as const;

/**
 * The URL a saved selection keeps. Changed and Errors follow the drafts of one session, so only a
 * filter of stored prices is kept.
 */
function keptSearch(search: PriceEditorSearch): PriceEditorSearch {
    return isStoredFilter(search.filter) ? search : { ...search, filter: undefined };
}

/** A view as the saved views store it: one `{ id, value }` per part of the URL. */
export function selectionFilters(search: PriceEditorSearch) {
    const kept = keptSearch(search);
    return SELECTION_KEYS.flatMap(id => (kept[id] == null ? [] : [{ id, value: kept[id] }]));
}

/**
 * The URL of a saved selection. A saved view is stored data that may be old or edited elsewhere,
 * so it goes through the same check as a typed URL.
 */
export function selectionSearch(filters: ReadonlyArray<{ id: string; value: unknown }>): PriceEditorSearch {
    const values: Record<string, unknown> = {};
    for (const item of Array.isArray(filters) ? filters : []) {
        if ((SELECTION_KEYS as readonly unknown[]).includes(item?.id)) {
            values[item.id] = item.value;
        }
    }
    return keptSearch(validatePriceEditorSearch(values));
}
