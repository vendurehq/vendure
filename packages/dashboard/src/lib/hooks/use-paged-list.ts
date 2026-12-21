import { useInfiniteQuery } from '@tanstack/react-query';
import * as React from 'react';

/**
 * The page size of the Store and Seller lists of the scope state.
 */
export const SCOPE_LIST_PAGE_SIZE = 25;

/**
 * @description
 * A list read by {@link usePagedList}, which loads one page at a time.
 *
 * @docsCategory hooks
 * @docsPage usePagedList
 * @since 4.0.0
 */
export interface PagedListState<T> {
    /** The items of the pages loaded so far. */
    items: T[];
    totalItems: number;
    hasNextPage: boolean;
    fetchNextPage: () => void;
    isLoading: boolean;
    isFetchingNextPage: boolean;
    /** A page is being fetched, the first one or a next one. */
    isFetching: boolean;
    /** The first page was loaded and no page is being fetched. */
    isSettled: boolean;
    /** The error of the last failed fetch. */
    error: Error | null;
    /** Fetches the next page again when that failed, and the first page otherwise. */
    retry: () => void;
}

/**
 * @description
 * Options of {@link usePagedList}.
 *
 * @docsCategory hooks
 * @docsPage usePagedList
 * @since 4.0.0
 */
export interface PagedListOptions {
    /**
     * Whether the items of the previous query stay on screen while a new search term or query
     * key loads. Set it to `false` when the key names the owner of the items, so that one
     * owner's items are never shown for another.
     *
     * @default true
     */
    keepPreviousItems?: boolean;
}

/**
 * @description
 * One page of a list read by {@link usePagedList}.
 *
 * @docsCategory hooks
 * @docsPage usePagedList
 * @since 4.0.0
 */
export type PagedListPage<T> = { items: T[]; totalItems: number };

/**
 * @description
 * Loads a list one page at a time. `fetchPage` gets the number of items to skip and the search
 * term. A new search term starts again from the first page.
 *
 * @docsCategory hooks
 * @docsPage usePagedList
 * @since 4.0.0
 */
export function usePagedList<T>(
    queryKey: readonly unknown[],
    fetchPage: (skip: number, searchTerm: string) => Promise<PagedListPage<T>>,
    enabled: boolean,
    searchTerm = '',
    { keepPreviousItems = true }: PagedListOptions = {},
): PagedListState<T> {
    const query = useInfiniteQuery({
        queryKey: [...queryKey, searchTerm],
        queryFn: ({ pageParam }) => fetchPage(pageParam, searchTerm),
        initialPageParam: 0,
        getNextPageParam: (lastPage, pages) => {
            const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
            return loaded < lastPage.totalItems && lastPage.items.length ? loaded : undefined;
        },
        enabled,
        retry: false,
        ...(keepPreviousItems ? {} : { placeholderData: undefined }),
    });
    const items = React.useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data]);
    const { fetchNextPage, hasNextPage, isPending, isFetchingNextPage, isFetching, isSuccess, error } = query;
    const refetch = query.refetch;
    const isFetchNextPageError = query.isFetchNextPageError;
    const totalItems = query.data?.pages.at(-1)?.totalItems ?? 0;
    const loadNextPage = React.useCallback(() => void fetchNextPage(), [fetchNextPage]);
    const retry = React.useCallback(
        () => void (isFetchNextPageError ? fetchNextPage() : refetch()),
        [isFetchNextPageError, fetchNextPage, refetch],
    );
    return React.useMemo(
        () => ({
            items,
            totalItems,
            hasNextPage,
            fetchNextPage: loadNextPage,
            isLoading: enabled && isPending,
            isFetchingNextPage,
            isFetching,
            isSettled: isSuccess && !isFetching,
            error,
            retry,
        }),
        [
            items,
            totalItems,
            hasNextPage,
            loadNextPage,
            enabled,
            isPending,
            isFetchingNextPage,
            isFetching,
            isSuccess,
            error,
            retry,
        ],
    );
}
