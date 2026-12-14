import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    readableFindingMessage,
    type SetupChecklistState,
    useLateFindingsToast,
    useSetupChecklist,
} from './setup-checklist.js';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    canRead: true,
    scope: { scope: { kind: 'STORE' }, store: { id: '1', code: 'one' } } as Record<string, any>,
    navigate: vi.fn(),
    toast: { warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/components/ui/sonner.js', () => ({ toast: mocks.toast }));
vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<object>()),
    useNavigate: () => mocks.navigate,
}));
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

    it('drops late findings when the person may no longer read them', async () => {
        await render();
        await pass(1000);
        await settle(() => answer(withFindings));
        expect(state.isLate).toBe(true);

        mocks.canRead = false;
        await render();
        expect(state).toMatchObject({ visible: false, isLate: false });
    });

    it('drops late findings for a Seller scope', async () => {
        await render();
        await pass(1000);
        await settle(() => answer(withFindings));
        mocks.scope = { scope: { kind: 'SELLER' }, store: { id: '1', code: 'one' } };
        await render();
        expect(state).toMatchObject({ visible: false, isLate: false, isWaiting: false });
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

// OSS-1947: findings that come too late for the card are announced once, and the ones that stop the
// Store from taking orders stay until the person deals with them
describe('useLateFindingsToast', () => {
    const warning = { code: 'a', severity: 'WARNING', message: 'A', dashboardUrl: null };
    const error = { code: 'b', severity: 'ERROR', message: 'B', dashboardUrl: null };
    const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

    const late = (finding: typeof warning, storeId = '1') => ({
        isLate: true,
        report: { ready: finding.severity !== 'ERROR', findings: [finding] },
        storeId,
    });

    let root: Root;
    let shown: Set<string>;

    function Notice({ state }: { state: SetupChecklistState }) {
        useLateFindingsToast(state);
        return null;
    }

    const render = async (state: Partial<SetupChecklistState>) => {
        const full: SetupChecklistState = {
            visible: false,
            isWaiting: false,
            isLate: false,
            report: undefined,
            isPending: false,
            isError: false,
            storeId: '1',
            storeCode: 'one',
            ...state,
        };
        await act(async () =>
            root.render(createElement(I18nProvider, { i18n }, createElement(Notice, { state: full }))),
        );
    };

    beforeEach(() => {
        shown = new Set();
        let count = 0;
        for (const tone of ['warning', 'error'] as const) {
            mocks.toast[tone].mockReset().mockImplementation(() => {
                const id = `${tone}-${++count}`;
                shown.add(id);
                return id;
            });
        }
        mocks.toast.dismiss.mockReset().mockImplementation(id => shown.delete(id));
        mocks.navigate.mockReset();
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => act(async () => root.unmount()));

    it('says nothing while the findings are in their card or there are none', async () => {
        await render({});
        await render({ ...late(error), isLate: false, visible: true });
        expect(mocks.toast.warning).not.toHaveBeenCalled();
        expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it('shows warnings for a while, without a close button', async () => {
        await render(late(warning));
        expect([...shown]).toEqual(['warning-1']);
        const options = mocks.toast.warning.mock.calls[0][1];
        expect(options.duration).toBe(10_000);
        expect(options.cancel).toBeUndefined();
    });

    it('keeps errors until they are closed, and opens the checklist only on request', async () => {
        await render(late(error));
        expect([...shown]).toEqual(['error-1']);
        const { duration, cancel, action } = mocks.toast.error.mock.calls[0][1];
        expect(duration).toBe(Infinity);
        cancel.onClick();
        expect(mocks.navigate).not.toHaveBeenCalled();
        action.onClick();
        expect(mocks.navigate).toHaveBeenCalledWith({ to: '/', search: { setup: true } });
    });

    it('does not repeat a message for a report that says the same', async () => {
        await render(late(error));
        await render(late({ ...error }));
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
        expect(mocks.toast.dismiss).not.toHaveBeenCalled();
    });

    it('replaces the message when the findings start or stop to block orders', async () => {
        await render(late(warning));
        // Sonner takes it away after its time; the hook does not know
        shown.clear();
        await render(late(error));
        expect([...shown]).toEqual(['error-2']);
        await render(late(warning));
        expect([...shown]).toEqual(['warning-3']);
    });

    it.each([
        ['the findings are fixed', { report: { ready: true, findings: [] } }],
        ['the card opens', { ...late(error), isLate: false, visible: true }],
        ['the person may no longer read the settings', { ...late(error), isLate: false }],
        ['the scope has no Store', { storeId: undefined }],
    ])('takes the message away when %s', async (_, next) => {
        await render(late(error));
        await render(next);
        expect(shown.size).toBe(0);
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    });

    it('takes the message away with the page', async () => {
        await render(late(error));
        await act(async () => root.render(null));
        expect(shown.size).toBe(0);
    });

    it('announces another Store only for its own findings', async () => {
        await render(late(error));
        await render({ storeId: '2', isPending: true });
        expect(shown.size).toBe(0);
        await render(late(error, '2'));
        expect([...shown]).toEqual(['error-2']);
        // Without a gap between the reports, as from the cache
        await render(late(error, '1'));
        expect([...shown]).toEqual(['error-3']);
    });
});
