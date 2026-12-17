import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    localScope: { requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' },
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));

import { CustomerGroupSelector } from './customer-group-selector.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

// OSS-2005 — customer groups are in a customer pool, so a customer page in its own Store lists
// the groups of that Store's pool
describe('CustomerGroupSelector', () => {
    it("lists the customer groups with the page's headers, under a key of the page's scope", async () => {
        mocks.query.mockResolvedValue({ customerGroups: { items: [], totalItems: 0 } });
        const client = new QueryClient();
        const root = createRoot(document.createElement('div'));
        act(() =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <CustomerGroupSelector onSelect={vi.fn()} />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

        expect(mocks.query).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
            'vendure-store': '2',
        });
        expect(
            client
                .getQueryCache()
                .findAll()
                .map(query => query.queryKey),
        ).toEqual([['customerGroups', 'list', 'local-scope:STORE:2::']]);
        act(() => root.unmount());
    });
});
