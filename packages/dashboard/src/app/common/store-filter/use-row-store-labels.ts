import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useMemo } from 'react';

/** The part of a cell's context which {@link useRowStoreLabels} needs, for rows of any list. */
export interface RowStoreCellProps<TRow> {
    row: { original: TRow };
    table: {
        getRowModel: () => { rows: ReadonlyArray<{ original: TRow }> };
        getColumn: (columnId: string) => { getIsVisible: () => boolean } | undefined;
    };
}

/**
 * Names the Stores of the rows of a list in a cell. The names of all rows are looked up together, so
 * a page of the list sends one request. `enabled: false` looks up nothing, for an administrator
 * without access to Stores, and names each Store by its id.
 */
export function useRowStoreLabels<TRow>(
    table: Pick<RowStoreCellProps<TRow>['table'], 'getRowModel'>,
    getStoreIds: (row: TRow) => readonly string[],
    { enabled = true }: { enabled?: boolean } = {},
): (storeId: string) => string {
    const ids = enabled ? table.getRowModel().rows.flatMap(row => getStoreIds(row.original)) : [];
    const idsKey = Array.from(new Set(ids))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .join(',');
    const scopes = useMemo(
        () => (idsKey ? idsKey.split(',').map(storeId => ({ kind: 'STORE' as const, storeId })) : []),
        [idsKey],
    );
    const { labelFor } = useScopeLabels(scopes);
    return storeId => labelFor({ kind: 'STORE', storeId });
}
