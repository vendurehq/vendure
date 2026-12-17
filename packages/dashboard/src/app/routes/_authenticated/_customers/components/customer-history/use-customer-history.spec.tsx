import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    mutate: vi.fn(),
    // The request a curried `mutate(document)` returns
    sendMutation: vi.fn(),
    localScope: undefined as unknown,
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: mocks.query, mutate: mocks.mutate },
    WITHOUT_SCOPE_HEADERS: {},
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ useLingui: () => ({ i18n: { t: (message: string) => message } }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import {
    customerHistoryQueryKey,
    useCustomerHistory,
    type UseCustomerHistoryResult,
} from './use-customer-history.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const storeTwo = { 'vendure-store': '2' };
const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

async function renderHistory(client: QueryClient) {
    let result: UseCustomerHistoryResult | undefined;
    function Probe() {
        result = useCustomerHistory({ customerId: '1' });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() =>
        root.render(
            <QueryClientProvider client={client}>
                <Probe />
            </QueryClientProvider>,
        ),
    );
    await settle();
    return { result: () => result!, unmount: () => act(() => root.unmount()) };
}

// OSS-2005 — a customer's history is read and changed in the Store of the customer page
describe('useCustomerHistory()', () => {
    beforeEach(() => {
        mocks.localScope = { requestHeaders: storeTwo, queryKey: 'local-scope:STORE:2::' };
        mocks.query
            .mockReset()
            .mockResolvedValue({ customer: { id: '1', history: { items: [], totalItems: 0 } } });
        mocks.sendMutation.mockReset().mockResolvedValue({});
        mocks.mutate.mockReset().mockReturnValue(mocks.sendMutation);
    });

    it("reads the history with the page's headers, under a key of the page's scope", async () => {
        const client = new QueryClient();
        const { unmount } = await renderHistory(client);

        expect(mocks.query).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ id: '1' }),
            storeTwo,
        );
        const keys = client
            .getQueryCache()
            .findAll({ queryKey: customerHistoryQueryKey('1') })
            .map(query => query.queryKey);
        // `customerHistoryQueryKey` is the prefix of the key in each scope, so it invalidates them all
        expect(keys).toEqual([['CustomerHistory', '1', 'local-scope:STORE:2::']]);
        unmount();
    });

    it("adds, updates and deletes a note with the page's headers", async () => {
        const { result, unmount } = await renderHistory(new QueryClient());

        act(() => result().addNote('A note', true));
        act(() => result().updateNote('5', 'An edited note', false));
        act(() => result().deleteNote('5'));
        await settle();

        expect(mocks.sendMutation).toHaveBeenCalledTimes(3);
        // Each mutation function is the page's: `mutate(document, undefined, headers)`
        expect(mocks.mutate.mock.calls.length).toBeGreaterThan(0);
        expect(mocks.mutate.mock.calls.every(call => call[2] === storeTwo)).toBe(true);
        unmount();
    });
});
