/**
 * The id of the Owner faceted filter of a list. It is not a field of the list query:
 * {@link transformOwnerFilter} turns it into a filter on `ownerStoreId` and `ownerSellerId`.
 */
export const OWNER_FILTER_ID = 'ownerFilter';

/** The Owner filter value for globally owned rows. */
export const GLOBAL_OWNER_VALUE = 'global';
/** The Owner filter value for the rows of any Seller. */
export const SELLER_OWNER_VALUE = 'seller';
const STORE_OWNER_PREFIX = 'store:';

/**
 * The Owner filter value for the rows of one Store.
 */
export function storeOwnerValue(storeId: string): string {
    return `${STORE_OWNER_PREFIX}${storeId}`;
}

/**
 * The Store of an Owner filter value for one Store, or undefined for any other value.
 */
export function storeIdOfOwnerValue(value: unknown): string | undefined {
    return typeof value === 'string' &&
        value.startsWith(STORE_OWNER_PREFIX) &&
        value.length > STORE_OWNER_PREFIX.length
        ? value.slice(STORE_OWNER_PREFIX.length)
        : undefined;
}

type Filter = Record<string, unknown>;

/**
 * The list filter for one Owner filter value, or undefined for a value it does not know.
 */
export function ownerFilterCondition(value: string): Filter | undefined {
    if (value === GLOBAL_OWNER_VALUE) {
        return { _and: [{ ownerStoreId: { isNull: true } }, { ownerSellerId: { isNull: true } }] };
    }
    if (value === SELLER_OWNER_VALUE) {
        return { ownerSellerId: { isNull: false } };
    }
    const storeId = storeIdOfOwnerValue(value);
    if (storeId) {
        return { ownerStoreId: { eq: storeId } };
    }
    return undefined;
}

/**
 * Removes the Owner faceted filter from the variables of a list query, so a stale filter kept in
 * the URL after switching out of the global scope does not restrict the list.
 */
export function stripOwnerFilter<V>(variables: V): V {
    const options = (variables as { options?: { filter?: { _and?: Filter[]; [key: string]: unknown } } })
        .options;
    const conditions = options?.filter?._and;
    if (!options?.filter || !conditions?.some(c => OWNER_FILTER_ID in c)) {
        return variables;
    }
    const remaining = conditions.filter(c => !(OWNER_FILTER_ID in c));
    const { _and: _removed, ...restFilter } = options.filter;
    const nextFilter =
        remaining.length > 0
            ? { ...restFilter, _and: remaining }
            : Object.keys(restFilter).length > 0
              ? restFilter
              : undefined;
    return { ...variables, options: { ...options, filter: nextFilter } };
}

/**
 * Replaces the Owner faceted filter in the variables of a list query with a filter on
 * `ownerStoreId` and `ownerSellerId`: a row matches if it matches any of the picked owners. A list
 * without the Owner filter is returned as it is.
 */
export function transformOwnerFilter<V>(variables: V): V {
    const options = (variables as { options?: { filter?: { _and?: Filter[]; [key: string]: unknown } } })
        .options;
    const conditions = options?.filter?._and;
    if (!options?.filter || !conditions?.some(c => OWNER_FILTER_ID in c)) {
        return variables;
    }
    const _and: Filter[] = [];
    for (const condition of conditions) {
        if (!(OWNER_FILTER_ID in condition)) {
            _and.push(condition);
            continue;
        }
        const selected = ((condition[OWNER_FILTER_ID] as { in?: string[] } | undefined)?.in ?? [])
            .map(ownerFilterCondition)
            .filter((c): c is Filter => !!c);
        if (selected.length > 0) {
            _and.push({ _or: selected });
        }
    }
    const { _and: _removed, ...restFilter } = options.filter;
    const nextFilter =
        _and.length > 0
            ? { ...restFilter, _and }
            : Object.keys(restFilter).length > 0
              ? restFilter
              : undefined;
    return { ...variables, options: { ...options, filter: nextFilter } };
}
