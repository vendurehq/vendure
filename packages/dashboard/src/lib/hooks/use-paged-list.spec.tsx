import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PagedListPage, PagedListState, usePagedList } from './use-paged-list.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const allItems = Array.from({ length: 30 }, (_, i) => ({ id: String(i + 1) }));

describe('usePagedList()', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let result: PagedListState<{ id: string }> | undefined;
    let client: QueryClient;
    const fetchPage = vi.fn(
        async (skip: number, searchTerm: string): Promise<PagedListPage<{ id: string }>> => {
            const matching = allItems.filter(item => !searchTerm || item.id.includes(searchTerm));
            return { items: matching.slice(skip, skip + 25), totalItems: matching.length };
        },
    );

    async function render(searchTerm: string) {
        function Probe() {
            result = usePagedList(['paged-list-test'], fetchPage, true, searchTerm);
            return null;
        }
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <Probe />
                </QueryClientProvider>,
            );
        });
    }

    async function settle(check: () => boolean) {
        await act(async () => {
            await vi.waitFor(() => {
                if (!check()) {
                    throw new Error('not settled');
                }
            });
        });
    }

    beforeEach(async () => {
        container = document.createElement('div');
        root = createRoot(container);
        fetchPage.mockClear();
        client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        await render('');
        await settle(() => result?.items.length === 25);
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    it('loads the second page after the first', async () => {
        expect(result?.totalItems).toBe(30);
        expect(result?.hasNextPage).toBe(true);

        act(() => result?.fetchNextPage());
        await settle(() => result?.items.length === 30);

        expect(fetchPage).toHaveBeenLastCalledWith(25, '');
        expect(result?.items.map(item => item.id)).toEqual(allItems.map(item => item.id));
        expect(result?.hasNextPage).toBe(false);
    });

    it('starts again from the first page with a search term', async () => {
        await render('2');
        await settle(() => result?.totalItems === 12);

        expect(fetchPage).toHaveBeenLastCalledWith(0, '2');
        expect(result?.hasNextPage).toBe(false);
    });

    it('reports a failed fetch and fetches again on retry', async () => {
        fetchPage.mockRejectedValueOnce(new Error('offline'));
        await render('9');
        await settle(() => result?.error?.message === 'offline');
        expect(result?.isSettled).toBe(false);

        act(() => result?.retry());
        await settle(() => result?.isSettled === true);
        expect(result?.error).toBeNull();
        expect(result?.items.map(item => item.id)).toEqual(['9', '19', '29']);
    });

    it('keeps the items of the previous search while the next loads, unless told not to', async () => {
        // The Dashboard's query client keeps the previous data of a query on screen by default
        client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0, placeholderData: keepPreviousData } },
        });
        let keepPreviousItems = true;
        function Probe({ term }: Readonly<{ term: string }>) {
            result = usePagedList(['paged-list-keep', term], fetchPage, true, '', { keepPreviousItems });
            return null;
        }
        const renderProbe = (term: string) =>
            act(async () => {
                root.render(
                    <QueryClientProvider client={client}>
                        <Probe term={term} />
                    </QueryClientProvider>,
                );
            });
        await renderProbe('a');
        await settle(() => result?.items.length === 25);

        fetchPage.mockImplementationOnce(() => new Promise(() => {}));
        await renderProbe('b');
        expect(result?.items).toHaveLength(25);

        keepPreviousItems = false;
        fetchPage.mockImplementationOnce(() => new Promise(() => {}));
        await renderProbe('c');
        expect(result?.items).toEqual([]);
    });
});
