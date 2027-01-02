import type {
    ListRowGroupHeading,
    ListRowGroups,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { type ReactNode, useMemo } from 'react';

type Sort = Record<string, 'ASC' | 'DESC'>;
type ListVariables = { options?: { sort?: Sort; [key: string]: unknown }; [key: string]: unknown };

/**
 * The server sorts by the fields in the order of the schema, not in the order of the request, and
 * these come before `storeId`. A sort by one of them would mix the rows of the Stores.
 */
const SORTED_BEFORE_STORE = ['id', 'createdAt', 'updatedAt'];

const NOT_SORTABLE = Object.fromEntries(SORTED_BEFORE_STORE.map(field => [field, { enableSorting: false }]));

/** Sorts the rows by Store, and within a Store by the list's own sort, or else by code. */
export function sortByStore<V extends ListVariables>(variables: V): V {
    const own = Object.entries(variables.options?.sort ?? {}).filter(
        ([field]) => !SORTED_BEFORE_STORE.includes(field),
    );
    const sort: Sort = { storeId: 'ASC', ...(own.length > 0 ? Object.fromEntries(own) : { code: 'ASC' }) };
    return { ...variables, options: { ...variables.options, sort } };
}

/** The Store's name and the number of its rows on all pages, such as "Brand Alpha · 3 Markets". */
function StoreGroupHeading({
    groupId,
    groupIds,
    total,
    renderTotal,
}: Readonly<ListRowGroupHeading & { renderTotal: (total: number) => ReactNode }>) {
    // The names of all Stores on the page, so that its headings share one request
    const idsKey = groupIds.join(',');
    const scopes = useMemo(
        () => idsKey.split(',').map(storeId => ({ kind: 'STORE' as const, storeId })),
        [idsKey],
    );
    const { labelFor } = useScopeLabels(scopes);
    return (
        <>
            {labelFor({ kind: 'STORE', storeId: groupId })}
            {total !== undefined && <> · {renderTotal(total)}</>}
        </>
    );
}

/**
 * Lists the records which belong to one Store each, such as Markets, of every Store at once. In the
 * All Stores scope of a shop with several Stores, the rows of each Store follow under a heading. The
 * scope of one Store lists the records of that Store, without a heading.
 *
 * Spread `listProps` into the list, and pass the list's own `customizeColumns` and
 * `transformVariables` through the returned ones. The list query needs an `$allStores` variable.
 */
export function useStoreGroups({
    loadTotals,
    renderTotal,
}: {
    loadTotals: ListRowGroups['loadTotals'];
    renderTotal: (total: number) => ReactNode;
}) {
    const { scope } = useScope();
    const filterScope = useLocalScope()?.scope;
    const allStores = scope?.kind === 'GLOBAL';
    const isGrouped = useStoreCount() > 1 && allStores;
    const rowGroups: ListRowGroups = {
        field: 'storeId',
        loadTotals,
        renderHeading: heading => <StoreGroupHeading {...heading} renderTotal={renderTotal} />,
    };
    return {
        listProps: {
            rowGroups: isGrouped ? rowGroups : undefined,
            // The scope says whether to ask for the rows of all Stores
            queryEnabled: !!scope,
            isLoading: !scope,
            transformQueryKey: (queryKey: any[]) => [...queryKey, { allStores }],
        },
        customizeColumns: {
            ...(isGrouped ? NOT_SORTABLE : {}),
            // The headings and the Store filter name the Stores
            storeId: { meta: { disabled: true } },
        },
        transformVariables: <V extends ListVariables>(variables: V): V => {
            const withStores = { ...variables, allStores };
            return isGrouped ? sortByStore(withStores) : withStores;
        },
        /** The search of a link to a new record: the Store by which the list is filtered. */
        newRecordSearch: { store: filterScope?.kind === 'STORE' ? filterScope.storeId : undefined },
    };
}
