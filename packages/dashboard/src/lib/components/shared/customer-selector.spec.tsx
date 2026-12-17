import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const apiQuery = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: apiQuery, mutate: vi.fn(), uploadWithProgress: vi.fn() },
    WITHOUT_SCOPE_HEADERS: { 'x-vendure-dashboard-without-scope': '1' },
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => ({ requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' }),
}));

import { CustomerSelector } from './customer-selector.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

// OSS-2005 — a draft order in a Store lists the customers of that Store, and not of the Dashboard's
it("searches the customers in the page's scope", async () => {
    apiQuery.mockResolvedValue({ customers: { items: [], totalItems: 0 } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(window.document.createElement('div'));

    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <CustomerSelector onSelect={vi.fn()} />
                </QueryClientProvider>
            </I18nProvider>,
        ),
    );
    act(() => root.unmount());

    expect(apiQuery).toHaveBeenCalledWith(expect.anything(), expect.anything(), { 'vendure-store': '2' });
    const [query] = queryClient.getQueryCache().findAll({ queryKey: ['customers'] });
    expect(query.queryKey).toEqual(['customers', '', 'local-scope:STORE:2::']);
});
