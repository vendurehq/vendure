import { setupI18n } from '@lingui/core';
import { generateMessageId } from '@lingui/message-utils/generateMessageId';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useTransitionOrderToState } from './use-transition-order-to-state.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: vi.fn(async () => ({ order: { history: { items: [] } } })),
        mutate: vi.fn(() => async () => ({})),
    },
}));

function Harness() {
    const { ManuallySelectNextState, selectNextState } = useTransitionOrderToState('1');
    return (
        <>
            <button id="open" onClick={() => selectNextState({})} />
            <ManuallySelectNextState availableStates={['Shipped']} />
        </>
    );
}

describe('useTransitionOrderToState', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('translates the state select placeholder', async () => {
        const i18n = setupI18n();
        i18n.loadAndActivate({
            locale: 'de',
            messages: { [generateMessageId('Select a state')]: 'Status auswählen' },
        });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <I18nProvider i18n={i18n}>
                        <Harness />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await act(async () => {
            document.getElementById('open')?.click();
        });

        expect(document.body.textContent).toContain('Status auswählen');

        await act(async () => {
            root.unmount();
        });
    });
});
