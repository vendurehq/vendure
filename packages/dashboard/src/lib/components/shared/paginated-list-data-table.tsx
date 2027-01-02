import { DataTable, FacetedFilter } from '@/vdb/components/data-table/data-table.js';
import type { LocalScopeRequest } from '@/vdb/components/shared/local-scope-provider.js';
import { Alert, AlertAction, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { getObjectPathToPaginatedList } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { useListQueryFields } from '@/vdb/framework/document-introspection/hooks.js';
import { includeOnlySelectedListFields } from '@/vdb/framework/document-introspection/include-only-selected-list-fields.js';
import { BulkActionsInput } from '@/vdb/framework/extension-api/types/index.js';
import { checkSession } from '@/vdb/framework/page/session-check.js';
import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useExtendedListQuery } from '@/vdb/hooks/use-extended-list-query.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useRestoreRowFocus } from '@/vdb/hooks/use-restore-row-focus.js';
import { useViewOptionDefaults } from '@/vdb/hooks/use-view-option-defaults.js';
import { getApiErrorCode } from '@/vdb/utils/api-error.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { Trans } from '@lingui/react/macro';
import { keepPreviousData, type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { ColumnFiltersState, ColumnSort, SortingState, Table } from '@tanstack/react-table';
import { ColumnDef, Row, TableOptions, VisibilityState } from '@tanstack/table-core';
import { useDebounce } from '@uidotdev/usehooks';
import type { DataTableColumnMeta } from '@vendure-io/ui/components/molecules/data-table/data-table';
import React from 'react';

import { CutCellTooltip } from '../data-table/cut-cell-tooltip.js';
import { getColumnVisibility, getStandardizedDefaultColumnOrder } from '../data-table/data-table-utils.js';
import { getFilterControls, withControlledFilters } from '../data-table/filter-controls.js';
import { listSkeletonCells, sizeListColumns } from '../data-table/list-column-sizing.js';
import { useGeneratedColumns } from '../data-table/use-generated-columns.js';

import { PaginatedListContext } from './paginated-list-context.js';

// Type that identifies a paginated list structure (has items array and totalItems)
type IsPaginatedList<T> = T extends { items: any[]; totalItems: number } ? true : false;

// Helper type to extract string keys from an object
type StringKeys<T> = T extends object ? Extract<keyof T, string> : never;

// Non-recursive approach to find paginated list paths with max 2 levels
// Level 0: Direct top-level check
type Level0PaginatedLists<T> = T extends object ? (IsPaginatedList<T> extends true ? '' : never) : never;

// Level 1: One level deep
type Level1PaginatedLists<T> = T extends object
    ? {
          [K in StringKeys<T>]: NonNullable<T[K]> extends object
              ? IsPaginatedList<NonNullable<T[K]>> extends true
                  ? K
                  : never
              : never;
      }[StringKeys<T>]
    : never;

// Level 2: Two levels deep
type Level2PaginatedLists<T> = T extends object
    ? {
          [K1 in StringKeys<T>]: NonNullable<T[K1]> extends object
              ? {
                    [K2 in StringKeys<NonNullable<T[K1]>>]: NonNullable<NonNullable<T[K1]>[K2]> extends object
                        ? IsPaginatedList<NonNullable<NonNullable<T[K1]>[K2]>> extends true
                            ? `${K1}.${K2}`
                            : never
                        : never;
                }[StringKeys<NonNullable<T[K1]>>]
              : never;
      }[StringKeys<T>]
    : never;

// Combine all levels
type FindPaginatedListPaths<T> = Level0PaginatedLists<T> | Level1PaginatedLists<T> | Level2PaginatedLists<T>;

// Extract all paths from a TypedDocumentNode
export type PaginatedListPaths<T extends TypedDocumentNode<any, any>> =
    FindPaginatedListPaths<ResultOf<T>> extends infer Paths ? (Paths extends '' ? never : Paths) : never;

export type PaginatedListItemFields<
    T extends TypedDocumentNode<any, any>,
    Path extends PaginatedListPaths<T> = PaginatedListPaths<T>,
> =
    // split the path by '.' if it exists
    Path extends `${infer First}.${infer Rest}`
        ? NonNullable<ResultOf<T>[First]>[Rest]['items'][number]
        : Path extends keyof ResultOf<T>
          ? ResultOf<T>[Path] extends { items: Array<infer Item> }
              ? ResultOf<T>[Path]['items'][number]
              : never
          : never;

export type PaginatedListKeys<
    T extends TypedDocumentNode<any, any>,
    Path extends PaginatedListPaths<T> = PaginatedListPaths<T>,
> = {
    [K in keyof PaginatedListItemFields<T, Path>]: K;
}[keyof PaginatedListItemFields<T, Path>];

// Utility types to include keys inside `customFields` object for typing purposes
export type CustomFieldKeysOfItem<Item> = Item extends { customFields?: infer CF }
    ? Extract<keyof CF, string>
    : never;

export type AllItemFieldKeys<T extends TypedDocumentNode<any, any>> =
    | keyof PaginatedListItemFields<T>
    | CustomFieldKeysOfItem<PaginatedListItemFields<T>>;

export type ColumnDefWithMetaDependencies<T extends TypedDocumentNode<any, any>> = Partial<
    ColumnDef<T, any>
> & {
    meta?: {
        /**
         * @description
         * If true, the column will not be displayed in the table.
         */
        disabled?: boolean;
        /**
         * @description
         * Columns that rely on _other_ columns in order to correctly render,
         * can declare those other columns as dependencies in order to ensure that
         * those columns are always fetched, even when those columns are not explicitly
         * included in the visible table columns.
         */
        dependencies?: Array<AllItemFieldKeys<T>>;
        /**
         * @description
         * Which side the column's header and cells align to. Use `'end'` for
         * amounts and counts, so their digits line up.
         *
         * @default 'start'
         */
        align?: DataTableColumnMeta['align'];
        /**
         * @description
         * The column's width: a number in px or a CSS length (`'8rem'`). The column
         * keeps it while the list loads, when it is empty and with rows, so the
         * headers do not move. Give one to each column whose content has a known
         * width, and leave the widest text column without, so it takes the rest
         * of the row.
         *
         * @since 4.0.0
         */
        width?: DataTableColumnMeta['width'];
        /**
         * @description
         * The narrowest the column gets, for the column without a `width`. It
         * holds in every state, like `width`.
         *
         * @since 4.0.0
         */
        minWidth?: DataTableColumnMeta['minWidth'];
        /**
         * @description
         * The inset of a column whose cells start with a badge, such as
         * `'status-badge'` for a `StatusBadge`. The header text then lines up
         * with the badge text while the list loads too, not only once the rows
         * arrive.
         *
         * @since 4.0.0
         */
        contentInset?: DataTableColumnMeta['contentInset'];
    };
};

export type CustomizeColumnConfig<T extends TypedDocumentNode<any, any>> = {
    [Key in AllItemFieldKeys<T>]?: ColumnDefWithMetaDependencies<PaginatedListItemFields<T>>;
};

export type FacetedFilterConfig<T extends TypedDocumentNode<any, any>> = {
    [Key in AllItemFieldKeys<T> | (string & {})]?: FacetedFilter;
};

export type ListQueryFields<T extends TypedDocumentNode<any, any>> = {
    [Key in keyof ResultOf<T>]: ResultOf<T>[Key] extends { items: infer U }
        ? U extends any[]
            ? U[number]
            : never
        : never;
}[keyof ResultOf<T>];

export type ListQueryShape =
    | {
          [key: string]: {
              items: any[];
              totalItems: number;
          };
      }
    | {
          [key: string]: {
              [key: string]: {
                  items: any[];
                  totalItems: number;
              };
          };
      };

export type ListQueryOptionsShape = {
    options?: {
        skip?: number;
        take?: number;
        sort?: {
            [key: string]: 'ASC' | 'DESC';
        };
        filter?: any;
    };
    [key: string]: any;
};

export type AdditionalColumns<T extends TypedDocumentNode<any, any>> = {
    [key: string]: ColumnDefWithMetaDependencies<PaginatedListItemFields<T>>;
};

export interface RowAction<T> {
    label: React.ReactNode;
    onClick?: (row: Row<T>) => void;
}

export type PaginatedListRefresherRegisterFn = (refreshFn: () => void) => void;

/**
 * What a list needs to focus the row that the user opened, when they come back to it.
 *
 * @internal
 */
export interface RowFocus {
    /** The row that this history entry of the list opened before: the path of its link, and its place. */
    openedRow: { path: string; index: number } | undefined;
    /** The element around the list. Links outside it, such as those of another table, are ignored. */
    container: React.RefObject<HTMLDivElement | null>;
}

/**
 * Shows the rows of a list in groups, each under a heading row, such as the Markets of all Stores
 * by Store. The list must sort its rows by `field` first. A group that goes on on the next page gets
 * its heading there again.
 *
 * @internal
 */
export interface ListRowGroups {
    /** The field of a row which holds the id of its group, such as `storeId`. The list always loads it. */
    field: string;
    /**
     * Loads the number of rows of the given groups on all pages, by the id of the group. `filter` is
     * the filter of the list. It is not called when one page shows all rows.
     */
    loadTotals: (groupIds: string[], filter: any) => Promise<Record<string, number>>;
    renderHeading: (heading: ListRowGroupHeading) => React.ReactNode;
}

/** @internal */
export interface ListRowGroupHeading {
    groupId: string;
    /** The groups of all rows on the page, to look up their names in one request. */
    groupIds: string[];
    /** The number of rows of the group on all pages, or undefined when it could not be loaded. */
    total: number | undefined;
}

/**
 * @description
 * Props to configure the {@link PaginatedListDataTable} component.
 *
 * @docsCategory list-views
 * @docsPage PaginatedListDataTable
 * @since 3.4.0
 */
export interface PaginatedListDataTableProps<
    T extends TypedDocumentNode<U, V>,
    U extends ListQueryShape,
    V extends ListQueryOptionsShape,
    AC extends AdditionalColumns<T>,
> {
    listQuery: T;
    deleteMutation?: TypedDocumentNode<any, any>;
    transformQueryKey?: (queryKey: any[]) => any[];
    transformVariables?: (variables: V) => V;
    customizeColumns?: CustomizeColumnConfig<T>;
    additionalColumns?: AC;
    defaultColumnOrder?: (keyof ListQueryFields<T> | keyof AC | CustomFieldKeysOfItem<ListQueryFields<T>>)[];
    defaultVisibility?: Partial<Record<AllItemFieldKeys<T> | keyof AC, boolean>>;
    /**
     * @description
     * Called whenever the debounced search term changes (including when it
     * becomes empty). Return a partial filter to merge with the column /
     * faceted filters. The returned filter is only applied when the term is
     * non-empty — when the term is `''`, the returned value is discarded so
     * that callers can write `{ field: { contains: searchTerm } }` without
     * producing tautological `contains: ''` clauses. The callback itself is
     * still invoked on every change so pages can use it as a state-sync hook.
     */
    onSearchTermChange?: (searchTerm: string) => NonNullable<V['options']>['filter'];
    /**
     * @description
     * Placeholder text for the search input. Should say what the search targets,
     * e.g. "Search products...". Defaults to a generic "Search...".
     *
     * @since 3.8.0
     */
    searchPlaceholder?: string;
    page: number;
    itemsPerPage: number;
    sorting: SortingState;
    columnFilters?: ColumnFiltersState;
    /**
     * Use columnFilters as the current filters. Handle edits and any pagination
     * reset in onFilterChange.
     */
    controlledColumnFilters?: boolean;
    onPageChange: (table: Table<any>, page: number, perPage: number) => void;
    onSortChange: (table: Table<any>, sorting: SortingState) => void;
    /**
     * @description
     * Called when the user changes the column filters. When omitted, the table is
     * treated as read-only with respect to filtering: the saved-views tabs and the
     * "Add filter" menu are not rendered. Useful for embedded tables (e.g. dashboard
     * widgets) that apply preset filters via `transformVariables`.
     */
    onFilterChange?: (table: Table<any>, filters: ColumnFiltersState) => void;
    onColumnVisibilityChange?: (table: Table<any>, columnVisibility: VisibilityState) => void;
    facetedFilters?: FacetedFilterConfig<T>;
    rowActions?: RowAction<PaginatedListItemFields<T>>[];
    /**
     * Bulk actions to render for selected rows. Set to `false` to suppress the
     * bulk-action toolbar while retaining row selection.
     */
    bulkActions?: BulkActionsInput | false;
    /**
     * The selected items, used to synchronize table selection with an owning component.
     */
    selectedItems?: PaginatedListItemFields<T>[];
    /**
     * Called when row selection changes, including selections retained across pages.
     */
    onSelectionChange?: (selection: PaginatedListItemFields<T>[]) => void;
    /**
     * @description
     * Keeps the row selection in session storage under this key. See the
     * `selectionStorageKey` prop of {@link DataTable}.
     *
     * @since 4.0.0
     */
    selectionStorageKey?: string;
    /**
     * @description
     * Remembers the list's total item count for the next first load, so it draws as
     * many skeleton rows as the page will have. Filtered and searched loads do not
     * use it. See the `rowCountKey` prop of {@link DataTable}.
     *
     * @since 4.0.0
     */
    rowCountKey?: string;
    /**
     * @description
     * Loading cells by column id, for cells taller than one text line. Columns of
     * images and dates have a loading cell of their height. A date column with a cell
     * of its own gets one text line, as any other column, so give it an entry when that
     * cell has two lines. See the `skeletonCells` prop of {@link DataTable}.
     *
     * @since 4.0.0
     */
    skeletonCells?: Record<string, React.ReactNode>;
    /**
     * @description
     * The rows open a detail page. See the `rowLinks` prop of {@link DataTable}.
     *
     * @default false
     * @since 4.0.0
     */
    rowLinks?: boolean;
    disableViewOptions?: boolean;
    /**
     * @description
     * Enables saved-view controls for this table. This should be used for tables
     * which represent a whole data set, such as top-level list pages. It should
     * not be enabled for embedded tables or tables whose query is already scoped
     * by a predefined filter.
     *
     * @default false
     * @since 3.8.0
     */
    enableViews?: boolean;
    transformData?: (data: PaginatedListItemFields<T>[]) => PaginatedListItemFields<T>[];
    setTableOptions?: (table: TableOptions<any>) => TableOptions<any>;
    /**
     * Register a function that allows you to assign a refresh function for
     * this list. The function can be assigned to a ref and then called when
     * the list needs to be refreshed.
     */
    registerRefresher?: PaginatedListRefresherRegisterFn;
    /**
     * @description
     * Callback when items are reordered via drag and drop.
     * When provided, enables drag-and-drop functionality.
     */
    onReorder?: (
        oldIndex: number,
        newIndex: number,
        item: PaginatedListItemFields<T>,
    ) => void | Promise<void>;
    /**
     * @description
     * When true, drag and drop will be disabled. This will only have an effect if the onReorder prop is also set
     */
    disableDragAndDrop?: boolean;
    /**
     * @description
     * When false, the row selection checkbox column will not be included.
     *
     * @default true
     */
    includeSelectionColumn?: boolean;
    /**
     * @description
     * An optional action rendered inside the first-run empty state (i.e. when the
     * list has no items and no active filters/search). Typically a "create your
     * first X" CTA. The page owns this because the table cannot know the create
     * route or the permissions that gate it.
     */
    emptyStateAction?: React.ReactNode;
    /**
     * @description
     * An optional illustration rendered in the first-run empty state (no data and no
     * active filters). Defaults to the generic empty-collection illustration. Pass a
     * scenario illustration such as `NoProductsIllustration` when one matches.
     */
    emptyStateIllustration?: React.ReactNode;
    /**
     * @description
     * Render prop invoked when the underlying list query fails. Receives the
     * error and a `retry` callback (re-runs the query) and should return the
     * content to display in place of the table — typically an `ErrorState`.
     * By default the table offers a retry in place of the empty state, or
     * above the last successful rows if a refresh failed.
     */
    errorState?: (params: { error: Error; retry: () => void }) => React.ReactNode;
    /**
     * @description
     * An optional title rendered in the table's header band. Intended for tables
     * embedded in detail pages (e.g. "Product variants").
     *
     * @since 3.8.0
     */
    title?: React.ReactNode;
    /**
     * @description
     * Optional action buttons (e.g. a "Manage variants" CTA) rendered in the
     * table's header band, next to the view-options and refresh controls.
     *
     * @since 3.8.0
     */
    actions?: React.ReactNode;
    /**
     * @description
     * When false, pauses execution of the list query (for example while a prerequisite filter
     * query is still loading or has errored).
     *
     * @default true
     * @since 4.0.0
     */
    queryEnabled?: boolean;
    /**
     * @description
     * Optional external loading flag merged into the table's loading indicator (for example
     * while a prerequisite filter query is in flight).
     *
     * @since 4.0.0
     */
    isLoading?: boolean;
    /**
     * @description
     * Optional externally debounced search term. When provided alongside `onSearchInputChange`,
     * overrides the table's internal debounced search term so callers can coordinate
     * prerequisite queries with the list query on the same render.
     *
     * @since 4.0.0
     */
    debouncedSearchTerm?: string;
    /**
     * @description
     * Optional callback invoked whenever the raw search input text changes.
     *
     * @since 4.0.0
     */
    onSearchInputChange?: (term: string) => void;
    /**
     * @description
     * Optional text of the search input. With `debouncedSearchTerm` and `onSearchInputChange`, the
     * caller owns the search, and resets the page when the term changes.
     *
     * @since 4.0.0
     */
    searchTerm?: string;
    /**
     * @description
     * The row to focus once the list shows it, from `useRowFocus()`. Used by `ListPage`.
     *
     * @internal
     */
    rowFocus?: RowFocus;
    /**
     * @description
     * Keeps the rows of each scope and content language apart. Used by `ListPage`.
     *
     * @internal
     */
    rowsScope?: LocalScopeRequest;
    /**
     * @description
     * Shows the rows in groups, each under a heading row.
     *
     * @internal
     */
    rowGroups?: ListRowGroups;
    /**
     * @description
     * Optional callback invoked whenever the table is refreshed via the Refresh button or
     * registered refresher.
     *
     * @since 4.0.0
     */
    onRefresh?: () => void;
    /**
     * @description
     * The table's frame. `'card'` (default) renders the table on its own card;
     * `'plain'` renders the same band structure without the card chrome, for a
     * table embedded in an existing card (e.g. a dashboard widget).
     *
     * @default 'card'
     * @since 3.8.0
     */
    frame?: 'card' | 'plain';
}

export const PaginatedListDataTableKey = 'PaginatedListDataTable';

/** The key of the group totals in the result of a list with `rowGroups`. */
const GROUP_TOTALS = '__groupTotals';

/** The paginated list in the result of a list query, such as `products`. */
function getListAtPath(result: unknown, path: string[]): any {
    return path.reduce((value: any, key) => value?.[key], result);
}

/** The number of rows of each group on the page. A failed request only leaves out the numbers. */
async function getGroupTotals(
    { field, loadTotals }: ListRowGroups,
    list: { items: any[]; totalItems: number } | undefined,
    filter: unknown,
): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const item of list?.items ?? []) {
        counts[item[field]] = (counts[item[field]] ?? 0) + 1;
    }
    if (!list?.items.length || list.items.length === list.totalItems) {
        return counts;
    }
    return loadTotals(Object.keys(counts), filter).catch(() => ({}));
}

/** Names the list and the scope of a query, whatever page, filters and columns it asks for. */
interface RowsMeta extends Record<string, unknown> {
    rowsScopeKey: string;
    /** The path of the list in the Admin API, such as `orders`. */
    listPath: string;
}

/**
 * Removes the cached rows of lists with a `rowsScope`, so that no page of these lists shows them again.
 * With `refused`, only those of that list in that scope go, for each filter and column selection. A late
 * answer to a query that is removed here changes nothing.
 */
function forgetRows(queryClient: QueryClient, refused?: RowsMeta) {
    const queryCache = queryClient.getQueryCache();
    for (const query of queryCache.findAll({ queryKey: [PaginatedListDataTableKey] })) {
        const meta = query.meta as RowsMeta | undefined;
        if (!meta?.rowsScopeKey) {
            continue;
        }
        if (refused && (meta.rowsScopeKey !== refused.rowsScopeKey || meta.listPath !== refused.listPath)) {
            continue;
        }
        // Also a paused query, which is not active: its table would keep the rows as placeholder data
        if (query.getObserversCount() > 0) {
            query.setState({ data: undefined });
        } else {
            queryCache.remove(query);
        }
    }
}

/**
 * FORBIDDEN is about one list, unless the session has expired: the server gives the same code then, so
 * the session is checked. UNAUTHORIZED means that there is no session.
 */
function handleRefusal(queryClient: QueryClient, error: unknown, refused: RowsMeta) {
    forgetRows(queryClient, getApiErrorCode(error) === 'UNAUTHORIZED' ? undefined : refused);
    checkSession(queryClient, () => forgetRows(queryClient));
}

/**
 * @description
 * A wrapper around the {@link DataTable} component, which automatically configures functionality common to
 * list queries that implement the `PaginatedList` interface, which is the common way of representing lists
 * of data in Vendure.
 *
 * Given a GraphQL query document node, the component will automatically configure the required columns
 * with sorting & filtering functionality.
 *
 * The automatic features can be further customized and enhanced using the many options available in the props.
 *
 * @example
 * ```tsx
 * import { Badge, Button, Money, PaginatedListDataTable } from '\@vendure/dashboard';
 * import { Link } from '\@tanstack/react-router';
 * import { ColumnFiltersState, SortingState } from '\@tanstack/react-table';
 * import { useState } from 'react';
 * import { customerOrderListDocument } from '../customers.graphql.js';
 *
 * interface CustomerOrderTableProps {
 *     customerId: string;
 * }
 *
 * export function CustomerOrderTable({ customerId }: Readonly<CustomerOrderTableProps>) {
 *     const [page, setPage] = useState(1);
 *     const [pageSize, setPageSize] = useState(10);
 *     const [sorting, setSorting] = useState<SortingState>([{ id: 'orderPlacedAt', desc: true }]);
 *     const [filters, setFilters] = useState<ColumnFiltersState>([]);
 *
 *     return (
 *         <PaginatedListDataTable
 *             listQuery={customerOrderListDocument}
 *             transformVariables={variables => {
 *                 return {
 *                     ...variables,
 *                     customerId,
 *                 };
 *             }}
 *             defaultVisibility={{
 *                 id: false,
 *                 createdAt: false,
 *                 updatedAt: false,
 *                 type: false,
 *                 currencyCode: false,
 *                 total: false,
 *             }}
 *             customizeColumns={{
 *                 total: {
 *                     header: 'Total',
 *                     cell: ({ cell, row }) => {
 *                         const value = cell.getValue();
 *                         const currencyCode = row.original.currencyCode;
 *                         return <Money value={value} currency={currencyCode} />;
 *                     },
 *                 },
 *                 totalWithTax: {
 *                     header: 'Total with Tax',
 *                     cell: ({ cell, row }) => {
 *                         const value = cell.getValue();
 *                         const currencyCode = row.original.currencyCode;
 *                         return <Money value={value} currency={currencyCode} />;
 *                     },
 *                 },
 *                 state: {
 *                     header: 'State',
 *                     cell: ({ cell }) => {
 *                         const value = cell.getValue() as string;
 *                         return <Badge variant="outline">{value}</Badge>;
 *                     },
 *                 },
 *                 code: {
 *                     header: 'Code',
 *                     cell: ({ cell, row }) => {
 *                         const value = cell.getValue() as string;
 *                         const id = row.original.id;
 *                         return (
 *                             <Button variant="ghost" render={<Link to={`/orders/${id}`} />}>
 *                                 {value}
 *                             </Button>
 *                         );
 *                     },
 *                 },
 *             }}
 *             page={page}
 *             itemsPerPage={pageSize}
 *             sorting={sorting}
 *             columnFilters={filters}
 *             onPageChange={(_, page, perPage) => {
 *                 setPage(page);
 *                 setPageSize(perPage);
 *             }}
 *             onSortChange={(_, sorting) => {
 *                 setSorting(sorting);
 *             }}
 *             onFilterChange={(_, filters) => {
 *                 setFilters(filters);
 *             }}
 *         />
 *     );
 * }
 * ```
 *
 * @docsCategory list-views
 * @docsPage PaginatedListDataTable
 * @since 3.4.0
 * @docsWeight 0
 */
export function PaginatedListDataTable<
    T extends TypedDocumentNode<U, V>,
    U extends Record<string, any> = any,
    V extends ListQueryOptionsShape = any,
    AC extends AdditionalColumns<T> = AdditionalColumns<T>,
>({
    listQuery,
    deleteMutation,
    transformQueryKey,
    transformVariables,
    customizeColumns,
    additionalColumns,
    defaultVisibility: _defaultVisibility,
    defaultColumnOrder: _defaultColumnOrder,
    onSearchTermChange,
    searchPlaceholder,
    page,
    itemsPerPage,
    sorting,
    columnFilters,
    controlledColumnFilters,
    onPageChange,
    onSortChange,
    onFilterChange,
    onColumnVisibilityChange,
    facetedFilters,
    rowActions,
    bulkActions,
    selectedItems,
    onSelectionChange,
    selectionStorageKey,
    rowCountKey,
    skeletonCells,
    rowLinks,
    disableViewOptions,
    enableViews,
    setTableOptions,
    transformData,
    registerRefresher,
    onReorder,
    disableDragAndDrop = false,
    includeSelectionColumn,
    emptyStateAction,
    emptyStateIllustration,
    errorState,
    title,
    actions,
    frame,
    queryEnabled = true,
    isLoading: externalIsLoading,
    debouncedSearchTerm: controlledDebouncedSearchTerm,
    onSearchInputChange,
    searchTerm: controlledSearchTerm,
    rowFocus,
    rowsScope,
    rowGroups,
    onRefresh,
}: Readonly<PaginatedListDataTableProps<T, U, V, AC>>) {
    const [searchTerm, setSearchTerm] = React.useState<string>('');
    const internalDebouncedSearchTerm = useDebounce(searchTerm, 500);
    const debouncedSearchTerm = controlledDebouncedSearchTerm ?? internalDebouncedSearchTerm;
    const queryClient = useQueryClient();
    const extendedListQuery = useExtendedListQuery(addCustomFields(listQuery));

    const sort = sorting?.reduce((acc: any, sort: ColumnSort) => {
        const direction = sort.desc ? 'DESC' : 'ASC';
        const field = sort.id;

        if (!field || !direction) {
            return acc;
        }
        return { ...acc, [field]: direction };
    }, {});

    function refetchPaginatedList() {
        onRefresh?.();
        queryClient.invalidateQueries({ queryKey });
    }

    registerRefresher?.(refetchPaginatedList);

    // First we get info on _all_ the fields, including all custom fields, for the
    // purpose of configuring the table columns.
    const fields = useListQueryFields(extendedListQuery);
    const paginatedListObjectPath = getObjectPathToPaginatedList(extendedListQuery);

    // Merge code-defined default view options with any view options configured via the Plugin Extension API
    const { defaultColumnVisibility, savedColumnVisibility, defaultColumnOrder } = useViewOptionDefaults(
        _defaultVisibility,
        _defaultColumnOrder,
    );

    const { columns: generatedColumns, customFieldColumnNames } = useGeneratedColumns({
        fields,
        customizeColumns,
        rowActions,
        bulkActions: bulkActions === false ? undefined : bulkActions,
        deleteMutation,
        additionalColumns,
        defaultColumnOrder: getStandardizedDefaultColumnOrder(defaultColumnOrder),
        includeSelectionColumn,
    });
    const columnVisibility = getColumnVisibility(
        generatedColumns,
        defaultColumnVisibility,
        customFieldColumnNames,
        savedColumnVisibility,
    );
    // DataTable owns column visibility and reports it via onColumnVisibilityChange. Mirror it
    // here so the list query selects every visible column, including when the caller does
    // not persist visibility.
    const [liveColumnVisibility, setLiveColumnVisibility] = React.useState<VisibilityState>();
    const handleColumnVisibilityChange = (table: Table<any>, visibility: VisibilityState) => {
        setLiveColumnVisibility(visibility);
        onColumnVisibilityChange?.(table, visibility);
    };
    const effectiveColumnVisibility = { ...columnVisibility, ...liveColumnVisibility };
    // Column widths come from the column definitions, not from the rows, so the columns
    // keep their place when the rows replace the skeleton and on every page.
    // By value: the visibility object is new on every render.
    const visibilityKey = JSON.stringify(effectiveColumnVisibility);
    const columns = React.useMemo(
        () => sizeListColumns(generatedColumns, JSON.parse(visibilityKey) as VisibilityState),
        [generatedColumns, visibilityKey],
    );
    const listSkeletons = React.useMemo(
        () => ({ ...listSkeletonCells(generatedColumns), ...skeletonCells }),
        [generatedColumns, skeletonCells],
    );
    // Get the actual visible columns and only fetch those
    const visibleColumns = columns
        // Filter out invisible columns, but _always_ select "id"
        // because it is usually needed.
        .filter(c => effectiveColumnVisibility[c.id as string] !== false || c.id === 'id')
        .map(c => ({
            name: c.id as string,
            isCustomField: (c.meta as any)?.isCustomField ?? false,
            dependencies: (c.meta as any)?.dependencies ?? [],
        }));
    if (rowGroups) {
        visibleColumns.push({ name: rowGroups.field, isCustomField: false, dependencies: [] });
    }
    const minimalListQuery = includeOnlySelectedListFields(extendedListQuery, visibleColumns);

    const filter = columnFilters?.length
        ? {
              _and: columnFilters.map(f => {
                  if (Array.isArray(f.value)) {
                      return { [f.id]: { in: f.value } };
                  }
                  return { [f.id]: f.value };
              }),
          }
        : undefined;

    // Inside a LocalScopeProvider the list is read in the page's scope, which has its own cache entry
    const localScope = useLocalScope();
    const rowsRequest = rowsScope ?? localScope;
    const localScopeKey = rowsRequest?.queryKey;
    const defaultQueryKey = [
        PaginatedListDataTableKey,
        minimalListQuery,
        visibleColumns,
        page,
        itemsPerPage,
        sorting,
        filter,
        debouncedSearchTerm,
        ...(localScopeKey ? [localScopeKey] : []),
        ...(rowGroups ? [{ rowGroups: rowGroups.field }] : []),
    ];
    const queryKey = transformQueryKey ? transformQueryKey(defaultQueryKey) : defaultQueryKey;
    // While a query loads, the table keeps the rows it shows, but never those of another page
    // scope, such as the Store picked before: their prices and stock are that scope's
    const rowsScopeKey = React.useRef(localScopeKey);
    const keepsRows = rowsScopeKey.current === localScopeKey;
    const rowsMeta: RowsMeta | undefined = rowsScope && {
        rowsScopeKey: rowsScope.queryKey,
        listPath: paginatedListObjectPath.join('.'),
    };

    const { data, isFetching, isPlaceholderData, isError, error, refetch } = useQuery({
        queryFn: async () => {
            // Always invoke onSearchTermChange so callers can use it as a
            // state-sync hook (e.g. collections.tsx gates drag-and-drop on the
            // current search term). Discard its filter contribution when the
            // term is empty — otherwise pages built around
            // `contains: searchTerm` produce `contains: ''` clauses that match
            // everything, and combined with `filterOperator: 'OR'` they
            // silently disable all column filters.
            const rawSearchFilter = onSearchTermChange ? onSearchTermChange(debouncedSearchTerm) : {};
            const searchFilter = debouncedSearchTerm ? rawSearchFilter : {};
            const mergedFilter = { ...filter, ...searchFilter };
            const variables = {
                options: {
                    take: Math.min(itemsPerPage, 100),
                    skip: (page - 1) * itemsPerPage,
                    sort,
                    filter: mergedFilter,
                },
            } as V;

            const transformedVariables = transformVariables ? transformVariables(variables) : variables;
            const result = await api
                .query(minimalListQuery, transformedVariables, rowsRequest?.requestHeaders)
                .catch(queryError => {
                    if (rowsMeta && isForbiddenError(queryError)) {
                        handleRefusal(queryClient, queryError, rowsMeta);
                    }
                    throw queryError;
                });
            if (!rowGroups) {
                return result;
            }
            // Loaded with the rows, so that a heading never shows the number of another filter
            const list = getListAtPath(result, paginatedListObjectPath);
            const totals = await getGroupTotals(rowGroups, list, transformedVariables.options?.filter);
            return { ...(result as object), [GROUP_TOTALS]: totals };
        },
        queryKey,
        meta: rowsMeta,
        enabled: queryEnabled,
        placeholderData: queryEnabled && keepsRows ? keepPreviousData : undefined,
    });
    // The next query must not show the rows from before the refusal as its placeholder
    const isDenied = !!rowsScope && isForbiddenError(error);
    React.useEffect(() => {
        if (isDenied) {
            rowsScopeKey.current = undefined;
        } else if (data !== undefined && !isPlaceholderData) {
            rowsScopeKey.current = localScopeKey;
        }
    }, [data, isDenied, isPlaceholderData, localScopeKey]);
    const listData = getListAtPath(data, paginatedListObjectPath);
    const groupTotals: Record<string, number> = (data as any)?.[GROUP_TOTALS] ?? {};

    // Undefined rows draw the skeleton. An error needs the table body so that the
    // search and filters stay editable, but must not record a zero total.
    // A paused query (queryEnabled false) shows the skeleton while the caller's
    // prerequisite loads, and an empty list after that.
    const showBody = queryEnabled ? listData != null || isError : !externalIsLoading;
    useRestoreRowFocus(rowFocus, isFetching || !showBody);
    const totalItems = queryEnabled ? (listData?.totalItems ?? 0) : 0;
    const items = queryEnabled ? (listData?.items ?? []) : [];
    const transformedData = typeof transformData === 'function' ? transformData(items) : items;
    const failed = queryEnabled && isError;
    const hasRows = transformedData.length > 0;
    const retry = () => refetch();
    // The remembered total is the unfiltered list's: a filtered or searched load
    // neither reads nor overwrites it.
    const filtered =
        Boolean(debouncedSearchTerm) ||
        withControlledFilters(columnFilters ?? [], getFilterControls(facetedFilters)).length > 0;
    const loadError =
        failed && !hasRows ? (
            <ErrorState
                // Keep Retry in view when the columns extend beyond the table's scroll area.
                className="sticky start-(--card-ps) max-w-[calc(100cqi-var(--card-ps)-var(--card-px))] whitespace-normal"
                title={
                    filtered ? (
                        <Trans>Could not load search results</Trans>
                    ) : (
                        <Trans>We couldn't load this list</Trans>
                    )
                }
                retryLabel={<Trans>Retry</Trans>}
                onRetry={retry}
            />
        ) : undefined;
    return (
        <PaginatedListContext.Provider value={{ refetchPaginatedList }}>
            {isError && errorState ? (
                errorState({ error, retry })
            ) : (
                <CutCellTooltip ref={rowFocus?.container}>
                    {failed && hasRows && (
                        <Alert tone="warning" className="mb-4">
                            <AlertTitle>
                                <Trans>We couldn't refresh this list. Showing the previous results.</Trans>
                            </AlertTitle>
                            <AlertAction>
                                <Button variant="outline" size="sm" onClick={retry} disabled={isFetching}>
                                    <Trans>Retry</Trans>
                                </Button>
                            </AlertAction>
                        </Alert>
                    )}
                    <DataTable
                        columns={columns}
                        data={showBody ? transformedData : undefined}
                        isLoading={isFetching || !!externalIsLoading}
                        page={page}
                        itemsPerPage={itemsPerPage}
                        sorting={sorting}
                        columnFilters={columnFilters}
                        controlledColumnFilters={controlledColumnFilters}
                        totalItems={showBody && !loadError ? totalItems : null}
                        onPageChange={onPageChange}
                        onSortChange={onSortChange}
                        onFilterChange={onFilterChange}
                        onColumnVisibilityChange={handleColumnVisibilityChange}
                        onSearchTermChange={
                            onSearchTermChange
                                ? term => {
                                      setSearchTerm(term);
                                      onSearchInputChange?.(term);
                                  }
                                : undefined
                        }
                        searchTerm={controlledSearchTerm}
                        searchPlaceholder={searchPlaceholder}
                        defaultColumnVisibility={columnVisibility}
                        facetedFilters={facetedFilters}
                        disableViewOptions={disableViewOptions}
                        enableViews={enableViews}
                        bulkActions={bulkActions}
                        selectedItems={selectedItems}
                        onSelectionChange={onSelectionChange}
                        selectionStorageKey={selectionStorageKey}
                        rowCountKey={filtered ? undefined : rowCountKey}
                        skeletonCells={listSkeletons}
                        rowLinks={rowLinks}
                        rowGroups={
                            rowGroups && {
                                getGroupId: row => String(row[rowGroups.field]),
                                renderHeading: heading =>
                                    rowGroups.renderHeading({
                                        ...heading,
                                        total: groupTotals[heading.groupId],
                                    }),
                            }
                        }
                        setTableOptions={setTableOptions}
                        onRefresh={refetchPaginatedList}
                        onReorder={onReorder}
                        disableDragAndDrop={disableDragAndDrop}
                        emptyStateAction={emptyStateAction}
                        emptyStateIllustration={emptyStateIllustration}
                        errorState={loadError}
                        title={title}
                        actions={actions}
                        frame={frame}
                    />
                </CutCellTooltip>
            )}
        </PaginatedListContext.Provider>
    );
}
