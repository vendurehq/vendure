import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCreateDraftOrder } from './use-create-draft-order.js';

const mocks = vi.hoisted(() => ({
    mutate: vi.fn(),
    navigate: vi.fn(),
    toastError: vi.fn(),
    scope: undefined as unknown,
    totalStores: 2,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        stores: { totalItems: mocks.totalStores },
        coverage: { global: true, storeIds: [], sellerIds: [] },
    }),
}));
vi.mock('@/vdb/hooks/use-scoped-api.js', () => ({ useScopedApi: () => ({ mutate: mocks.mutate }) }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@lingui/react', () => ({ useLingui: () => ({ _: (d: { message?: string }) => d.message }) }));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function renderHook() {
    const result = { current: undefined as unknown as ReturnType<typeof useCreateDraftOrder> };
    function Probe() {
        result.current = useCreateDraftOrder();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Probe />
            </QueryClientProvider>,
        ),
    );
    return result;
}

/** The headers of the n-th createDraftOrder request */
const headersOf = (call: number) => mocks.mutate.mock.calls[call][2];

// OSS-2005 — a draft order is created in one Store and opens in it
describe('useCreateDraftOrder', () => {
    beforeEach(() => {
        mocks.mutate.mockReset().mockResolvedValue({ createDraftOrder: { id: '9', storeId: '3' } });
        mocks.navigate.mockReset();
        mocks.toastError.mockReset();
        mocks.totalStores = 2;
    });

    it('creates the draft in the Store of the page and opens it in that Store', async () => {
        mocks.scope = { kind: 'STORE', storeId: '3' };
        const draft = await renderHook();
        await act(async () => draft.current.create());
        expect(mocks.mutate).toHaveBeenCalledTimes(1);
        expect(headersOf(0)).toBeUndefined();
        expect(draft.current.isPickingStore).toBe(false);
        expect(mocks.navigate).toHaveBeenCalledWith({
            to: '/orders/draft/$id',
            params: { id: '9' },
            search: { store: '3' },
        });
    });

    it('asks for a Store in the global scope, and creates the draft in the Store picked', async () => {
        mocks.scope = { kind: 'GLOBAL' };
        const draft = await renderHook();
        await act(async () => draft.current.create());
        expect(mocks.mutate).not.toHaveBeenCalled();
        expect(draft.current.isPickingStore).toBe(true);

        await act(async () => draft.current.createInStore('3'));
        expect(headersOf(0)).toEqual(expect.objectContaining({ [uiConfig.api.storeHeaderKey]: '3' }));
        expect(draft.current.isPickingStore).toBe(false);
        expect(mocks.navigate).toHaveBeenCalledWith(expect.objectContaining({ search: { store: '3' } }));
    });

    it('creates the draft without asking when there is one Store', async () => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.totalStores = 1;
        const draft = await renderHook();
        await act(async () => draft.current.create());
        expect(draft.current.isPickingStore).toBe(false);
        expect(mocks.mutate).toHaveBeenCalledTimes(1);
    });

    it('keeps the Store picker open and shows the error when the draft is not created', async () => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.mutate.mockRejectedValue(new Error('Forbidden'));
        const draft = await renderHook();
        await act(async () => draft.current.create());
        await act(async () => draft.current.createInStore('3'));
        expect(draft.current.isPickingStore).toBe(true);
        expect(mocks.navigate).not.toHaveBeenCalled();
        expect(mocks.toastError).toHaveBeenCalledWith('Failed to create draft order', {
            description: 'Forbidden',
        });
    });
});
