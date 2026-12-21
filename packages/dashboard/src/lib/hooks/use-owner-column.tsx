import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import {
    GLOBAL_OWNER_VALUE,
    OWNER_FILTER_ID,
    SELLER_OWNER_VALUE,
    storeOwnerValue,
    stripOwnerFilter,
    transformOwnerFilter,
} from '@/vdb/utils/owner-filter.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';

/**
 * @description
 * The options of {@link useOwnerColumn}.
 *
 * @docsCategory hooks
 * @docsPage useOwnerColumn
 * @since 4.0.0
 */
export interface OwnerColumnOptions {
    /**
     * Reads the owner of a row whose list query has no `owner` field, such as a ProductVariant,
     * which is owned by its Product. The column is then an additional column, not the `owner`
     * field's own.
     */
    getOwner?: (row: any) => RoleScope | null | undefined;
    /**
     * The fields of the list query which `getOwner` reads, so that they are always selected.
     */
    dependencies?: string[];
}

const hiddenColumn: ColumnDefWithMetaDependencies<any> = {
    header: '',
    cell: () => null,
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: false,
};

/**
 * @description
 * Returns what a `ListPage` of owned entities, such as Products, Collections or Promotions, needs
 * for an Owner column and an Owner filter. Both are shown when the server lists the rows of every
 * owner, in a global scope, and left out in a Store or Seller scope, where every row is the
 * scope's own or global. The filter offers the global rows, the rows of any Seller, and those of
 * each Store loaded by {@link useScope}.
 *
 * The list query selects `owner { kind storeId sellerId }`, or `getOwner` reads it from another
 * field. Spread the returned objects into the `ListPage` props, and pass the list's own
 * `transformVariables` through `transformVariables`.
 *
 * @example
 * ```tsx
 * const owner = useOwnerColumn();
 * <ListPage
 *     customizeColumns={{ ...owner.customizeColumns }}
 *     additionalColumns={{ ...owner.additionalColumns }}
 *     facetedFilters={{ ...owner.facetedFilters }}
 *     defaultVisibility={{ name: true, ...owner.defaultVisibility }}
 *     transformVariables={owner.transformVariables}
 *     ...
 * />
 * ```
 *
 * @docsCategory hooks
 * @docsPage useOwnerColumn
 * @docsWeight 0
 * @since 4.0.0
 */
export function useOwnerColumn(options: OwnerColumnOptions = {}) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const { isGlobal, stores } = useScope();
    const { getOwner, dependencies } = options;
    const storeItems = stores.items;

    return useMemo(() => {
        const globalLabel = t`Global`;
        const ownerColumn: ColumnDefWithMetaDependencies<any> = {
            header: () => t`Owner`,
            enableSorting: false,
            meta: dependencies ? { dependencies } : undefined,
            cell: ({ row }) => {
                const owner = getOwner ? getOwner(row.original) : row.original.owner;
                return owner ? <OwnerLabel owner={owner} globalLabel={globalLabel} /> : null;
            },
        };
        const facetedFilter = {
            title: t`Owner`,
            options: [
                { label: t`Global`, value: GLOBAL_OWNER_VALUE },
                { label: t`Any Seller`, value: SELLER_OWNER_VALUE },
                ...storeItems.map(store => ({
                    label: storeCodeLabel(store.code),
                    value: storeOwnerValue(store.id),
                })),
            ],
        };
        const ownerOff: ColumnDefWithMetaDependencies<any> = { meta: { disabled: true } };
        return {
            /** True if the Owner column and filter are shown. */
            isShown: isGlobal,
            /** For `customizeColumns`, when the list query has an `owner` field. */
            customizeColumns: { owner: getOwner || !isGlobal ? ownerOff : ownerColumn } as Record<
                string,
                ColumnDefWithMetaDependencies<any>
            >,
            /** For `additionalColumns`: the filter's hidden column, and the column of `getOwner`. */
            additionalColumns: (isGlobal
                ? { [OWNER_FILTER_ID]: hiddenColumn, ...(getOwner ? { owner: ownerColumn } : {}) }
                : {}) as Record<string, ColumnDefWithMetaDependencies<any>>,
            /** For `facetedFilters`. */
            facetedFilters: isGlobal ? { [OWNER_FILTER_ID]: facetedFilter } : {},
            /** For `defaultVisibility`, so the column is shown in a list with default visibility. */
            defaultVisibility: isGlobal ? { owner: true } : {},
            /** Turns the Owner filter into a filter on the owner fields, or strips it outside global scope. */
            transformVariables: isGlobal ? transformOwnerFilter : stripOwnerFilter,
        };
    }, [t, isGlobal, storeItems, getOwner, dependencies]);
}
