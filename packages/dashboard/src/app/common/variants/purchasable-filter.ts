import type { ColumnFiltersState } from '@tanstack/react-table';

/**
 * The id of the Purchasable faceted filter on the Product Variants list. It is not a field of
 * `ProductVariantFilterParameter`: {@link applyPurchasableVariantIds} strips it and constrains
 * the list by the variant ids returned by `search(input: { purchasable })`.
 */
export const PURCHASABLE_FILTER_ID = 'purchasableFilter';

/** React Query key prefix for the purchasable variant ID search query. */
export const PURCHASABLE_VARIANT_IDS_QUERY_KEY = 'purchasableVariantIds';

/**
 * Maximum number of matching variant IDs fetched from `search(input: { purchasable })` and
 * forwarded to `productVariants(filter: { id: { in } })`. Kept well below SQLite (999) and
 * MSSQL (2,100) bind-parameter limits.
 */
export const MAX_PURCHASABLE_VARIANT_IDS = 500;

/** The faceted filter value for purchasable variants. */
export const PURCHASABLE_TRUE_VALUE = 'true';
/** The faceted filter value for non-purchasable variants. */
export const PURCHASABLE_FALSE_VALUE = 'false';

type Filter = Record<string, unknown>;
type ListVariables = {
    options?: {
        filter?: { _and?: Filter[]; [key: string]: unknown };
        [key: string]: unknown;
    };
    [key: string]: unknown;
};

/**
 * Extracts real variant IDs from search results, dropping synthetic `'0'` IDs emitted for
 * variant-less products.
 */
export function extractSearchVariantIds(items: ReadonlyArray<{ productVariantId: string }>): string[] {
    const ids: string[] = [];
    for (const item of items) {
        if (item.productVariantId && item.productVariantId !== '0') {
            ids.push(item.productVariantId);
        }
    }
    return ids;
}

/**
 * Returns true if the error indicates that no search plugin is configured on the server.
 */
export function isNoSearchPluginError(error: unknown): boolean {
    if (!error) {
        return false;
    }
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('no-search-plugin-configured');
}

/**
 * Removes any `PURCHASABLE_FILTER_ID` entry from a table's `columnFilters` array.
 */
export function removePurchasableColumnFilter(
    columnFilters: ColumnFiltersState | undefined,
): ColumnFiltersState {
    if (!columnFilters?.length) {
        return [];
    }
    return columnFilters.filter(f => f.id !== PURCHASABLE_FILTER_ID);
}

/**
 * Reads the effective `SearchInput.purchasable` boolean from the table's column filters.
 * Returns `undefined` when the filter is absent, empty, or has both values selected.
 */
export function getPurchasableFilterSelection(
    columnFilters: ColumnFiltersState | undefined,
): boolean | undefined {
    const entry = columnFilters?.find(f => f.id === PURCHASABLE_FILTER_ID);
    if (!entry) {
        return undefined;
    }
    const rawValues = Array.isArray(entry.value) ? entry.value : [entry.value];
    let hasTrue = false;
    let hasFalse = false;
    for (const raw of rawValues) {
        if (raw === true || raw === PURCHASABLE_TRUE_VALUE) {
            hasTrue = true;
        } else if (raw === false || raw === PURCHASABLE_FALSE_VALUE) {
            hasFalse = true;
        }
    }
    if (hasTrue && !hasFalse) {
        return true;
    }
    if (!hasTrue && hasFalse) {
        return false;
    }
    return undefined;
}

/**
 * Removes the Purchasable faceted filter from the variables of a list query, so a stale filter
 * kept in the URL or table settings after switching out of a Store scope does not fail or
 * restrict the list.
 */
export function stripPurchasableFilter<V>(variables: V): V {
    const options = (variables as ListVariables).options;
    const filter = options?.filter;
    if (!filter) {
        return variables;
    }
    const hasTopLevel = PURCHASABLE_FILTER_ID in filter;
    const conditions = filter._and;
    const hasInAnd = !!conditions?.some(c => PURCHASABLE_FILTER_ID in c);
    if (!hasTopLevel && !hasInAnd) {
        return variables;
    }
    const { [PURCHASABLE_FILTER_ID]: _removedTop, _and: _removedAnd, ...restFilter } = filter;
    const remaining = conditions?.filter(c => !(PURCHASABLE_FILTER_ID in c)) ?? [];
    const nextFilter =
        remaining.length > 0
            ? { ...restFilter, _and: remaining }
            : Object.keys(restFilter).length > 0
              ? restFilter
              : undefined;
    return { ...variables, options: { ...options, filter: nextFilter } };
}

/**
 * Strips the Purchasable faceted filter from the list query variables and, when `variantIds` is
 * provided, constrains the query to those variant ids (`id: { in: variantIds }`).
 */
export function applyPurchasableVariantIds<V>(variables: V, variantIds: string[] | undefined): V {
    const stripped = stripPurchasableFilter(variables);
    if (variantIds === undefined) {
        return stripped;
    }
    const options = (stripped as ListVariables).options ?? {};
    const existingFilter = options.filter ?? {};
    const { _and: existingAnd, ...restFilter } = existingFilter;
    const nextAnd: Filter[] = [...(existingAnd ?? []), { id: { in: variantIds } }];
    return {
        ...stripped,
        options: {
            ...options,
            filter: {
                ...restFilter,
                _and: nextAnd,
            },
        },
    };
}
