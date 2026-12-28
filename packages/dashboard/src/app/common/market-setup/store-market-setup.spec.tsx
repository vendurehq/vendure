import type { DashboardScope } from '@/vdb/utils/scope.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    defaultParseSearch,
    RouterContextProvider,
} from '@tanstack/react-router';
import { screen, within } from '@testing-library/dom';
import { print } from 'graphql';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreMarketsTable } from '../../routes/_authenticated/_stores/components/store-markets-table.js';
import { StoreSalesChannelsTable } from '../../routes/_authenticated/_stores/components/store-sales-channels-table.js';

import { StorePriceCoverage } from './store-market-setup.js';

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

    async function render(dashboardScope: DashboardScope = { kind: 'STORE', storeId: '7' }) {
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
                            <StoreMarketsTable
                                storeId="7"
                                defaultMarket={{ ...de, currencyCode: 'EUR' }}
                                variantId="42"
                                dashboardScope={dashboardScope}
                            />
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
        permissions.add('ReadProduct');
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
        const add = markets.getByRole<HTMLAnchorElement>('link', { name: 'Add Market' });
        expect(add.pathname).toBe('/markets/new');
        expect(defaultParseSearch(add.search)).toEqual({ store: '7', variantId: '42' });
        const open = markets.getByRole<HTMLAnchorElement>('link', { name: 'DE' });
        expect(open.pathname).toBe('/markets/1');
        // OSS-2005 — the Market page works in the Store's scope, whatever the Dashboard's
        expect(defaultParseSearch(open.search)).toEqual({ variantId: '42', store: '7' });
        expect(screen.getByRole('link', { name: 'Return to variant' }).getAttribute('href')).toBe(
            '/product-variants/42',
        );
        const channels = within(screen.getByTestId('store-sales-channels'));
        const openChannel = channels.getByRole<HTMLAnchorElement>('link', { name: 'Web' });
        expect(openChannel.pathname).toBe('/sales-channels/3');
        expect(defaultParseSearch(openChannel.search)).toEqual({ variantId: '42', store: '7' });
        expect(channels.getByText('All Markets')).toBeTruthy();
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
                items: [
                    { ...market, countries: [germany] },
                    { ...market, ...at, countries: [austria] },
                ],
                totalItems: 2,
            },
            salesChannels: { items: [options.skip ? pos : { ...web, allowedMarkets: [de] }], totalItems: 2 },
        }));
        await render();
        expect(screen.getByText('Austria')).toBeTruthy();
        expect(screen.queryByText('No channel allows this Market')).toBeNull();
        await act(async () => screen.getByRole('button', { name: 'Load more' }).click());
        await flush();
        expect(screen.getByText('No channel allows this Market').closest('tr')?.textContent).toContain(
            'Austria',
        );
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('shows a channel default that differs from the Store default and keeps the storefront unverified', async () => {
        query.mockResolvedValue({
            store,
            markets: {
                items: [
                    { ...market, countries: [germany] },
                    { ...market, ...at, countries: [austria] },
                ],
                totalItems: 2,
            },
            salesChannels: { items: [{ ...web, defaultMarket: at }], totalItems: 1 },
        });
        await render();
        const channels = within(screen.getByTestId('store-sales-channels'));
        expect(channels.getByText('AT')).toBeTruthy();
        expect(channels.queryByText('DE')).toBeNull();
        expect(channels.getByText('Storefront unverified')).toBeTruthy();
    });

    it('keeps coverage unknown on a failed channel request and retries without reloading Markets', async () => {
        let offline = true;
        query.mockImplementation(document => {
            if (offline && print(document).includes('salesChannels(')) {
                throw new Error('Offline');
            }
            return {
                store,
                markets: { items: [market], totalItems: 1 },
                salesChannels: { items: [web], totalItems: 1 },
            };
        });
        await render();
        const markets = within(screen.getByTestId('store-markets'));
        expect(markets.getByText('Connections unavailable')).toBeTruthy();
        expect(markets.queryByText('No channel allows this Market')).toBeNull();
        expect(screen.getByText('Could not load Sales Channels')).toBeTruthy();
        offline = false;
        await act(async () => screen.getByRole('button', { name: 'Try again' }).click());
        await flush();
        expect(markets.getByText('Web')).toBeTruthy();
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('links the default Market when its row is on a page that is not loaded', async () => {
        query.mockResolvedValue({
            markets: { items: [{ ...market, ...at }], totalItems: 30 },
            salesChannels: { items: [web], totalItems: 1 },
        });
        await render();
        const markets = within(screen.getByTestId('store-markets'));
        const link = markets.getByRole<HTMLAnchorElement>('link', { name: 'DE' });
        expect(link.closest('p')?.textContent).toBe('Default Market: DE (EUR)');
        expect(link.pathname).toBe('/markets/1');
        expect(defaultParseSearch(link.search)).toEqual({ variantId: '42', store: '7' });
    });

    it('names the default Market without a link for someone who cannot read the Markets', async () => {
        permissions.clear();
        await render();
        const markets = within(screen.getByTestId('store-markets'));
        expect(markets.getByText('DE').closest('p')?.textContent).toBe('Default Market: DE (EUR)');
        expect(markets.queryByRole('link', { name: 'DE' })).toBeNull();
    });

    it('preserves Market access without making a forbidden channel request or offering edits', async () => {
        permissions.clear();
        permissions.add('ReadMarket');
        query.mockResolvedValue({ markets: { items: [{ ...market, countries: [] }], totalItems: 1 } });
        await render();
        expect(screen.getByText('All countries')).toBeTruthy();
        expect(screen.getByText('Connections unavailable')).toBeTruthy();
        expect(screen.getByText(/Ask a Store administrator to create a separate Market/)).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Add Market' })).toBeNull();
        expect(screen.queryByRole('link', { name: 'Return to variant' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Check for missing prices' })).toBeNull();
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('shows a Seller-only gap and clears it when the permission or selected Store changes', async () => {
        async function renderPrices(storeId: string) {
            await act(async () => {
                root.render(
                    <QueryClientProvider client={client}>
                        <I18nProvider i18n={i18n}>
                            <StorePriceCoverage storeId={storeId} dashboardScope={{ kind: 'GLOBAL' }} />
                        </I18nProvider>
                    </QueryClientProvider>,
                );
            });
        }
        const message = '2 approved listings have no EUR price in the seller’s price lists.';
        query.mockResolvedValue({
            storeReadiness: { findings: [{ code: 'store.seller-listings-missing-prices', message }] },
        });
        await renderPrices('7');
        expect(query).not.toHaveBeenCalled();
        async function check() {
            await act(async () => screen.getByRole('button', { name: 'Check for missing prices' }).click());
            await flush();
            expect(screen.getByText('Seller offers')).toBeTruthy();
            // The English server message keeps its own direction in a right-to-left UI
            expect(screen.getByText(message).getAttribute('dir')).toBe('auto');
            expect(screen.queryByText('Store prices')).toBeNull();
            expect(screen.queryByText(/No missing prices/)).toBeNull();
        }
        await check();
        permissions.clear();
        await renderPrices('7');
        expect(screen.queryByText(message)).toBeNull();
        permissions.add('ReadSettings');
        await renderPrices('7');
        expect(screen.queryByText(message)).toBeNull();
        await check();
        await renderPrices('8');
        expect(screen.queryByText(message)).toBeNull();
        expect(query).toHaveBeenCalledTimes(2);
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
        query.mockResolvedValueOnce({
            storeReadiness: { findings: [{ code: 'store.market.missing-prices', message }] },
        });
        await act(async () => check.click());
        await flush();
        expect(query).toHaveBeenLastCalledWith(expect.anything(), { storeIds: ['7'] });
        expect(screen.getByText(message)).toBeTruthy();
        query.mockResolvedValueOnce({ storeReadiness: { findings: [{ code: 'store.check.failed' }] } });
        await act(async () => check.click());
        await flush();
        expect(screen.getByText('Could not check price coverage')).toBeTruthy();
        expect(screen.queryByText(/No missing prices/)).toBeNull();
    });

    // OSS-2002 — a price gap opens the exact variants that miss the Market's price, and leads back here
    it("links a Market's price gap to its variants when the person may read the catalog", async () => {
        query.mockResolvedValue({
            store,
            markets: { items: [market], totalItems: 1 },
            salesChannels: { items: [], totalItems: 0 },
        });
        await render();
        const message = '2 variants in the AT Market have no EUR price.';
        const gap = { code: 'store.market.missing-prices', message, missingPrices: { marketId: at.id } };
        query.mockResolvedValue({ storeReadiness: { findings: [gap] } });
        await act(async () => screen.getByRole('button', { name: 'Check for missing prices' }).click());
        await flush();
        expect(screen.getByText(message)).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Show variants' })).toBeNull();

        permissions.add('ReadProduct');
        await render();
        await act(async () => screen.getByRole('button', { name: 'Check for missing prices' }).click());
        await flush();
        const link = screen.getByRole('link', { name: 'Show variants' });
        expect(link.getAttribute('href')).toBe('/markets/2/missing-prices?from=store');
    });

    // OSS-2005 — the price lists and missing prices pages work in the Dashboard's scope, which can
    // be another Store than the one the page shows
    it("hides the price pages' links while the Dashboard works in another Store", async () => {
        permissions.add('ReadProduct');
        permissions.add('ReadPriceList');
        query.mockResolvedValue({
            store,
            markets: { items: [market], totalItems: 1 },
            salesChannels: { items: [], totalItems: 0 },
        });
        await render();
        expect(screen.getByRole('link', { name: 'Price lists' })).toBeTruthy();

        await render({ kind: 'STORE', storeId: '1' });
        const message = '2 variants in the AT Market have no EUR price.';
        const gap = { code: 'store.market.missing-prices', message, missingPrices: { marketId: at.id } };
        query.mockResolvedValue({ storeReadiness: { findings: [gap] } });
        await act(async () => screen.getByRole('button', { name: 'Check for missing prices' }).click());
        await flush();
        expect(screen.getByText(message)).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Show variants' })).toBeNull();
        expect(screen.queryByRole('link', { name: 'Price lists' })).toBeNull();
    });
});
