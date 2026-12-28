import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MoveCollectionsDialog } from './move-collections-dialog.js';

const mocks = vi.hoisted(() => ({
    api: { query: vi.fn(), mutate: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
    reload: vi.fn(),
    scopeKey: 'scope',
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: mocks.api }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../hooks/use-paginated-child-collections.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../hooks/use-paginated-child-collections.js')>()),
    reloadMovedCollections: mocks.reload,
    useCollectionRowsScope: () => ({ key: mocks.scopeKey, requestHeaders: undefined }),
    usePaginatedChildCollections: () => ({ childrenByParentId: {}, handleLoadMoreChildren: vi.fn() }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const collection = (id: string, parentId: string) => ({
    id,
    name: `Collection ${id}`,
    slug: id,
    parentId,
    children: [],
    breadcrumbs: [{ id: parentId, name: parentId, slug: parentId }],
});

describe('MoveCollectionsDialog', () => {
    let root: Root;
    let container: HTMLDivElement;
    let queryClient: QueryClient;
    const onSuccess = vi.fn();
    const onOpenChange = vi.fn();

    const render = () =>
        act(() =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <I18nProvider i18n={i18n}>
                        <MoveCollectionsDialog
                            open
                            onOpenChange={onOpenChange}
                            onSuccess={onSuccess}
                            collectionsToMove={[collection('1', 'a'), collection('2', 'a')]}
                        />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
    const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 20)));
    const click = async (text: string) => {
        const button = await vi.waitFor(() => {
            const match = Array.from(document.querySelectorAll('button')).find(b => b.textContent === text);
            expect(match).toBeDefined();
            return match as HTMLButtonElement;
        });
        await act(async () => button.click());
        await flush();
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.scopeKey = 'scope';
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        i18n.loadAndActivate({ locale: 'en', messages: {} });
        mocks.api.query.mockResolvedValue({
            collections: { items: [collection('target', 'root')], totalItems: 1 },
        });
        queryClient = new QueryClient({
            defaultOptions: { queries: { placeholderData: keepPreviousData, retry: false } },
        });
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
        render();
        await flush();
        await click('Collection target');
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        queryClient.clear();
        vi.restoreAllMocks();
    });

    const inputs = () => mocks.api.mutate.mock.calls.map(([, variables]) => variables.input);

    it('moves the collections one after the other, in their order', async () => {
        let finishFirst = () => {};
        mocks.api.mutate.mockImplementationOnce(() => new Promise<void>(resolve => (finishFirst = resolve)));
        await click('Move Collections');
        expect(inputs()).toEqual([{ collectionId: '1', parentId: 'target', index: 0 }]);

        finishFirst();
        await flush();
        expect(inputs()[1]).toEqual({ collectionId: '2', parentId: 'target', index: 1 });
        expect(mocks.toast.success).toHaveBeenCalledTimes(1);
        expect(onSuccess).toHaveBeenCalledTimes(1);
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('stays open and reloads the lists when a later move fails', async () => {
        mocks.api.mutate.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('refused'));
        await click('Move Collections');

        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
        expect(mocks.toast.success).not.toHaveBeenCalled();
        expect(onOpenChange).not.toHaveBeenCalled();
        expect(mocks.reload).toHaveBeenCalledWith(queryClient, ['target', 'a', 'a'], ['1', '2']);
    });

    it('reloads nothing when the server refuses the first move', async () => {
        mocks.api.mutate.mockRejectedValueOnce({ extensions: { code: 'FORBIDDEN' } });
        await click('Move Collections');
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
        expect(mocks.reload).not.toHaveBeenCalled();
    });

    it('reloads the lists when the server refuses a move after another one', async () => {
        mocks.api.mutate
            .mockResolvedValueOnce({})
            .mockRejectedValueOnce({ extensions: { code: 'FORBIDDEN' } });
        await click('Move Collections');
        expect(mocks.reload).toHaveBeenCalledTimes(1);
    });

    const moveButton = () =>
        Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Move Collections');

    it('offers no target from before the server refused the list', async () => {
        expect(moveButton()?.disabled).toBe(false);
        mocks.api.query.mockRejectedValue({ extensions: { code: 'FORBIDDEN' } });
        await act(async () => void queryClient.invalidateQueries({ queryKey: ['collectionsForMove'] }));
        await flush();
        expect(document.body.textContent).not.toContain('Collection target');
        expect(moveButton()?.disabled).toBe(true);
    });

    it('offers no target of another scope or permission set while the new list loads', async () => {
        mocks.api.query.mockReturnValue(new Promise(() => undefined));
        mocks.scopeKey = 'other';
        render();
        await flush();
        expect(document.body.textContent).not.toContain('Collection target');
        expect(moveButton()?.disabled).toBe(true);
    });
});
