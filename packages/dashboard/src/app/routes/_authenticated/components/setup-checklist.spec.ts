import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readableFindingMessage, type SetupChecklistState, useSetupChecklist } from './setup-checklist.js';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    canRead: true,
    scope: { scope: { kind: 'STORE' }, store: { id: '1', code: 'one' } } as Record<string, any>,
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => mocks.scope }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => mocks.canRead }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('readableFindingMessage', () => {
    it('calls the v3 default Store "the default store" instead of its code', () => {
        expect(
            readableFindingMessage(
                'The search index of Market "eur" of store "__default_channel__" holds 77 of its 88 product variant(s).',
                '__default_channel__',
            ),
        ).toBe(
            'The search index of Market "eur" of the default store holds 77 of its 88 product variant(s).',
        );
        expect(
            readableFindingMessage(
                'Store "__default_channel__" has no default shipping zone.',
                '__default_channel__',
            ),
        ).toBe('The default store has no default shipping zone.');
    });

    it('keeps the code of any other store', () => {
        const message = 'Market "uk" of store "uk-store" has no default shipping zone.';
        expect(readableFindingMessage(message, 'uk-store')).toBe(message);
    });
});

// OSS-1947: the checklist must not push down widgets that are on screen, and must not hold them back
// for longer than it takes to know where they go
describe('useSetupChecklist', () => {
    const finding = { code: 'a', severity: 'WARNING', message: 'A', dashboardUrl: null };
    const clean = { storeReadiness: { ready: true, findings: [] } };
    const withFindings = { storeReadiness: { ready: true, findings: [finding] } };

    let queryClient: QueryClient;
    let root: Root;
    let state: SetupChecklistState;
    let answer: (data: unknown) => void;
    let fail: (error: Error) => void;

    function Home({ open, contentReady }: { open: boolean; contentReady: boolean }) {
        state = useSetupChecklist(open, contentReady);
        return null;
    }

    const render = async ({ open = false, contentReady = true } = {}) =>
        act(async () =>
            root.render(
                createElement(
                    QueryClientProvider,
                    { client: queryClient },
                    createElement(Home, { open, contentReady }),
                ),
            ),
        );
    const pass = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    const settle = async (run: () => void) =>
        act(async () => {
            run();
            await vi.advanceTimersByTimeAsync(0);
        });

    beforeEach(() => {
        vi.useFakeTimers();
        mocks.canRead = true;
        mocks.scope = { scope: { kind: 'STORE' }, store: { id: '1', code: 'one' } };
        mocks.query.mockReset().mockImplementation(
            () =>
                new Promise((resolve, reject) => {
                    answer = resolve;
                    fail = reject;
                }),
        );
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        root = createRoot(document.createElement('div'));
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        queryClient.clear();
        onlineManager.setOnline(true);
        vi.useRealTimers();
    });

    it('waits for the first answer and then shows the card with the widgets', async () => {
        await render();
        expect(state).toMatchObject({ isWaiting: true, visible: false });

        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: false });
    });

    it('stops waiting after a second and keeps late findings out of the page until they are opened', async () => {
        await render();
        await pass(999);
        expect(state.isWaiting).toBe(true);
        await pass(1);
        expect(state).toMatchObject({ isWaiting: false, visible: false });

        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: false, isLate: true });

        await render({ open: true });
        expect(state).toMatchObject({ visible: true, isLate: false });
        // The card stays when the person goes on to the plain home page.
        await render();
        expect(state).toMatchObject({ visible: true, isLate: false });
        expect(mocks.query).toHaveBeenCalledTimes(1);
    });

    it('counts the wait from the moment the widgets are ready', async () => {
        await render({ contentReady: false });
        await pass(5000);
        expect(state.isWaiting).toBe(true);

        await render();
        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: false });
    });

    it('does not wait without the permission', async () => {
        mocks.canRead = false;
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: false, isLate: false });
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it.each([
        ['a Seller scope', { scope: { kind: 'SELLER' }, store: { id: '1', code: 'one' } }],
        ['no Store', { scope: { kind: 'GLOBAL' }, store: undefined }],
    ])('does not wait with %s', async (_, scope) => {
        mocks.scope = scope;
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: false, isLate: false });
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it('does not wait offline', async () => {
        onlineManager.setOnline(false);
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: false });
    });

    it('stops waiting when the check fails, also before a retry', async () => {
        queryClient.setDefaultOptions({ queries: { retry: 1, retryDelay: 1000 } });
        await render();
        await settle(() => fail(new TypeError('Failed to fetch')));
        expect(state).toMatchObject({ isWaiting: false, visible: false, isError: false });

        await pass(1000);
        await settle(() => fail(new TypeError('Failed to fetch')));
        expect(state).toMatchObject({ isWaiting: false, visible: false, isError: true });
    });

    it('shows a known report at once and checks it again without hiding the page', async () => {
        queryClient.setQueryData(['storeReadiness', '1'], {
            storeReadiness: { ready: false, findings: [{ ...finding, severity: 'ERROR' }] },
        });
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: true });
        expect(mocks.query).toHaveBeenCalledTimes(1);
    });

    it('reports a finding that a later check adds to a clean page as late', async () => {
        queryClient.setQueryData(['storeReadiness', '1'], clean);
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: false, isLate: false });
        expect(mocks.query).not.toHaveBeenCalled();

        await settle(() => void queryClient.invalidateQueries());
        expect(state.isWaiting).toBe(false);
        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: false, isLate: true });
    });

    it('never shows the findings of another Store', async () => {
        await render();
        await settle(() => answer(withFindings));
        expect(state.visible).toBe(true);

        mocks.scope = { scope: { kind: 'STORE' }, store: { id: '2', code: 'two' } };
        await render();
        expect(state).toMatchObject({ isWaiting: false, visible: false, report: undefined });
        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ visible: false, isLate: true, storeId: '2' });
    });
});
