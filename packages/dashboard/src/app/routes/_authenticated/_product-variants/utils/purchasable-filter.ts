import type { ColumnFiltersState } from '@tanstack/react-table';

/**
 * The id of the Purchasable faceted filter on the Product Variants list. It is not a field of
 * `ProductVariantFilterParameter`: {@link applyPurchasableVariantIds} strips it and constrains
 * the list by the variant ids returned by `search(input: { purchasable })`.
 */
export const PURCHASABLE_FILTER_ID = 'purchasableFilter';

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
