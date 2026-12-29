import { getItemParentId, isCircularReference } from '@/vdb/components/data-table/data-table-utils.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { RichTextDescriptionCell } from '@/vdb/components/shared/table-cell/order-table-cell-components.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { api } from '@/vdb/graphql/api.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ExpandedState, getExpandedRowModel } from '@tanstack/react-table';
import { TableOptions } from '@tanstack/table-core';
import { ResultOf, VariablesOf } from 'gql.tada';
import { Folder, FolderOpen, PlusIcon } from 'lucide-react';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';

import { collectionListDocument, moveCollectionDocument } from './collections.graphql.js';
import {
    DeleteCollectionsBulkAction,
    DuplicateCollectionsBulkAction,
    HideCollectionsInStoreBulkAction,
    ListCollectionsInStoreBulkAction,
    MoveCollectionsBulkAction,
} from './components/collection-bulk-actions.js';
import { CollectionContentsSheet } from './components/collection-contents-sheet.js';
import {
    reloadMovedCollections,
    useCollectionRowsScope,
    usePaginatedChildCollections,
} from './hooks/use-paginated-child-collections.js';
import { getDropPosition, isLoadMoreRow, type LoadMoreRow, withParent } from './utils/collection-drop.js';
import { getServerIndex } from './utils/sibling-index.js';

function parseExpandedParam(expanded?: string): ExpandedState {
    if (!expanded) return {};
    const ids = expanded.split(',').filter(Boolean);
    return Object.fromEntries(ids.map(id => [id, true]));
}

function serializeExpandedState(expanded: ExpandedState): string | undefined {
    if (expanded === true) return undefined;
    const ids = Object.entries(expanded)
        .filter(([_, v]) => v)
        .map(([id]) => id);
    return ids.length > 0 ? ids.join(',') : undefined;
}

/** The text of a URL param. The router parses `5` to a number, and also accepts objects, which have no text. */
function toParamText(value: unknown): string | undefined {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : undefined;
}

export const Route = createFileRoute('/_authenticated/_collections/collections')({
    component: CollectionListPage,
    loader: () => ({ breadcrumb: () => <Trans>Collections</Trans> }),
    validateSearch: (search: Record<string, unknown>) => {
        return {
            ...search,
            // `ListPage` reads the term from here too, so the list and `canReorder` agree on it
            search: toParamText(search.search),
            expanded: toParamText(search.expanded),
        };
    },
});

type Collection = ResultOf<typeof collectionListDocument>['collections']['items'][number];

const PAGE_ID = 'collection-list';
const CHILDREN_PAGE_SIZE = 20;

type CollectionOrLoadMore = Collection | LoadMoreRow;

/** A drop which this page cannot turn into a move. */
class ReorderError extends Error {}

async function moveOnServer(
    input: VariablesOf<typeof moveCollectionDocument>['input'],
    reload: () => Promise<unknown>,
) {
    try {
        await api.mutate(moveCollectionDocument, { input });
    } catch (error) {
        // The server checks the permission before the move. After another error it may have moved
        // the collection, for example when only the answer was lost.
        if (!isForbiddenError(error)) {
            void reload();
        }
        throw error;
    }
}

function CollectionListPage() {
    const owner = useOwnerColumn();
    const { t } = useLingui();
    const { formatNumber } = useLocalFormat();
    const queryClient = useQueryClient();
    const { scope, store, isLoading: isScopeLoading } = useScope();
    const { hasGlobalPermissions } = usePermissions();
    const { requestHeaders } = useCollectionRowsScope();
    const routeSearch = Route.useSearch();
    const navigate = useNavigate({ from: Route.fullPath });
    const [expanded, setExpandedState] = useState<ExpandedState>(() =>
        parseExpandedParam(routeSearch.expanded),
    );
    const { search, page, perPage, sort, filters } = routeSearch as Record<string, unknown>;
    const tableSettings = useUserSettings().settings.tableSettings?.[PAGE_ID];
    // `restoreOnBack` keeps the term in the URL
    const searchTerm = toParamText(search) ?? '';
    // As `ListPage` reads them
    const pageNumber = page ? Number.parseInt(toParamText(page) ?? '') : 1;
    const pageSize = perPage ? Number.parseInt(toParamText(perPage) ?? '') : (tableSettings?.pageSize ?? 10);
    const topLevelOffset = (pageNumber - 1) * pageSize;
    // In another order, or without some of the siblings, the place of a drop has no index on the server
    const columnFilters = Array.isArray(filters) ? filters : (tableSettings?.columnFilters ?? []);
    const canReorder = !searchTerm && !sort && columnFilters.length === 0 && topLevelOffset >= 0;

    // Not when there is one Store: the server then lists only that Store's collections in All Stores
    const listsAllSiblings = scope?.kind === 'GLOBAL' && !isScopeLoading && !store;
    // A Seller may edit no collections, also with a global role
    const canEditInScope = scope?.kind === 'GLOBAL' || scope?.kind === 'STORE';
    const moveAccess = {
        storeId: canEditInScope ? (scope.storeId ?? store?.id) : undefined,
        editsAllStores: canEditInScope && hasGlobalPermissions(['UpdateCatalog', 'UpdateCollection']),
        readsAllStores: hasGlobalPermissions(['ReadCatalog', 'ReadCollection']),
    };

    const setExpanded = useCallback(
        (updater: ExpandedState | ((prev: ExpandedState) => ExpandedState)) => {
            setExpandedState(prev => {
                const next = typeof updater === 'function' ? updater(prev) : updater;
                navigate({
                    search: (old: Record<string, unknown>) => ({
                        ...old,
                        expanded: serializeExpandedState(next),
                    }),
                    replace: true,
                });
                return next;
            });
        },
        [navigate],
    );

    // Loads child collections for expanded nodes one page (CHILDREN_PAGE_SIZE) at a time.
    // Expanding a node with many children (common in deeply nested trees) would otherwise
    // fetch every descendant - and compute breadcrumbs for each - in a single unbounded
    // request.
    const { childrenByParentId, handleLoadMoreChildren, applyMove } =
        usePaginatedChildCollections<Collection>({
            expandedIds:
                expanded === true
                    ? []
                    : Object.entries(expanded)
                          .filter(([, isExpanded]) => isExpanded)
                          .map(([collectionId]) => collectionId),
            pageSize: CHILDREN_PAGE_SIZE,
            list: 'tree',
            fetchChildren: async (parentId, take, skip, requestHeaders) => {
                const result = await api.query(
                    collectionListDocument,
                    {
                        options: {
                            filter: {
                                parentId: { eq: parentId },
                            },
                            take,
                            skip,
                        },
                    },
                    requestHeaders,
                );
                return {
                    items: result.collections.items,
                    totalItems: result.collections.totalItems,
                };
            },
        });

    const addSubCollections = (data: Collection[]): CollectionOrLoadMore[] => {
        const allRows: CollectionOrLoadMore[] = [];
        const addSubRows = (row: Collection) => {
            const isExpanded = expanded === true || (typeof expanded === 'object' && expanded[row.id]);
            if (!isExpanded) {
                return;
            }
            const childData = childrenByParentId[row.id];
            if (childData?.items.length) {
                for (const subRow of childData.items) {
                    allRows.push(subRow);
                    addSubRows(subRow);
                }
                if (childData.totalItems > childData.items.length) {
                    allRows.push({
                        _isLoadMore: true,
                        _parentId: row.id,
                        _totalItems: childData.totalItems,
                        _loadedItems: childData.items.length,
                        id: `load-more-${row.id}`,
                        breadcrumbs: [
                            ...(row.breadcrumbs || []),
                            { id: row.id, name: row.name, slug: row.slug },
                        ],
                    });
                }
            }
        };
        data.forEach(row => {
            allRows.push(row);
            addSubRows(row);
        });
        return allRows;
    };

    const handleReorder = async (
        oldIndex: number,
        newIndex: number,
        item: Collection,
        allItems?: Collection[],
    ) => {
        if (isLoadMoreRow(item as CollectionOrLoadMore)) {
            return;
        }
        try {
            const rows = (allItems || []) as CollectionOrLoadMore[];
            const sourceParentId = getItemParentId(item);

            if (!sourceParentId) {
                throw new ReorderError('Unable to determine parent collection ID');
            }

            const {
                parentId: targetParentId,
                index,
                ...neighbors
            } = getDropPosition({
                item,
                target: rows[newIndex] as Collection,
                rows,
                expanded,
                sourceParentId,
                topLevelOffset,
            });

            const items = rows.filter((row): row is Collection => !isLoadMoreRow(row));
            if (targetParentId !== sourceParentId && isCircularReference(item, targetParentId, items)) {
                toast.error(t`Cannot move a collection into its own descendant`);
                throw new Error('Circular reference detected');
            }

            const reload = () =>
                reloadMovedCollections(queryClient, [sourceParentId, targetParentId], [item.id]);
            const serverIndex = await getServerIndex({
                index,
                ...neighbors,
                ...moveAccess,
                listsAllSiblings,
                itemId: item.id,
                sourceParentId,
                parentId: targetParentId,
                requestHeaders,
            });
            if (serverIndex === 'stale') {
                // The next try then has the new rows
                void reload();
            }
            if (serverIndex === 'stale' || serverIndex === 'unknown') {
                throw new ReorderError('Unable to determine the position among all siblings');
            }

            await moveOnServer(
                { collectionId: item.id, parentId: targetParentId, index: serverIndex },
                reload,
            );

            applyMove(withParent(item, targetParentId, rows), sourceParentId, targetParentId, index);
            const topLevelList = reload();
            const isInTree = (id: string) => items.some(row => row.id === id);
            if (!isInTree(sourceParentId) || !isInTree(targetParentId)) {
                // The rows of the top level are in this list, so the dropped order stays until it loads
                await topLevelList;
            }

            if (targetParentId === sourceParentId) {
                toast.success(t`Collection position updated`);
            } else {
                toast.success(t`Collection moved to new parent`);
            }
        } catch (error) {
            console.error('Failed to reorder collection:', error);
            if (error instanceof Error && error.message !== 'Circular reference detected') {
                toast.error(t`Failed to update collection position`, {
                    description:
                        error instanceof ReorderError ? error.message : getUserFacingErrorMessage(error),
                });
            }
            throw error;
        }
    };

    return (
        <ListPage
            pageId={PAGE_ID}
            facetedFilters={owner.facetedFilters}
            additionalColumns={owner.additionalColumns}
            title={<Trans>Collections</Trans>}
            listQuery={collectionListDocument}
            transformVariables={unfiltered => {
                const input = owner.transformVariables(unfiltered);
                const filterTerm = input.options?.filter?.name?.contains;
                const hasColumnFilters = !!input.options?.filter?._and?.length;
                const isFiltering = !!filterTerm || hasColumnFilters;
                return {
                    options: {
                        ...input.options,
                        topLevelOnly: !isFiltering,
                    },
                };
            }}
            customizeColumns={{
                ...owner.customizeColumns,
                name: {
                    meta: {
                        // This column needs the following fields to always be available
                        // in order to correctly render.
                        dependencies: ['children', 'breadcrumbs'],
                    },
                    cell: ({ row }) => {
                        const original = row.original as Collection;
                        const isExpanded = row.getIsExpanded();
                        const hasChildren = !!original.children?.length;
                        const isSearching = searchTerm.length > 0;
                        const ancestors = (original.breadcrumbs ?? []).slice(1, -1);
                        return (
                            <div
                                style={
                                    isSearching
                                        ? undefined
                                        : { marginLeft: (original.breadcrumbs?.length - 2) * 20 + 'px' }
                                }
                                className="flex gap-2 items-center"
                            >
                                {hasChildren && !isSearching ? (
                                    <Button
                                        size="icon-xs"
                                        variant="ghost"
                                        data-hit-area="visual"
                                        className="text-muted-foreground"
                                        aria-label={isExpanded ? t`Collapse` : t`Expand`}
                                        onClick={row.getToggleExpandedHandler()}
                                    >
                                        {isExpanded ? (
                                            <FolderOpen className="size-4" />
                                        ) : (
                                            <Folder className="size-4" />
                                        )}
                                    </Button>
                                ) : (
                                    <div className="h-6 w-6 shrink-0" />
                                )}
                                <div className="flex flex-col">
                                    <DetailPageButton id={original.id} label={original.name} />
                                    {isSearching && ancestors.length > 0 && (
                                        <span className="text-xs text-muted-foreground">
                                            {ancestors.map(breadcrumb => breadcrumb.name).join(' / ')}
                                        </span>
                                    )}
                                </div>
                            </div>
                        );
                    },
                },
                description: {
                    cell: RichTextDescriptionCell,
                },
                breadcrumbs: {
                    cell: ({ cell }) => {
                        const value = cell.getValue();
                        if (!Array.isArray(value)) {
                            return null;
                        }
                        return (
                            <div>
                                {value
                                    .slice(1)
                                    .map(breadcrumb => breadcrumb.name)
                                    .join(' / ')}
                            </div>
                        );
                    },
                },
                productVariantCount: {
                    header: () => <Trans>Contents</Trans>,
                    // The inset of a small outline button, so the header lines up with its label.
                    meta: { contentInset: 'calc(var(--spacing) * 2.5 + 1px)' },
                    cell: ({ row }) => {
                        return (
                            <CollectionContentsSheet
                                collectionId={row.original.id}
                                collectionName={row.original.name}
                            >
                                <Trans>
                                    {formatNumber(row.original.productVariantCount as number)} variants
                                </Trans>
                            </CollectionContentsSheet>
                        );
                    },
                },
                children: {
                    cell: ({ row }) => {
                        const children = row.original.children ?? [];
                        const count = children.length;
                        const maxDisplay = 5;
                        const leftOver = Math.max(count - maxDisplay, 0);
                        return (
                            <div className="flex flex-wrap gap-2">
                                {children.slice(0, maxDisplay).map(child => (
                                    <Badge key={child.id} variant="outline">
                                        {child.name}
                                    </Badge>
                                ))}
                                {leftOver > 0 ? (
                                    <Badge variant="outline">
                                        <Trans>+ {leftOver} more</Trans>
                                    </Badge>
                                ) : null}
                            </div>
                        );
                    },
                },
            }}
            defaultColumnOrder={[
                'featuredAsset',
                'children',
                'name',
                'slug',
                'breadcrumbs',
                'productVariantCount',
            ]}
            transformData={data => (searchTerm ? data : addSubCollections(data))}
            setTableOptions={(options: TableOptions<any>) => {
                options.state = {
                    ...options.state,
                    expanded: expanded,
                };
                options.onExpandedChange = setExpanded;
                options.getExpandedRowModel = getExpandedRowModel();
                options.getRowCanExpand = () => true;
                options.getRowId = row => row.id;
                options.enableRowSelection = row => !isLoadMoreRow(row.original);
                options.meta = {
                    ...options.meta,
                    resetExpanded: () => setExpanded({}),
                    isUtilityRow: (row: { original: CollectionOrLoadMore }) => isLoadMoreRow(row.original),
                    renderUtilityRow: (row: { original: CollectionOrLoadMore }) => {
                        const original = row.original as LoadMoreRow;
                        const remaining = original._totalItems - original._loadedItems;
                        return (
                            <div
                                style={
                                    searchTerm.length > 0
                                        ? undefined
                                        : { paddingLeft: (original.breadcrumbs?.length - 1) * 20 + 'px' }
                                }
                                className="flex py-1"
                            >
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => handleLoadMoreChildren(original._parentId)}
                                >
                                    <Trans>
                                        Load {Math.min(remaining, CHILDREN_PAGE_SIZE)} more ({remaining}{' '}
                                        remaining)
                                    </Trans>
                                </Button>
                            </div>
                        );
                    },
                };
                return options;
            }}
            defaultVisibility={{
                ...owner.defaultVisibility,
                id: false,
                createdAt: false,
                updatedAt: false,
                position: false,
                parentId: false,
                children: false,
                breadcrumbs: false,
                description: false,
                isPrivate: false,
            }}
            searchPlaceholder={t`Search collections...`}
            onSearchTermChange={term => ({ name: { contains: term } })}
            restoreOnBack
            route={Route}
            bulkActions={[
                [
                    { component: ListCollectionsInStoreBulkAction, order: 100 },
                    { component: HideCollectionsInStoreBulkAction, order: 200 },
                    { component: DuplicateCollectionsBulkAction, order: 300 },
                    { component: MoveCollectionsBulkAction, order: 400 },
                ],
                [{ component: DeleteCollectionsBulkAction }],
            ]}
            onReorder={handleReorder}
            disableDragAndDrop={!canReorder}
            emptyStateAction={
                <PermissionGuard requires={['CreateCollection', 'CreateCatalog']}>
                    <Button render={<Link to="./new" />}>
                        <PlusIcon className="mr-2 h-4 w-4" />
                        <Trans>Create your first collection</Trans>
                    </Button>
                </PermissionGuard>
            }
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateCollection', 'CreateCatalog']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Collection</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
