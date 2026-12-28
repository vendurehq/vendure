import type { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { type ReactNode, useMemo } from 'react';

import { type RowStoreCellProps, useRowStoreLabels } from './use-row-store-labels.js';

type StoresRow = { storeIds?: string[] | null };

/** More names than this do not fit the column, so it shows their number. */
const MAX_NAMES = 2;

/** The Stores of a row which the cell names. */
const getNamedStoreIds = ({ storeIds }: StoresRow) =>
    storeIds && storeIds.length <= MAX_NAMES ? storeIds : [];

/** The Stores of a product or a variant, by name, or their number when there are many. */
function StoresCell({ row, table }: Readonly<RowStoreCellProps<StoresRow>>) {
    const { t } = useLingui();
    const storeCount = useStoreCount();
    const { storeIds } = row.original;
    const labelFor = useRowStoreLabels(table, getNamedStoreIds);
    // The rows have no Stores until the list has loaded with this column
    if (!storeIds) {
        return null;
    }

    let label: ReactNode;
    if (storeIds.length === 0) {
        label = t`No Store`;
    } else if (storeIds.length >= storeCount) {
        label = t`All Stores`;
    } else if (storeIds.length <= MAX_NAMES) {
        label = storeIds.map(labelFor).join(', ');
    } else {
        label = <Plural value={storeIds.length} one="# Store" other="# Stores" />;
    }
    return <span className="text-muted-foreground">{label}</span>;
}

const storesColumn: ColumnDefWithMetaDependencies<any> = {
    header: () => <Trans>Stores</Trans>,
    enableSorting: false,
    enableColumnFilter: false,
    meta: { width: '12rem' },
    cell: StoresCell,
};

/**
 * Returns the column with the Stores of each row, for a list whose query selects `storeIds`. It
 * shows in a list of the records of every Store. With one Store, or in a list of one Store's
 * records, it says the same in every row, so there is none.
 */
export function useStoresColumn() {
    const { scope } = useScope();
    const isShown = useStoreCount() > 1 && scope?.kind === 'GLOBAL';
    return useMemo(
        () => ({
            /** For `customizeColumns`. */
            customizeColumns: { storeIds: isShown ? storesColumn : { meta: { disabled: true } } },
            /** For `defaultVisibility`. */
            defaultVisibility: isShown ? { storeIds: true } : {},
        }),
        [isShown],
    );
}
