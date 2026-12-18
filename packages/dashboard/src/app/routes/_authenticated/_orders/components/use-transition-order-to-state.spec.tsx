import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ManuallySelectNextState, useTransitionOrderToState } from './use-transition-order-to-state.js';

const mocks = vi.hoisted(() => ({ transition: vi.fn() }));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: () => Promise.resolve({ order: { history: { items: [] } } }),
        mutate: () => mocks.transition,
    },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const queryClient = new QueryClient();

// jsdom has no `CSS.escape`, which the Select calls to place its popup.
vi.stubGlobal('CSS', { escape: (value: string) => value });

// Renders the dialog the way the order modify page does. `revision` stands for any change
// that renders the page again, such as a refetch of the order.
function OrderPage({ revision }: { revision: number }) {
    const { selectNextState, nextStateDialogProps, transitionToState } = useTransitionOrderToState('1');
    return (
        <>
            <button type="button" data-testid="open" onClick={() => selectNextState({})}>
                {revision}
            </button>
            <button
                type="button"
                onClick={async () => {
                    const initialError = await transitionToState('PaymentSettled');
                    if (initialError) selectNextState({ initialError });
                }}
            >
                Restore state
            </button>
            <ManuallySelectNextState
                {...nextStateDialogProps}
                availableStates={['PaymentSettled', 'Shipped']}
            />
        </>
    );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
    vi.restoreAllMocks();
});

async function renderPage(revision = 0) {
    await act(async () => {
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <OrderPage revision={revision} />
                </QueryClientProvider>
            </I18nProvider>,
        );
    });
}

async function click(selector: string, text?: string) {
    const element = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
        candidate => !text || candidate.textContent === text,
    );
    expect(element, `${selector} ${text ?? ''}`).toBeDefined();
    await act(async () => {
        // A Select option only takes a click that started with a pointer down on it.
        element!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        element!.click();
        await new Promise(resolve => setTimeout(resolve, 0));
    });
}

async function pickState(state: string) {
    await click('[role="combobox"]');
    await click('[role="option"]', state);
}

const selectTrigger = () => document.querySelector('[role="combobox"]');
const dialog = () => document.querySelector('[role="dialog"]');

describe('ManuallySelectNextState', () => {
    beforeEach(async () => {
        await renderPage();
        await click('[data-testid="open"]');
    });

    // OSS-1768 — the Select must be controlled from its first render.
    it('logs no console error when a state is picked', async () => {
        const consoleError = vi.spyOn(console, 'error');

        await pickState('Shipped');

        expect(consoleError).not.toHaveBeenCalled();
        expect(selectTrigger()?.textContent).toContain('Shipped');
    });

    // OSS-1806 — the dialog was a new component on each render of the page.
    it('keeps the picked state when the page renders again', async () => {
        await pickState('Shipped');
        const openDialog = dialog();

        await renderPage(1);

        expect(dialog()).toBe(openDialog);
        expect(selectTrigger()?.textContent).toContain('Shipped');
    });

    it('shows the error of a transition that answers after the page renders again', async () => {
        let answer!: (result: unknown) => void;
        mocks.transition.mockReturnValue(new Promise(resolve => (answer = resolve)));
        await pickState('Shipped');
        await click('button', 'Transition to selected state');

        await renderPage(1);
        await act(async () => {
            answer({
                transitionOrderToState: {
                    __typename: 'OrderStateTransitionError',
                    transitionError: 'Not allowed',
                },
            });
            await new Promise(resolve => setTimeout(resolve, 0));
        });

        expect(dialog()?.textContent).toContain('Not allowed');
    });

    // OSS-1815
    it('shows a failed request in the dialog and lets the user retry', async () => {
        await click('[data-slot="dialog-close"]');
        mocks.transition.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await click('button', 'Restore state');

        expect(dialog()?.textContent).toContain('Failed to fetch');
        await pickState('PaymentSettled');
        mocks.transition.mockRejectedValueOnce(new Error('Connection lost'));
        await click('button', 'Transition to selected state');
        expect(dialog()?.textContent).toContain('Connection lost');

        mocks.transition.mockResolvedValueOnce({ transitionOrderToState: { __typename: 'Order' } });
        await click('button', 'Transition to selected state');
        expect(dialog()).toBeNull();
    });

    it('has no state picked when it opens again', async () => {
        await pickState('Shipped');

        await click('[data-slot="dialog-close"]');
        await click('[data-testid="open"]');

        expect(selectTrigger()?.textContent).toContain('Select a state');
    });
});

// OSS-1815 — a request that fails, rather than answering with an OrderStateTransitionError,
// must still be reported to the user instead of rejecting unhandled.
describe('a failed transition request', () => {
    let hook!: ReturnType<typeof useTransitionOrderToState>;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);

    function HookProbe() {
        hook = useTransitionOrderToState('1');
        return null;
    }

    beforeEach(() => {
        unhandled.length = 0;
        process.on('unhandledRejection', onUnhandled);
    });

    afterEach(() => {
        process.off('unhandledRejection', onUnhandled);
    });

    it('returns the request error from transitionToState', async () => {
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <HookProbe />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
        mocks.transition.mockRejectedValueOnce(new TypeError('Failed to fetch'));

        let result: string | undefined;
        await act(async () => {
            result = await hook.transitionToState('PaymentSettled');
        });

        expect(result).toContain('Failed to fetch');
    });

    it('shows the request error in the dialog without an unhandled rejection', async () => {
        await renderPage();
        await click('[data-testid="open"]');
        await pickState('PaymentSettled');
        mocks.transition.mockRejectedValueOnce(new Error('Connection lost'));

        await click('button', 'Transition to selected state');
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));

        expect(dialog()?.textContent).toContain('Connection lost');
        expect(unhandled).toEqual([]);
    });

    it('shows a fallback message for a failed request with no message', async () => {
        await renderPage();
        await click('[data-testid="open"]');
        await pickState('PaymentSettled');
        mocks.transition.mockRejectedValueOnce(new Error(''));

        await click('button', 'Transition to selected state');
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));

        expect(dialog()?.textContent).toContain('Failed to transition order to state');
    });
});
