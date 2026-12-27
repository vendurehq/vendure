import { useRowsScope } from '@/vdb/framework/page/use-rows-scope.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { type Query, type QueryClient, useQueries, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

/** The first part of the query key of all child rows, in the tree and in the move dialog. */
export const CHILD_COLLECTIONS_KEY = 'childCollections';

/** The first part of the query key of the top level and the search results in the move dialog. */
export const MOVE_TARGETS_KEY = 'collectionsForMove';

/** The largest page of a reload. A parent with more loaded children is reloaded in several pages. */
const MAX_PAGE_SIZE = 100;

export interface ChildCollectionsPage<T> {
    items: T[];
    totalItems: number;
}

interface ChildRow {
    id: string;
    breadcrumbs?: Array<{ id: string }>;
}

export interface UsePaginatedChildCollectionsOptions<T> {
    /** ids of the parent collections whose children should be loaded */
    expandedIds: string[];
    pageSize: number;
    /** Keeps the rows of the tree and of the move dialog apart, because they have different fields. */
    list: 'tree' | 'move';
    fetchChildren: (
        parentId: string,
        take: number,
        skip: number,
        requestHeaders?: Record<string, string>,
    ) => Promise<ChildCollectionsPage<T>>;
}

/**
 * The query key part and the request headers of the rows that the user can see now. The rows of
 * another administrator, scope or content language have another key, so they are never shown. The
 * same applies to the rows from before a change of the permissions.
 */
export function useCollectionRowsScope() {
    const rowsScope = useRowsScope(true);
    const { user, scopes } = useAuth();
    const access = useMemo(() => JSON.stringify([user?.id, scopes]), [user?.id, scopes]);
    return { key: `${access}:${rowsScope?.queryKey}`, requestHeaders: rowsScope?.requestHeaders };
}

/**
 * Waits for a request of child rows or move targets. When the server refuses it, all of these rows
 * of the scope leave the cache: the user may not read collections any more, also not those that
 * another request got before.
 */
export async function forgetRowsIfDenied<T>(
    queryClient: QueryClient,
    scopeKey: string,
    request: Promise<T>,
): Promise<T> {
    try {
        return await request;
    } catch (error) {
        if (isForbiddenError(error)) {
            const queryCache = queryClient.getQueryCache();
            const queries = queryCache.findAll({
                predicate: ({ queryKey }) =>
                    [CHILD_COLLECTIONS_KEY, MOVE_TARGETS_KEY].includes(queryKey[0] as string) &&
                    queryKey.includes(scopeKey),
            });
            for (const query of queries) {
                if (query.isActive()) {
                    query.setState({ data: undefined });
                } else {
                    queryCache.remove(query);
                }
            }
        }
        throw error;
    }
}

/**
 * Reloads the rows on the page that a move changes: the top level, the children of both parents, the
 * rows of both parents, which name their children, and the rows below the moved collections, which
 * have them in their breadcrumbs. Other branches stay as they are.
 */
export function reloadMovedCollections(queryClient: QueryClient, parentIds: string[], movedIds: string[]) {
    void queryClient.invalidateQueries({ queryKey: [MOVE_TARGETS_KEY] });
    void queryClient.invalidateQueries({
        queryKey: [CHILD_COLLECTIONS_KEY],
        predicate: ({ queryKey, state }) =>
            parentIds.includes(queryKey[2] as string) ||
            !!(state.data as ChildCollectionsPage<ChildRow> | undefined)?.items.some(
                row => parentIds.includes(row.id) || row.breadcrumbs?.some(({ id }) => movedIds.includes(id)),
            ),
    });
    return queryClient.invalidateQueries({ queryKey: ['PaginatedListDataTable'], type: 'active' });
}

/**
 * Loads child collections for a set of expanded parent ids one page at a time, with a
 * "load more" affordance, instead of fetching every descendant of an expanded node in a
 * single unbounded request. Shared between the main collection list and the
 * move-collections dialog.
 *
 * The query cache holds the loaded rows of each parent in one entry. The rows are thus there in the
 * first render when the user comes back, and a reload gets as many rows as the user had loaded.
 */
export function usePaginatedChildCollections<T extends ChildRow>({
    expandedIds,
    pageSize,
    list,
    fetchChildren,
}: Readonly<UsePaginatedChildCollectionsOptions<T>>) {
    const queryClient = useQueryClient();
    const { key: scopeKey, requestHeaders } = useCollectionRowsScope();
    // Rows that loaded after the page opened stay fresh, so a parent that is expanded again makes no
    // request. Older rows are shown and reloaded. An invalidation makes all of them stale.
    const [openedAt] = useState(() => Date.now());

    const childQueryKey = (parentId: string) => [CHILD_COLLECTIONS_KEY, list, parentId, scopeKey];
    const getLoaded = (parentId: string) =>
        queryClient.getQueryData<ChildCollectionsPage<T>>(childQueryKey(parentId));

    const loadChildren = async (parentId: string): Promise<ChildCollectionsPage<T>> => {
        const count = Math.max(pageSize, getLoaded(parentId)?.items.length ?? 0);
        const pages = await Promise.all(
            Array.from({ length: Math.ceil(count / MAX_PAGE_SIZE) }, (_, page) => {
                const skip = page * MAX_PAGE_SIZE;
                return fetchChildren(parentId, Math.min(MAX_PAGE_SIZE, count - skip), skip, requestHeaders);
            }),
        );
        return { items: pages.flatMap(page => page.items), totalItems: pages[0].totalItems };
    };

    const queries = useQueries({
        queries: expandedIds.map(parentId => ({
            queryKey: childQueryKey(parentId),
            // The array slot of a parent changes when another one is collapsed. Without this, the
            // global `keepPreviousData` shows the children of that other parent while this one loads.
            placeholderData: undefined,
            staleTime: (query: Query<ChildCollectionsPage<T>>) =>
                query.state.dataUpdatedAt >= openedAt ? Infinity : 0,
            queryFn: () => forgetRowsIfDenied(queryClient, scopeKey, loadChildren(parentId)),
        })),
    });

    const childrenByParentId: Record<string, ChildCollectionsPage<T>> = {};
    expandedIds.forEach((parentId, index) => {
        const { data } = queries[index];
        if (data) {
            childrenByParentId[parentId] = data;
        }
    });

    const handleLoadMoreChildren = async (parentId: string) => {
        const queryKey = childQueryKey(parentId);
        const skip = getLoaded(parentId)?.items.length;
        if (skip === undefined) {
            return;
        }
        let page: ChildCollectionsPage<T>;
        try {
            page = await queryClient.fetchQuery({
                queryKey: [...queryKey, 'after', skip],
                queryFn: () =>
                    forgetRowsIfDenied(
                        queryClient,
                        scopeKey,
                        fetchChildren(parentId, pageSize, skip, requestHeaders),
                    ),
                gcTime: 0,
            });
        } catch {
            // The button stays, and another click tries again
            return;
        }
        const loaded = getLoaded(parentId);
        // A second click waits for the same request, and the first one has added its rows
        if (!loaded || loaded.items.length > skip) {
            return;
        }
        const loadedIds = new Set(loaded.items.map(item => item.id));
        const newItems = page.items.filter(item => !loadedIds.has(item.id));
        // The children changed after the first rows loaded, or a reload with fewer rows is on its way
        const isOutdated =
            page.totalItems !== loaded.totalItems ||
            loaded.items.length !== skip ||
            newItems.length !== page.items.length ||
            queryClient.isFetching({ queryKey, exact: true }) > 0;
        queryClient.setQueryData<ChildCollectionsPage<T>>(queryKey, {
            items: [...loaded.items, ...newItems],
            totalItems: page.totalItems,
        });
        if (isOutdated) {
            await queryClient.invalidateQueries({ queryKey, exact: true });
        }
    };

    /**
     * Shows a move that the server has accepted, before `reloadMovedCollections` gets the new rows.
     * `item` is the moved collection with its new breadcrumbs.
     */
    const applyMove = (item: T, sourceParentId: string, targetParentId: string, index: number) => {
        const source = getLoaded(sourceParentId);
        if (source) {
            queryClient.setQueryData<ChildCollectionsPage<T>>(childQueryKey(sourceParentId), {
                items: source.items.filter(({ id }) => id !== item.id),
                totalItems: source.totalItems - 1,
            });
        }
        const target = getLoaded(targetParentId);
        if (target) {
            queryClient.setQueryData<ChildCollectionsPage<T>>(childQueryKey(targetParentId), {
                items: [...target.items.slice(0, index), item, ...target.items.slice(index)],
                totalItems: target.totalItems + 1,
            });
        }
    };

    return { childrenByParentId, handleLoadMoreChildren, applyMove };
}
