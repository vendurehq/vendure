import { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';

/**
 * The column of a faceted filter which is not a field of the list, for `additionalColumns`. The
 * table reads the filter's value from it, and shows nothing.
 */
export const hiddenFilterColumn: ColumnDefWithMetaDependencies<any> = {
    header: '',
    cell: () => null,
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: false,
};

type Filter = Record<string, unknown>;
type ListVariables = {
    options?: {
        filter?: { _and?: Filter[]; [key: string]: unknown };
        [key: string]: unknown;
    };
};

/**
 * Removes a faceted filter which is not a field of the list from the variables of the list query,
 * so that a filter kept in the URL, the table settings or a saved view does not fail the list where
 * the filter is not offered.
 */
export function stripListFilter<V>(variables: V, filterId: string): V {
    const options = (variables as ListVariables).options;
    const filter = options?.filter;
    if (!filter) {
        return variables;
    }
    const conditions = filter._and;
    if (!(filterId in filter) && !conditions?.some(c => filterId in c)) {
        return variables;
    }
    const { [filterId]: _removed, _and: _conditions, ...restFilter } = filter;
    const remaining = conditions?.filter(c => !(filterId in c)) ?? [];
    let nextFilter: Filter | undefined;
    if (remaining.length > 0) {
        nextFilter = { ...restFilter, _and: remaining };
    } else if (Object.keys(restFilter).length > 0) {
        nextFilter = restFilter;
    }
    return { ...variables, options: { ...options, filter: nextFilter } };
}
