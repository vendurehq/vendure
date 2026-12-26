import { api } from '@/vdb/graphql/api.js';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';

import { tagListDocument } from '../assets.graphql.js';

const pageSize = 25;

/** Searches the tags on the server, a page at a time. An empty search lists every tag. */
export function useTagSearch(searchValue: string) {
    const debouncedSearch = useDebounce(searchValue, 300);

    const { data, isFetching, isPlaceholderData, fetchNextPage, hasNextPage } = useInfiniteQuery({
        queryKey: ['tags', debouncedSearch],
        queryFn: async ({ pageParam = 0 }) => {
            const options: any = {
                skip: pageParam * pageSize,
                take: pageSize,
                sort: { value: 'ASC' },
            };

            if (debouncedSearch.trim()) {
                options.filter = {
                    value: { contains: debouncedSearch.trim() },
                };
            }

            const response = await api.query(tagListDocument, { options });
            return response.tags;
        },
        getNextPageParam: (lastPage, allPages) => {
            if (!lastPage) return undefined;
            const totalFetched = allPages.length * pageSize;
            return totalFetched < lastPage.totalItems ? allPages.length : undefined;
        },
        initialPageParam: 0,
    });

    return {
        tags: data?.pages.flatMap(page => page?.items ?? []) ?? [],
        isLoading: isFetching || searchValue !== debouncedSearch,
        /** The tags are matches of the typed text. Stays true while more of them load. */
        isSettled: !!data && !isPlaceholderData && searchValue === debouncedSearch,
        fetchNextPage,
        hasNextPage,
        debouncedSearch,
    };
}
