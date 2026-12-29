import { type OwnerColumnOptions, useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';

import { useHasSeveralOwners } from './use-has-sellers.js';

/**
 * The Owner column of the products or the variants. In a shop with one Store and no Sellers there is
 * no other Store or Seller to tell apart, so there is no column. It is left out and not hidden,
 * because the table settings would keep a hidden column hidden when a second Store comes. The Owner
 * filter stays: it takes no room in the table, and it still finds the rows without an owner.
 */
export function useCatalogOwnerColumn(options?: OwnerColumnOptions): ReturnType<typeof useOwnerColumn> {
    const column = useOwnerColumn(options);
    const hasSeveralOwners = useHasSeveralOwners();
    if (hasSeveralOwners) {
        return column;
    }
    const { owner: _owner, ...additionalColumns } = column.additionalColumns;
    return { ...column, customizeColumns: { owner: { meta: { disabled: true } } }, additionalColumns };
}
