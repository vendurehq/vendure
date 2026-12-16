import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterContextProvider,
} from '@tanstack/react-router';
import { screen, within } from '@testing-library/dom';
import { print } from 'graphql';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreMarketsTable } from './store-markets-table.js';
import { StoreSalesChannelsTable } from './store-sales-channels-table.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, permissions } = vi.hoisted(() => ({ query: vi.fn(), permissions: new Set<string>() }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query } }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: 'STORE', storeId: '7' } }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: true,
        hasPermissions: (names: string[]) => names.some(name => permissions.has(name)),
    }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const de = { id: '1', code: 'DE' };
const at = { id: '2', code: 'AT' };
const germany = { name: 'Germany' };
const austria = { name: 'Austria' };
const market = {
    ...de,
    countries: [germany, austria],
    currencyCode: 'EUR',
    pricesIncludeTax: true,
    taxCountryCode: 'DE',
    defaultTaxZone: { name: 'Europe' },
    defaultShippingZone: { id: '1' },
};
const web = { id: '3', code: 'Web', defaultMarket: de, allowedMarkets: [], assortment: 'ALL_EXCEPT' };
const store = { defaultSalesChannel: { id: web.id } };
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

// OSS-1999 — a country on a Market does not tell us which price a storefront will show.
describe('Store Market and channel settings', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        permissions.clear();
        permissions.add('ReadSettings');
        query.mockReset();
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render() {
        const parent = createRootRoute();
        const route = createRoute({ getParentRoute: () => parent, path: 'stores/$id' });
        const router = createRouter({
            routeTree: parent.addChildren([route]),
            history: createMemoryHistory({ initialEntries: ['/stores/7'] }),
        });
        await router.load();
        await act(async () => {
            root.render(
                <RouterContextProvider router={router}>
                    <QueryClientProvider client={client}>
                        <I18nProvider i18n={i18n}>
                            <StoreMarketsTable storeId="7" defaultMarketId={de.id} variantId="42" />
                            <StoreSalesChannelsTable storeId="7" defaultMarket={de} variantId="42" />
                        </I18nProvider>
                    </QueryClientProvider>
                </RouterContextProvider>,
            );
        });
        await flush();
    }

    it('shows combined country coverage, the actual channel default and an unverified storefront', async () => {
        permissions.add('CreateMarket');
        query.mockResolvedValue({
            store,
            markets: { items: [market], totalItems: 1 },
            salesChannels: { items: [web], totalItems: 1 },
        });
        await render();
        const markets = within(screen.getByTestId('store-markets'));
        expect(markets.getByText('Germany, Austria')).toBeTruthy();
        expect(markets.getByText('Europe')).toBeTruthy();
        expect(markets.getByText('Web')).toBeTruthy();
        const add = markets.getByRole('link', { name: 'Add market' });
        expect(add.getAttribute('href')).toBe('/markets/new?storeId=7&variantId=42');
        expect(markets.getByRole('link', { name: 'DE' }).getAttribute('href')).toBe('/markets/1?variantId=42');
        const channels = within(screen.getByTestId('store-sales-channels'));
        expect(channels.getByText('All markets')).toBeTruthy();
        expect(channels.getByText('DE')).toBeTruthy();
        expect(channels.getByText('Storefront unverified')).toBeTruthy();
        expect(query).toHaveBeenCalledTimes(2);
        for (const [document] of query.mock.calls) {
            expect(print(document)).not.toContain('token');
        }
    });

    it('waits for all channel pages before claiming a Market has no channel', async () => {
        const pos = { ...web, id: '4', code: 'Till', allowedMarkets: [de] };
        query.mockImplementation((_document, { options }) => ({
            store,
            markets: {
                items: [{ ...market, countries: [germany] }, { ...market, ...at, countries: [austria] }],
                totalItems: 2,
            },
            salesChannels: { items: [options.skip ? pos : { ...web, allowedMarkets: [de] }], totalItems: 2 },
        }));
        await render();
        expect(screen.getByText('Austria')).toBeTruthy();
        expect(screen.queryByText('No channel allows this Market')).toBeNull();
        await act(async () => screen.getByRole('button', { name: 'Load more' }).click());
        await flush();
        expect(screen.getByText('No channel allows this Market').closest('tr')?.textContent).toContain('Austria');
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('preserves Market access without making a forbidden channel request or offering edits', async () => {
        permissions.clear();
        permissions.add('ReadMarket');
        query.mockResolvedValue({ markets: { items: [{ ...market, countries: [] }], totalItems: 1 } });
        await render();
        expect(screen.getByText('All countries')).toBeTruthy();
        expect(screen.getByText('Connections unavailable')).toBeTruthy();
        expect(screen.getByText(/Ask a Store administrator to create a separate Market/)).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Add market' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Check for missing prices' })).toBeNull();
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('uses the single Store readiness report on request and treats failed checks as unknown', async () => {
        query.mockResolvedValue({
            store,
            markets: { items: [market], totalItems: 1 },
            salesChannels: { items: [], totalItems: 0 },
        });
        await render();
        const check = screen.getByRole('button', { name: 'Check for missing prices' });
        const message = '2 variants in the AT Market have no EUR price.';
        query.mockResolvedValueOnce({ storeReadiness: { findings: [{ code: 'store.market.missing-prices', message }] } });
        await act(async () => check.click());
        await flush();
        expect(query).toHaveBeenLastCalledWith(expect.anything(), { storeIds: ['7'] });
        expect(screen.getByText(message)).toBeTruthy();
        query.mockResolvedValueOnce({ storeReadiness: { findings: [{ code: 'store.check.failed' }] } });
        await act(async () => check.click());
        await flush();
        expect(screen.getByText('Could not check price coverage')).toBeTruthy();
        expect(screen.queryByText(/No missing public prices/)).toBeNull();
    });
});
