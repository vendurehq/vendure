import type { DashboardScope } from '@/vdb/utils/scope.js';
import { i18n as globalI18n, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createMemoryHistory,
    createRootRoute,
    createRouter,
    RouterContextProvider,
} from '@tanstack/react-router';
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    getFindingRoute,
    readableFindingMessage,
    SetupChecklist,
    type SetupChecklistState,
    useLateFindingsToast,
    useSetupChecklist,
} from './setup-checklist.js';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    canRead: true,
    scope: { scope: { kind: 'STORE' }, store: { id: '1', code: 'one' } } as Record<string, any>,
    toast: { warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
    sidebar: { isMobile: false, openMobile: false },
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/components/ui/sonner.js', () => ({ toast: mocks.toast }));
vi.mock('@/vdb/components/ui/sidebar.js', () => ({ useSidebar: () => mocks.sidebar }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => mocks.scope }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => mocks.canRead }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('getFindingRoute', () => {
    it('opens the page for a known code', () => {
        expect(getFindingRoute({ code: 'store.no-payment-method', entityType: 'Zone', entityId: '3' })).toBe(
            '/payment-methods',
        );
    });

    // A plugin's code is unknown here, so its entity's detail page is the place to fix it
    it("opens the detail page of an unknown code's entity", () => {
        expect(getFindingRoute({ code: 'acme.no-logo', entityType: 'Store', entityId: '2' })).toBe(
            '/stores/2',
        );
    });

    it('has no page for an unknown code without a known entity', () => {
        expect(getFindingRoute({ code: 'acme.no-logo' })).toBeUndefined();
        expect(getFindingRoute({ code: 'acme.no-logo', entityType: 'Store' })).toBeUndefined();
        expect(
            getFindingRoute({ code: 'acme.no-logo', entityType: 'Widget', entityId: '1' }),
        ).toBeUndefined();
    });
});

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
    const finding = { code: 'a', severity: 'WARNING', message: 'A' };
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

    it('stops waiting after a second and puts late findings after the widgets until they are opened', async () => {
        await render();
        await pass(999);
        expect(state.isWaiting).toBe(true);
        await pass(1);
        expect(state).toMatchObject({ isWaiting: false, visible: false });

        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: true });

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

    // The header of a card that checks is shorter than its report: the widgets would move down
    it('waits for the first answer when the card is opened on purpose', async () => {
        await render({ open: true });
        expect(state).toMatchObject({ isWaiting: true, visible: true, isLate: false });

        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: false });
    });

    it('keeps a card opened on purpose above the widgets when its findings come after the wait', async () => {
        await render({ open: true });
        await pass(999);
        expect(state.isWaiting).toBe(true);
        await pass(1);
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: false });

        await settle(() => answer(withFindings));
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: false });
        // Still not late on the plain home page, where the card stays above the widgets
        await render();
        expect(state).toMatchObject({ visible: true, isLate: false });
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
        expect(state).toMatchObject({ isWaiting: false, visible: true, isLate: true });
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
        expect(state).toMatchObject({ visible: true, isLate: true, storeId: '2' });
    });
});

// OSS-2002 — a price gap opens the exact variants that miss the Market's price, and leads back to setup
describe('SetupChecklist', () => {
    const gap = {
        code: 'store.market.missing-prices',
        severity: 'WARNING',
        message: '2 variants in the CH Market have no CHF price.',
        missingPrices: { marketId: '5' },
    };
    const noMarket = {
        code: 'store.no-market',
        severity: 'ERROR',
        message: 'Store one has no Market.',
        missingPrices: null,
    };
    const noPaymentMethod = {
        code: 'store.no-payment-method',
        severity: 'ERROR',
        message: 'Store one has no payment method.',
        missingPrices: null,
    };

    beforeEach(() => {
        mocks.canRead = true;
    });

    async function renderedLinks(
        findings: NonNullable<SetupChecklistState['report']>['findings'] = [gap, noMarket],
        dashboardScope: DashboardScope | undefined = { kind: 'STORE', storeId: '1' },
    ) {
        // The count labels use the `plural` macro, which reads the global instance
        const i18n = globalI18n;
        i18n.loadAndActivate({ locale: 'en', messages: {} });
        const state: SetupChecklistState = {
            visible: true,
            isWaiting: false,
            isLate: false,
            report: { ready: false, findings },
            isPending: false,
            isError: false,
            storeId: '1',
            storeCode: 'one',
        };
        const router = createRouter({
            routeTree: createRootRoute(),
            history: createMemoryHistory({ initialEntries: ['/'] }),
        });
        await router.load();
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        await act(async () =>
            root.render(
                createElement(
                    RouterContextProvider,
                    { router },
                    createElement(
                        I18nProvider,
                        { i18n },
                        createElement(SetupChecklist, { state, dashboardScope }),
                    ),
                ),
            ),
        );
        const hrefs = Array.from(container.querySelectorAll('a')).map(link => link.getAttribute('href'));
        await act(async () => root.unmount());
        container.remove();
        return hrefs;
    }

    it("links a Market's price gap to its variants, and other findings to their page", async () => {
        expect(await renderedLinks()).toEqual([
            '/markets?storeId=%221%22',
            '/markets/5/missing-prices?from=setup',
        ]);
    });

    // OSS-2005 — Home can show another Store than the Dashboard's, whose pages work in the Dashboard's scope
    it("opens the Markets of the Store Home shows, also when it is not the Dashboard's", async () => {
        expect(await renderedLinks([noMarket], { kind: 'STORE', storeId: '2' })).toEqual([
            '/markets?storeId=%221%22',
        ]);
    });

    it("shows the button of another page only where the Dashboard's scope covers the Store", async () => {
        expect(await renderedLinks([noPaymentMethod])).toEqual(['/payment-methods']);
        expect(await renderedLinks([noPaymentMethod], { kind: 'GLOBAL' })).toEqual(['/payment-methods']);
        expect(await renderedLinks([noPaymentMethod], { kind: 'STORE', storeId: '2' })).toEqual([]);
    });

    // The page needs catalog access too, as the Store view's link does
    it('shows no variants link to an administrator without catalog access', async () => {
        mocks.canRead = false;
        expect(await renderedLinks()).toEqual(['/markets?storeId=%221%22']);
    });
});

// OSS-1947: the card of late findings can be out of view, so a message points to it
describe('useLateFindingsToast', () => {
    const warning = { code: 'a', severity: 'WARNING', message: 'A' };
    const error = { code: 'b', severity: 'ERROR', message: 'B' };
    const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

    const late = (finding: typeof warning, storeId = '1') => ({
        isLate: true,
        report: { ready: finding.severity !== 'ERROR', findings: [finding] },
        storeId,
    });

    let root: Root;
    let shown: Set<string>;

    let container: HTMLElement;
    let previous: HTMLElement;
    let messageAction: HTMLElement;
    let hasCard: boolean;
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;

    function Notice({ state }: { state: SetupChecklistState }) {
        const ref = useLateFindingsToast(state);
        return state.isLate && hasCard
            ? createElement('div', { ref }, createElement('button', null, 'Fold'))
            : null;
    }

    const render = async (state: Partial<SetupChecklistState>, strict = false) => {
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
        const page = createElement(I18nProvider, { i18n }, createElement(Notice, { state: full }));
        await act(async () => root.render(strict ? createElement(StrictMode, null, page) : page));
    };
    const sidebar = async (state: typeof mocks.sidebar, page: Partial<SetupChecklistState>) => {
        mocks.sidebar = state;
        await render(page);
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
        hasCard = true;
        mocks.sidebar = { isMobile: false, openMobile: false };
        // The focus goes back to `previous` when it leaves the message, as Sonner does
        document.body.innerHTML =
            '<input><ol data-sonner-toaster><li data-sonner-toast><button>View details</button></li></ol><div></div>';
        previous = document.querySelector('input')!;
        messageAction = document.querySelector('button')!;
        messageAction.addEventListener('blur', () => previous.focus(), { once: true });
        container = document.querySelector('div')!;
        Element.prototype.scrollIntoView = scrollIntoView;
        scrollIntoView.mockReset();
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        document.body.innerHTML = '';
        Element.prototype.scrollIntoView = originalScrollIntoView;
    });

    const viewDetails = () =>
        mocks.toast.error.mock.calls[0][1].action.onClick({ currentTarget: messageAction });

    it('says nothing while the card is above the widgets or there are no findings', async () => {
        await render({});
        await render({ ...late(error), isLate: false, visible: true });
        expect(mocks.toast.warning).not.toHaveBeenCalled();
        expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it.each([
        ['warning', warning],
        ['error', error],
    ] as const)(
        'points to the card for a while, with the tone of the findings: %s',
        async (tone, finding) => {
            await render(late(finding));
            expect([...shown]).toEqual([`${tone}-1`]);
            expect(mocks.toast[tone].mock.calls[0][1]).toMatchObject({ duration: 10_000 });
        },
    );

    it('takes no focus until the person goes to the card', async () => {
        previous.focus();
        await render(late(error));
        expect(document.activeElement).toBe(previous);

        messageAction.focus();
        viewDetails();
        expect(document.activeElement).toBe(container.querySelector('button'));
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['another Store', () => render(late(error, '2'))],
        ['no card', () => render({})],
    ])('leaves the focus alone when an old message is clicked with %s on the page', async (_, next) => {
        await render(late(error));
        await next();
        previous.focus();
        viewDetails();
        expect(document.activeElement).toBe(previous);
        expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it('has no button when an extension replaces the card', async () => {
        hasCard = false;
        await render(late(error));
        expect([...shown]).toEqual(['error-1']);
        expect(mocks.toast.error.mock.calls[0][1].action).toBeFalsy();
    });

    it('leaves the focus alone when an extension replaces the card later', async () => {
        await render(late(error));
        hasCard = false;
        await render(late(error));
        messageAction.focus();
        viewDetails();
        expect(document.activeElement).toBe(messageAction);
        expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it('keeps one live message in StrictMode', async () => {
        // StrictMode runs the effect twice: the first message is taken away again
        await render(late(error), true);
        expect(shown.size).toBe(1);
    });

    // The menu at the bottom of the small-screen sidebar would be under the message
    it('takes the message away when the small-screen sidebar opens, and does not repeat it', async () => {
        await render(late(error));
        await sidebar({ isMobile: true, openMobile: true }, late(error));
        expect(shown.size).toBe(0);
        previous.focus();
        viewDetails();
        expect(document.activeElement).toBe(previous);
        expect(container.querySelector('button')).not.toBeNull();

        await sidebar({ isMobile: true, openMobile: false }, late(error));
        await sidebar({ isMobile: true, openMobile: true }, late(error));
        await sidebar({ isMobile: true, openMobile: false }, late(error));
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    });

    it('does not repeat a message that went away on its own when the sidebar opens and closes', async () => {
        await render(late(error));
        shown.clear();
        await sidebar({ isMobile: true, openMobile: true }, late(error));
        await sidebar({ isMobile: true, openMobile: false }, late(error));
        expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    });

    it('tells findings that arrive while the small-screen sidebar is open when it closes', async () => {
        await sidebar({ isMobile: true, openMobile: true }, {});
        await render(late(warning));
        await render(late(error));
        expect(mocks.toast.warning).not.toHaveBeenCalled();
        expect(mocks.toast.error).not.toHaveBeenCalled();

        await sidebar({ isMobile: true, openMobile: false }, late(error));
        expect([...shown]).toEqual(['error-1']);
        expect(mocks.toast.warning).not.toHaveBeenCalled();
    });

    it('tells nothing when the findings went away while the small-screen sidebar was open', async () => {
        await sidebar({ isMobile: true, openMobile: true }, late(error));
        await render({});
        await sidebar({ isMobile: true, openMobile: false }, {});
        expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it('does not hold a message back on a large screen with the small-screen sidebar left open', async () => {
        await sidebar({ isMobile: false, openMobile: true }, late(error));
        expect([...shown]).toEqual(['error-1']);
    });

    describe('a control under the message', () => {
        const rect = (top: number) => () => ({ top, bottom: top + 50, left: 0, right: 300 }) as DOMRect;
        const options = () => mocks.toast.error.mock.calls[0][1];
        /** Moves the focus to `previous`, under the message or not. */
        const focusPrevious = (isUnder: boolean) => {
            previous.blur();
            previous.getBoundingClientRect = rect(isUnder ? 520 : 100);
            previous.focus();
        };

        beforeEach(() => {
            const message = document.querySelector('li')!;
            message.className = 'setup-checklist-late-notice';
            message.dataset.removed = 'false';
            message.getBoundingClientRect = rect(500);
        });

        it('takes the message away when it gets the focus', async () => {
            await render(late(error));
            // Sonner's list takes the focus to reach the message from the keyboard
            const list = document.querySelector('ol')!;
            list.tabIndex = -1;
            list.getBoundingClientRect = rect(500);
            list.focus();
            focusPrevious(false);
            expect(shown.size).toBe(1);

            focusPrevious(true);
            expect(shown.size).toBe(0);
            messageAction.focus();
            viewDetails();
            expect(document.activeElement).toBe(messageAction);
        });

        it.each([
            ['goes after its time', 'onAutoClose'],
            ['is closed', 'onDismiss'],
            ['was used', 'action'],
        ] as const)('is left alone after the message %s', async (_, exit) => {
            await render(late(error));
            if (exit === 'action') {
                messageAction.focus();
                viewDetails();
                previous.focus();
            } else {
                options()[exit]();
            }
            focusPrevious(true);
            expect(mocks.toast.dismiss).not.toHaveBeenCalled();
            // The button of a message on its way out does nothing
            previous.focus();
            viewDetails();
            expect(document.activeElement).toBe(previous);
        });
    });

    // The message comes at the bottom of the screen, over whatever is there
    describe('a control with the focus where the message comes', () => {
        let message: HTMLElement;
        const box = (top: number, left: number, height: number) =>
            ({ top, bottom: top + height, left, right: left + 300 }) as DOMRect;
        /** How far the message rises while it is the only one on screen. */
        const lift = () => message.style.getPropertyValue('--late-notice-lift');

        /** Puts a 100px high, 300px wide message 20px above the bottom of the screen, 680px from the left. */
        const enter = async () => {
            await render(late(error));
            const list = document.querySelector('ol')!;
            list.getBoundingClientRect = () => box(window.innerHeight - 20, 680, 0);
            message = document.querySelector('li')!;
            message.className = 'setup-checklist-late-notice';
            message.style.setProperty('--gap', '8px');
            for (const [name, value] of Object.entries({
                offsetParent: list,
                offsetTop: -100,
                offsetLeft: 0,
                offsetHeight: 100,
                offsetWidth: 300,
            })) {
                Object.defineProperty(message, name, { value, configurable: true });
            }
            const content = document.createElement('div');
            message.append(content);
            const description = mocks.toast.error.mock.calls[0][1].description;
            const contentRoot = createRoot(content);
            await act(async () => contentRoot.render(description));
            await act(async () => contentRoot.unmount());
        };

        it('comes above the control that it would cover', async () => {
            // The message spans 120px to 20px above the bottom of the screen; the control 68px to 28px
            previous.getBoundingClientRect = () => box(window.innerHeight - 68, 700, 40);
            previous.focus();
            await enter();
            // Its bottom rises from 20px to 8px above the control
            expect(lift()).toBe(`${68 - 20 + 8}px`);
            expect(document.activeElement).toBe(previous);
        });

        it.each([
            ['beside it', () => box(window.innerHeight - 68, 100, 40)],
            ['too high to go above', () => box(50, 700, window.innerHeight)],
        ])('keeps its place for a control %s', async (_, place) => {
            previous.getBoundingClientRect = place;
            previous.focus();
            await enter();
            expect(lift()).toBe('');
        });

        it('keeps its place without a focused control', async () => {
            await enter();
            expect(lift()).toBe('');
        });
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
        ['the card opens above the widgets', { ...late(error), isLate: false, visible: true }],
        ['the person may no longer read the settings', { ...late(error), isLate: false, visible: false }],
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
