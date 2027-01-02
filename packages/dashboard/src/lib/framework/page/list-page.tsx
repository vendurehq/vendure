import {
    AdditionalColumns,
    CustomFieldKeysOfItem,
    CustomizeColumnConfig,
    FacetedFilterConfig,
    ListQueryFields,
    ListQueryOptionsShape,
    ListQueryShape,
    type ListRowGroups,
    PaginatedListDataTable,
    PaginatedListRefresherRegisterFn,
    RowAction,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { BulkActionsInput } from '@/vdb/framework/extension-api/types/index.js';
import { useRowFocus } from '@/vdb/hooks/use-restore-row-focus.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getScopeTargetKey } from '@/vdb/utils/scope.js';
import { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { AnyRoute, AnyRouter, useNavigate } from '@tanstack/react-router';
import { ColumnFiltersState, SortingState, Table } from '@tanstack/react-table';
import { TableOptions } from '@tanstack/table-core';
import { useEffect, useMemo } from 'react';

import {
    FullWidthPageBlock,
    InlineDropdownItem,
    Page,
    PageActionBar,
    PageLayout,
    PageTitle,
} from '../layout-engine/page-layout.js';

import { useSessionCheck } from './session-check.js';
import { useRememberedSearchTerm } from './use-remembered-search-term.js';
import { useRowsScope } from './use-rows-scope.js';
import { useUrlSearchTerm } from './use-url-search-term.js';

/**
 * @description
 * Props to configure the {@link ListPage} component.
 *
 * @docsCategory list-views
 * @docsPage ListPage
 * @since 3.3.0
 */
export interface ListPageProps<
    T extends TypedDocumentNode<U, V>,
    U extends ListQueryShape,
    V extends ListQueryOptionsShape,
    AC extends AdditionalColumns<T>,
> {
    /**
     * @description
     * A unique identifier for the list page. This is important to support
     * customization functionality that relies on page IDs and makes your
     * component extensible.
     */
    pageId?: string;
    /**
     @description
     * The TanStack Router `Route` object, which will be defined in the component file.
     */
    route: AnyRoute | (() => AnyRoute);
    /**
     @description
     * The page title. It is the page's `h1` for screen readers and is not
     * shown: the last breadcrumb names the page.
     */
    title: string | React.ReactElement;
    /**
     * @description
     * This DocumentNode of the list query, i.e. a query that fetches
     * PaginatedList data with "items" and "totalItems", such as:
     *
     * @example
     * ```tsx
     * export const collectionListDocument = graphql(`
     *   query CollectionList($options: CollectionListOptions) {
     *     collections(options: $options) {
     *       items {
     *         id
     *         createdAt
     *         updatedAt
     *         name
     *         slug
     *         breadcrumbs {
     *           id
     *           name
     *           slug
     *         }
     *         children {
     *           id
     *           name
     *         }
     *         # ... etc
     *       }
     *       totalItems
     *     }
     *   }
     * `);
     * // ...
     * <ListPage
     *   pageId="collection-list"
     *   listQuery={collectionListDocument}
     *   // ...
     * />
     * ```
     */
    listQuery: T;
    /**
     * @description
     * Providing the `deleteMutation` will automatically add a "delete" menu item to the
     * actions column dropdown. Note that if this table already has a "delete" bulk action,
     * you don't need to additionally provide a delete mutation, because the bulk action
     * will be added to the action column dropdown already.
     */
    deleteMutation?: TypedDocumentNode<any, { id: string }>;
    /**
     * @description
     * This prop can be used to intercept and transform the list query variables before they are
     * sent to the Admin API.
     *
     * This allows you to implement specific logic that differs from the standard filter/sort
     * handling.
     *
     * @example
     * ```tsx
     * <ListPage
     *   pageId="collection-list"
     *   title="Collections"
     *   listQuery={collectionListDocument}
     *   transformVariables={input => {
     *       const filterTerm = input.options?.filter?.name?.contains;
     *       // If there is a filter term set
     *       // we want to return all results. Else
     *       // we only want top-level Collections
     *       const isFiltering = !!filterTerm;
     *       return {
     *           options: {
     *               ...input.options,
     *               topLevelOnly: !isFiltering,
     *           },
     *       };
     *   }}
     * />
     * ```
     */
    transformVariables?: (variables: V) => V;
    /**
     * @description
     * Allows you to customize how the search term is used in the list query options.
     * For instance, when you want the term to filter on specific fields.
     *
     * The returned filter is merged with the column & faceted filters, so when the term should
     * match any of several fields, group those fields in an `_or` block. Setting a page-level
     * `filterOperator: 'OR'` would instead OR together _every_ top-level condition, including
     * the column filters.
     *
     * @example
     * ```tsx
     *  <ListPage
     *    pageId="administrator-list"
     *    title="Administrators"
     *    listQuery={administratorListDocument}
     *    onSearchTermChange={searchTerm => {
     *      return {
     *        _or: [
     *          { firstName: { contains: searchTerm } },
     *          { lastName: { contains: searchTerm } },
     *          { emailAddress: { contains: searchTerm } },
     *        ],
     *      };
     *    }}
     *  />
     * ```
     * @param searchTerm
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
    /**
     * @description
     * Allows you to customize the rendering and other aspects of individual columns.
     *
     * By default, an appropriate component will be chosen to render the column data
     * based on the data type of the field. However, in many cases you want to have
     * more control over how the column data is rendered.
     *
     * @example
     * ```tsx
     * <ListPage
     *   pageId="collection-list"
     *   listQuery={collectionListDocument}
     *   customizeColumns={{
     *     // The key "name" matches one of the top-level fields of the
     *     // list query type (Collection, in this example)
     *     name: {
     *       meta: {
     *           // The Dashboard optimizes the list query `collectionListDocument` to
     *           // only select field that are actually visible in the ListPage table.
     *           // However, sometimes you want to render data from other fields, i.e.
     *           // this column has a data dependency on the "children" and "breadcrumbs"
     *           // fields in order to correctly render the "name" field.
     *           // In this case, we can declare those data dependencies which means whenever
     *           // the "name" column is visible, it will ensure the "children" and "breadcrumbs"
     *           // fields are also selected in the query.
     *           dependencies: ['children', 'breadcrumbs'],
     *       },
     *       header: 'Collection Name',
     *       cell: ({ row }) => {
     *         const isExpanded = row.getIsExpanded();
     *         const hasChildren = !!row.original.children?.length;
     *         return (
     *           <div
     *             style={{ marginLeft: (row.original.breadcrumbs?.length - 2) * 20 + 'px' }}
     *             className="flex gap-2 items-center"
     *           >
     *             <Button
     *               size="icon"
     *               variant="secondary"
     *               onClick={row.getToggleExpandedHandler()}
     *               disabled={!hasChildren}
     *               className={!hasChildren ? 'opacity-20' : ''}
     *               aria-label={isExpanded ? 'Collapse' : 'Expand'}
     *             >
     *               {isExpanded ? <FolderOpen /> : <Folder />}
     *             </Button>
     *             <DetailPageButton id={row.original.id} label={row.original.name} />
     *           </div>
     *           );
     *       },
     *     },
     *     // Use `meta.disabled` to completely exclude a column from the table,
     *     // including the column visibility toggle. This is useful when you need
     *     // to fetch certain fields for use in custom cell renderers, but don't
     *     // want those fields to appear as their own columns.
     *     productVariantCount: {
     *       meta: { disabled: true },
     *     },
     * ```
     */
    customizeColumns?: CustomizeColumnConfig<T>;
    /**
     * @description
     * Allows you to define extra columns that are not related to actual fields returned in
     * the query result.
     *
     * For example, in the Administrator list, we define an additional "name" column composed
     * of the `firstName` and `lastName` fields.
     *
     * @example
     * ```tsx
     * <ListPage
     *   pageId="administrator-list"
     *   title="Administrators"
     *   listQuery={administratorListDocument}
     *   additionalColumns={{
     *     name: {
     *         header: 'Name',
     *         cell: ({ row }) => (
     *             <DetailPageButton
     *                 id={row.original.id}
     *                 label={`${row.original.firstName} ${row.original.lastName}`}
     *             />
     *         ),
     *   },
     * />
     * ```
     */
    additionalColumns?: AC;
    /**
     * @description
     * Allows you to specify the default order of columns in the table. When not defined, the
     * order of fields in the list query document will be used.
     */
    defaultColumnOrder?: (keyof ListQueryFields<T> | keyof AC | CustomFieldKeysOfItem<ListQueryFields<T>>)[];
    /**
     * @description
     * Allows you to specify the default sorting applied to the table.
     *
     * @example
     * ```tsx
     * defaultSort={[{ id: 'updatedAt', desc: true }]}
     * ```
     */
    defaultSort?: SortingState;
    /**
     * @description
     * Allows you to specify the default columns that are visible in the table.
     * If you set them to `true`, then only those will show by default. If you set them to `false`,
     * then _all other_ columns will be visible by default.
     *
     * @example
     * ```tsx
     *  <ListPage
     *    pageId="country-list"
     *    listQuery={countriesListQuery}
     *    title="Countries"
     *    defaultVisibility={{
     *        name: true,
     *        code: true,
     *        enabled: true,
     *    }}
     *  />
     *  ```
     */
    defaultVisibility?: Partial<
        Record<keyof ListQueryFields<T> | keyof AC | CustomFieldKeysOfItem<ListQueryFields<T>>, boolean>
    >;
    children?: React.ReactNode;
    /**
     * @description
     * Optional dropdown menu items to display in the action bar's overflow (⋮) menu.
     * These are forwarded to the {@link PageActionBar}.
     */
    dropdownMenuItems?: InlineDropdownItem[];
    /**
     * @description
     * Allows you to define pre-set filters based on an array of possible selections
     *
     * @example
     * ```tsx
     * <ListPage
     *   pageId="payment-method-list"
     *   listQuery={paymentMethodListQuery}
     *   title="Payment Methods"
     *   facetedFilters={{
     *       enabled: {
     *           title: 'Enabled',
     *           options: [
     *               { label: 'Enabled', value: true },
     *               { label: 'Disabled', value: false },
     *           ],
     *       },
     *   }}
     * />
     * ```
     */
    facetedFilters?: FacetedFilterConfig<T>;
    /**
     * @description
     * Allows you to specify additional "actions" that will be made available in the "actions" column.
     * By default, the actions column includes all bulk actions defined in the `bulkActions` prop.
     */
    rowActions?: RowAction<ListQueryFields<T>>[];
    /**
     * @description
     * Allows the returned list query data to be transformed in some way. This is an advanced feature
     * that is not often required.
     */
    transformData?: (data: any[]) => any[];
    /**
     * @description
     * Allows the react-query cache key to be transformed. Use this together with the
     * `transformVariables` prop when a page injects extra state into the query
     * (e.g. a language selector or a status filter): the default key only reflects page, sorting,
     * column filters and the search term, so without transforming the key too, changing the injected
     * state serves a stale cached result instead of refetching.
     */
    transformQueryKey?: (queryKey: any[]) => any[];
    /**
     * @description
     * When true, disables the view options (column visibility) control in the table toolbar.
     */
    disableViewOptions?: boolean;
    /**
     * @description
     * When false, the row selection checkbox column will not be included.
     *
     * @default true
     */
    includeSelectionColumn?: boolean;
    /**
     * @description
     * Allows you to directly manipulate the TanStack Table `TableOptions` object before the
     * table is created. And advanced option that is not often required.
     */
    setTableOptions?: (table: TableOptions<any>) => TableOptions<any>;
    /**
     * @description
     * Bulk actions are actions that can be applied to one or more table rows, and include things like
     *
     * - Deleting the rows
     * - Listing the rows in another Store
     * - Bulk editing some aspect of the rows
     *
     * See the {@link BulkAction} docs for an example of how to build the component. The rows can
     * come from another Store than the Dashboard's, such as the Store in the list's Store filter,
     * so a bulk action sends its requests with `useScopedApi()`.
     *
     * @example
     * ```tsx
     * <ListPage
     *   pageId="product-list"
     *   listQuery={productListDocument}
     *   title="Products"
     *   bulkActions={[
     *     {
     *       component: ListProductsInStoreBulkAction,
     *       order: 100,
     *     },
     *     {
     *       component: UnlistProductsFromStoreBulkAction,
     *       order: 200,
     *     },
     *     {
     *       component: DeleteProductsBulkAction,
     *       order: 300,
     *     },
     *   ]}
     * />
     * ```
     */
    bulkActions?: BulkActionsInput;
    /**
     * @description
     * Register a function that allows you to assign a refresh function for
     * this list. The function can be assigned to a ref and then called when
     * the list needs to be refreshed.
     */
    registerRefresher?: PaginatedListRefresherRegisterFn;
    /**
     * @description
     * Callback when items are reordered via drag and drop.
     * Only applies to top-level items. When provided, enables drag-and-drop functionality.
     *
     * @param oldIndex - The original index of the dragged item
     * @param newIndex - The new index where the item was dropped
     * @param item - The data of the item that was moved
     */
    onReorder?: (oldIndex: number, newIndex: number, item: any) => void | Promise<void>;
    /**
     * @description
     * When true, drag and drop will be disabled. This will only have an effect if the onReorder prop is also set Useful when filtering or searching.
     * Defaults to false. Only relevant when `onReorder` is provided.
     */
    disableDragAndDrop?: boolean;
    /**
     * @description
     * An optional action rendered inside the first-run empty state (when the list
     * has no items and no active filters), typically a "create your first X" CTA.
     * Gate it with a {@link PermissionGuard} to mirror the create button's permissions.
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
     * Loading cells by column id, for columns whose cells are taller than one
     * text line (a thumbnail, a two-line cell). The loading rows then have the
     * height of the loaded rows, and the list does not move when they arrive.
     *
     * @since 4.0.0
     */
    skeletonCells?: Record<string, React.ReactNode>;
    /**
     * @description
     * Whether the rows open a detail page through a `DetailPageButton`. The
     * table keeps the row link's slot after the last column while it loads, so
     * the columns do not move sideways when the rows arrive. Set `false` for a
     * list whose rows open nothing.
     *
     * @default true
     * @since 4.0.0
     */
    rowLinks?: boolean;
    /**
     * @description
     * When false, pauses execution of the list query until prerequisite filter data is ready.
     *
     * @default true
     * @since 4.0.0
     */
    queryEnabled?: boolean;
    /**
     * @description
     * Optional external loading flag merged into the list table's loading indicator.
     *
     * @since 4.0.0
     */
    isLoading?: boolean;
    /**
     * @description
     * Optional externally debounced search term coordinated with `onSearchInputChange`.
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
     * Optional callback invoked whenever the list is refreshed.
     *
     * @since 4.0.0
     */
    onRefresh?: () => void;
    /**
     * @description
     * Optional banner rendered directly above the list table (e.g. filter error or truncation notice).
     *
     * @since 4.0.0
     */
    banner?: React.ReactNode;
    /**
     * @description
     * When true, Back from a page that a row opened shows the list as the user left it: the search
     * term, which the URL then keeps in its `search` param, and the focus on the row. The rows of
     * another Store, Seller, Market, content language or administrator are never shown from the cache.
     *
     * With `{ searchInUrl: false }`, the search term is kept in memory instead of the URL, until the
     * page is reloaded. Use it for a list whose users search for personal data, such as an email
     * address. The list then ignores a `search` param.
     *
     * It replaces `debouncedSearchTerm` and `onSearchInputChange`: the list does not use these props.
     * A route with `validateSearch` must keep the `search` param, unless `searchInUrl` is false.
     *
     * @default false
     * @since 4.0.0
     */
    restoreOnBack?: boolean | { searchInUrl: boolean };
    /**
     * @description
     * Shows the rows in groups, each under a heading row.
     *
     * @internal
     */
    rowGroups?: ListRowGroups;
}

/**
 * @description
 * Auto-generates a list page with columns generated based on the provided query document fields.
 *
 * @example
 * ```tsx
 * import {
 *     Button,
 *     DashboardRouteDefinition,
 *     ListPage,
 *     DetailPageButton,
 * } from '@vendure/dashboard';
 * import { Link } from '@tanstack/react-router';
 * import { PlusIcon } from 'lucide-react';
 *
 * // This function is generated for you by the `vendureDashboardPlugin` in your Vite config.
 * // It uses gql-tada to generate TypeScript types which give you type safety as you write
 * // your queries and mutations.
 * import { graphql } from '@/gql';
 *
 * // The fields you select here will be automatically used to generate the appropriate columns in the
 * // data table below.
 * const getArticleList = graphql(`
 *     query GetArticles($options: ArticleListOptions) {
 *         articles(options: $options) {
 *             items {
 *                 id
 *                 createdAt
 *                 updatedAt
 *                 isPublished
 *                 title
 *                 slug
 *                 body
 *                 customFields
 *             }
 *             totalItems
 *         }
 *     }
 * `);
 *
 * const deleteArticleDocument = graphql(`
 *     mutation DeleteArticle($id: ID!) {
 *         deleteArticle(id: $id) {
 *             result
 *         }
 *     }
 * `);
 *
 * export const articleList: DashboardRouteDefinition = {
 *     navMenuItem: {
 *         sectionId: 'catalog',
 *         id: 'articles',
 *         url: '/articles',
 *         title: 'CMS Articles',
 *     },
 *     path: '/articles',
 *     loader: () => ({
 *         breadcrumb: 'Articles',
 *     }),
 *     component: route => (
 *         <ListPage
 *             pageId="article-list"
 *             title="Articles"
 *             listQuery={getArticleList}
 *             deleteMutation={deleteArticleDocument}
 *             route={route}
 *             customizeColumns={{
 *                 title: {
 *                     cell: ({ row }) => {
 *                         const post = row.original;
 *                         return <DetailPageButton id={post.id} label={post.title} />;
 *                     },
 *                 },
 *             }}
 *         >
 *             <Button render={<Link to="./new" />}>
 *                 <PlusIcon className="mr-2 h-4 w-4" />
 *                 New article
 *             </Button>
 *         </ListPage>
 *     ),
 * };
 * ```
 * @docsCategory list-views
 * @docsPage ListPage
 * @docsWeight 0
 * @since 3.3.0
 */
export function ListPage<
    T extends TypedDocumentNode<U, V>,
    U extends Record<string, any> = any,
    V extends ListQueryOptionsShape = ListQueryOptionsShape,
    AC extends AdditionalColumns<T> = AdditionalColumns<T>,
>({
    pageId,
    title,
    listQuery,
    deleteMutation,
    transformVariables,
    customizeColumns,
    additionalColumns,
    defaultColumnOrder,
    defaultSort,
    route: routeOrFn,
    defaultVisibility,
    onSearchTermChange,
    searchPlaceholder,
    facetedFilters,
    children,
    dropdownMenuItems,
    rowActions,
    transformData,
    transformQueryKey,
    disableViewOptions,
    includeSelectionColumn,
    setTableOptions,
    bulkActions,
    registerRefresher,
    onReorder,
    disableDragAndDrop = false,
    emptyStateAction,
    emptyStateIllustration,
    skeletonCells,
    rowLinks = true,
    queryEnabled,
    isLoading,
    debouncedSearchTerm,
    onSearchInputChange,
    onRefresh,
    banner,
    restoreOnBack = false,
    rowGroups,
}: Readonly<ListPageProps<T, U, V, AC>>) {
    const route = typeof routeOrFn === 'function' ? routeOrFn() : routeOrFn;
    const routeSearch = route.useSearch();
    const navigate = useNavigate<AnyRouter>({ from: route.fullPath });
    const { setTableSettings, settings, settingsReady } = useUserSettings();
    const tableSettings = pageId ? settings.tableSettings?.[pageId] : undefined;
    const { scope } = useScope();
    // The selection belongs to this list in this Store or Seller scope: another list or
    // scope starts with its own.
    const selectionStorageKey = scope ? `${route.id}:${getScopeTargetKey(scope)}` : undefined;

    const restores = restoreOnBack !== false;
    const searchInUrl = restoreOnBack === true || (restores && restoreOnBack.searchInUrl);
    const urlSearch = useUrlSearchTerm(route, searchInUrl);
    const sessionCheck = useSessionCheck();
    const rememberedSearch = useRememberedSearchTerm(route, restores && !searchInUrl, sessionCheck);
    const rowFocus = useRowFocus(restores);
    const rowsScope = useRowsScope(restores);

    const pagination = {
        page: routeSearch.page ? Number.parseInt(routeSearch.page) : 1,
        itemsPerPage: routeSearch.perPage
            ? Number.parseInt(routeSearch.perPage)
            : (tableSettings?.pageSize ?? 10),
    };

    const searchFilters: unknown = routeSearch.filters;
    const urlFilters = useMemo(
        () =>
            Array.isArray(searchFilters)
                ? searchFilters.filter(
                      (filter): filter is ColumnFiltersState[number] =>
                          typeof filter?.id === 'string' && 'value' in filter,
                  )
                : undefined,
        [searchFilters],
    );
    const columnFilters = urlFilters ?? tableSettings?.columnFilters;

    const sorting: SortingState = (routeSearch.sort ?? '')
        .split(',')
        .filter((s: string) => s.length)
        .map((s: string) => {
            return {
                id: s.replace(/^-/, ''),
                desc: s.startsWith('-'),
            };
        });

    if (defaultSort && !sorting.length) {
        sorting.push(...defaultSort);
    }

    function sortToString(sortingStates: SortingState) {
        return sortingStates.map(s => `${s.desc ? '-' : ''}${s.id}`).join(',');
    }

    const sortToRecord = routeSearch.sort === undefined ? sortToString(sorting) : '';
    const recordFilterDefaults = Boolean(pageId && settingsReady && urlFilters === undefined);
    const pageSizeToRecord =
        pageId && settingsReady && routeSearch.perPage === undefined ? pagination.itemsPerPage : undefined;
    useEffect(() => {
        if (sortToRecord || recordFilterDefaults || pageSizeToRecord !== undefined) {
            // Record the defaults on this history entry so Back can restore them
            // after the user saves different filters or changes the page size.
            void navigate({
                replace: true,
                search: (prev: Record<string, unknown>) =>
                    ({
                        ...prev,
                        ...(sortToRecord && prev.sort === undefined && { sort: sortToRecord }),
                        ...(recordFilterDefaults &&
                            !Array.isArray(prev.filters) && { filters: columnFilters ?? [] }),
                        ...(pageSizeToRecord !== undefined &&
                            prev.perPage === undefined && { perPage: pageSizeToRecord }),
                    }) as never,
            });
        }
    }, [sortToRecord, recordFilterDefaults, columnFilters, pageSizeToRecord, navigate]);

    function persistListStateToUrl(listState: {
        page?: number;
        perPage?: number;
        sort?: string;
        filters?: ColumnFiltersState;
    }) {
        void navigate({
            search: (prev: Record<string, unknown>) => ({ ...prev, ...listState }) as never,
        });
    }

    const commonTableProps = {
        listQuery,
        deleteMutation,
        transformVariables,
        customizeColumns: customizeColumns as any,
        additionalColumns: additionalColumns as any,
        defaultColumnOrder: defaultColumnOrder as any,
        defaultVisibility: defaultVisibility as any,
        onSearchTermChange,
        searchPlaceholder,
        page: pagination.page,
        itemsPerPage: pagination.itemsPerPage,
        sorting,
        columnFilters,
        controlledColumnFilters: true,
        onPageChange: (_table: Table<any>, page: number, perPage: number) => {
            if (page === pagination.page && perPage === pagination.itemsPerPage) {
                return;
            }
            persistListStateToUrl({ page, perPage });
            if (pageId && perPage !== pagination.itemsPerPage) {
                setTableSettings(pageId, 'pageSize', perPage);
            }
        },
        onSortChange: (_table: Table<any>, newSorting: SortingState) => {
            const sort = sortToString(newSorting);
            if (sort !== sortToString(sorting)) {
                persistListStateToUrl({ sort });
            }
        },
        onFilterChange: (_table: Table<any>, filters: ColumnFiltersState) => {
            if (JSON.stringify(filters) === JSON.stringify(columnFilters ?? [])) {
                return;
            }
            persistListStateToUrl({ filters, page: 1 });
            if (pageId) {
                setTableSettings(pageId, 'columnFilters', filters);
            }
        },
        onColumnVisibilityChange: (table: Table<any>, columnVisibility: any) => {
            if (pageId) {
                setTableSettings(pageId, 'columnVisibility', columnVisibility);
            }
        },
        facetedFilters,
        rowActions,
        bulkActions,
        setTableOptions,
        transformData,
        transformQueryKey,
        disableViewOptions,
        includeSelectionColumn,
        registerRefresher,
        emptyStateAction,
        emptyStateIllustration,
        skeletonCells,
        rowLinks,
        rowGroups,
        queryEnabled,
        isLoading,
        debouncedSearchTerm,
        onSearchInputChange,
        onRefresh,
        ...(restores && { ...(searchInUrl ? urlSearch : rememberedSearch), rowFocus, rowsScope }),
        ...(restores && sessionCheck.isWaiting && { queryEnabled: false, isLoading: true }),
    };

    return (
        <Page pageId={pageId}>
            <PageTitle>{title}</PageTitle>
            <PageActionBar dropdownMenuItems={dropdownMenuItems}>{children}</PageActionBar>
            <PageLayout>
                <FullWidthPageBlock blockId="list-table">
                    {banner && <div className="mb-4">{banner}</div>}
                    <PaginatedListDataTable
                        {...commonTableProps}
                        enableViews
                        selectionStorageKey={selectionStorageKey}
                        // Not scoped by Store or Seller: the active scope loads after the list
                        // mounts, and the count is read once, before the first paint.
                        rowCountKey={route.id}
                        onReorder={onReorder}
                        disableDragAndDrop={disableDragAndDrop}
                    />
                </FullWidthPageBlock>
            </PageLayout>
        </Page>
    );
}
