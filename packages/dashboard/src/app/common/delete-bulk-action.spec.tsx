import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GraphQLRequestError } from 'awesome-graphql-client';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    // The request headers of each mutation sent
    sent: [] as Array<{ variables: unknown; headers: unknown }>,
    // The page's scope, as useLocalScope returns it inside a LocalScopeProvider
    localScope: undefined as { requestHeaders?: Record<string, string> } | undefined,
    // What the server answers to a delete of one entity
    respond: (): Promise<unknown> => Promise.resolve({ deleteThing: { result: 'DELETED' } }),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/vdb/graphql/api.js', () => {
    const send = (variables: unknown, headers: unknown) => {
        mocks.sent.push({ variables, headers });
        return mocks.respond();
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
// The menu item and its dialog are not under test: a button starts the delete.
vi.mock('@/vdb/components/data-table/data-table-bulk-action-item.js', () => ({
    DataTableBulkActionItem: ({
        onClick,
        confirmationTitle,
        confirmationText,
    }: {
        onClick: () => void;
        confirmationTitle: ReactNode;
        confirmationText: ReactNode;
    }) => (
        <button data-testid="item" onClick={onClick}>
            <strong>{confirmationTitle}</strong>
            <span>{confirmationText}</span>
        </button>
    ),
}));

import { DeleteBulkAction } from './delete-bulk-action.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const STORE_HEADERS = { 'vendure-store': '3' };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.clearAllMocks();
    mocks.sent = [];
    mocks.respond = () => Promise.resolve({ deleteThing: { result: 'DELETED' } });
    mocks.localScope = undefined;
    container = document.createElement('div');
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
});

async function deleteRows(deletesOne: boolean, description?: ReactNode) {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <I18nProvider i18n={i18n}>
                    <DeleteBulkAction
                        mutationDocument={{}}
                        entityName="things"
                        description={description}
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
    it('keeps the entity label separate from the count in the confirmation and result', async () => {
        await deleteRows(true);

        expect(container.querySelector('strong')?.textContent).toBe('things: Delete selection (2)?');
        expect(toast.success).toHaveBeenCalledWith('things: Deleted (2)', expect.anything());
    });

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

    it('says what else the deletion changes before it says that it cannot be undone', async () => {
        await deleteRows(true, 'The parts are kept.');

        expect(container.querySelector('span')?.textContent).toBe(
            'The parts are kept. This cannot be undone.',
        );
    });

    it('shows the message of a deletion once, when several results have it', async () => {
        const message = 'Removed from this Store only';
        mocks.respond = () => Promise.resolve({ deleteThing: { result: 'DELETED', message } });
        await deleteRows(true);

        expect(toast.success).toHaveBeenCalledExactlyOnceWith(expect.any(String), { description: message });
    });

    it.each([
        { code: 'FORBIDDEN', shown: 'Not allowed' },
        { code: 'INTERNAL_SERVER_ERROR', shown: undefined },
    ])('shows why the request failed only when the user can act on it: $code', async ({ code, shown }) => {
        const extensions = { code };
        mocks.respond = () =>
            Promise.reject(
                new GraphQLRequestError({
                    query: 'mutation { deleteThing(id: 1) { result } }',
                    response: new Response(),
                    message: 'Not allowed',
                    extensions,
                    fieldErrors: [{ message: 'Not allowed', locations: [], extensions }],
                }),
            );
        await deleteRows(true);

        expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), { description: shown });
    });
});
