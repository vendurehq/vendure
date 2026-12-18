import { I18n, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { onTestFinished } from 'vitest';

// Shared by the specs of the permissions panel and the permissions display.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const defaultI18n = setupI18n({ locale: 'en', messages: { en: {} } });

/** Mounts the element with the providers it needs and unmounts it when the test finishes. */
export function renderWithProviders(element: ReactNode, i18n: I18n = defaultI18n) {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
    });
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={new QueryClient()}>{element}</QueryClientProvider>
            </I18nProvider>,
        ),
    );
    return container;
}
