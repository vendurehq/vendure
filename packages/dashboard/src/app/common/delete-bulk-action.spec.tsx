import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    // The request headers of each mutation sent
    sent: [] as Array<{ variables: unknown; headers: unknown }>,
    // The page's scope, as useLocalScope returns it inside a LocalScopeProvider
    localScope: undefined as { requestHeaders?: Record<string, string> } | undefined,
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/vdb/graphql/api.js', () => {
    const send = (variables: unknown, headers: unknown) => {
        mocks.sent.push({ variables, headers });
        return Promise.resolve({ deleteThing: { result: 'DELETED' }, deleteThings: [] });
    };
    return {
        WITHOUT_SCOPE_HEADERS: {},
        api: {
            // Without variables, `mutate` returns the function which sends the mutation
            mutate: (_document: unknown, variables?: unknown, headers?: unknown) =>
                variables ? send(variables, headers) : (later: unknown) => send(later, headers),
        },
    };
});
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/hooks/use-paginated-list.js', () => ({
    usePaginatedList: () => ({ refetchPaginatedList: vi.fn() }),
}));
vi.mock('@/vdb/framework/document-introspection/get-document-structure.js', () => ({
    getMutationName: () => 'deleteThing',
}));
// The menu item and its confirm are not under test: a button starts the delete.
vi.mock('@/vdb/components/data-table/data-table-bulk-action-item.js', () => ({
    DataTableBulkActionItem: ({ onClick }: { onClick: () => void }) => (
        <button data-testid="item" onClick={onClick} />
    ),
}));

import { DeleteBulkAction } from './delete-bulk-action.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const STORE_HEADERS = { 'vendure-store': '3' };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    mocks.sent = [];
    mocks.localScope = undefined;
    container = document.createElement('div');
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
});

async function deleteRows(deletesOne: boolean) {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <I18nProvider i18n={i18n}>
                    <DeleteBulkAction
                        mutationDocument={{}}
                        entityName="things"
                        requiredPermissions={[]}
                        deletesOne={deletesOne}
                        selection={[{ id: '1' }, { id: '2' }]}
                        table={{ resetRowSelection: vi.fn() }}
                    />
                </I18nProvider>
            </QueryClientProvider>,
        ),
    );
    await act(async () => container.querySelector<HTMLElement>('[data-testid="item"]')!.click());
}

// OSS-2005 — 24 lists share DeleteBulkAction. A list with a scope of its own, such as the customer
// pools' global one, deletes in that scope, and every other list as before.
describe('DeleteBulkAction', () => {
    it("sends each delete in the page's scope inside a LocalScopeProvider", async () => {
        mocks.localScope = { requestHeaders: STORE_HEADERS };
        await deleteRows(true);

        expect(mocks.sent).toEqual([
            { variables: { id: '1' }, headers: STORE_HEADERS },
            { variables: { id: '2' }, headers: STORE_HEADERS },
        ]);
    });

    it("sends a delete of several rows in the page's scope inside a LocalScopeProvider", async () => {
        mocks.localScope = { requestHeaders: STORE_HEADERS };
        await deleteRows(false);

        expect(mocks.sent).toEqual([{ variables: { ids: ['1', '2'] }, headers: STORE_HEADERS }]);
    });

    it("sends no scope headers outside a LocalScopeProvider, in the Dashboard's scope", async () => {
        await deleteRows(true);
        await deleteRows(false);

        expect(mocks.sent.map(request => request.headers)).toEqual([undefined, undefined, undefined]);
    });
});
