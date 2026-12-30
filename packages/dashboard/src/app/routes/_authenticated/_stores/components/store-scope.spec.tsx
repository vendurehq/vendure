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
import { screen } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    scopes: undefined as unknown,
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: mocks.query },
    WITHOUT_SCOPE_HEADERS: { 'x-vendure-dashboard-without-scope': '1' },
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({ scopes: mocks.scopes, isAuthenticated: true }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({
        permissions: [
            'ReadSettings',
            'CreateSettings',
            'UpdateSettings',
            'DeleteSettings',
            'ReadMarket',
            'ReadSalesChannel',
            'ReadPriceList',
            'ReadCatalog',
        ].map(name => ({ name, scopes: ['GLOBAL', 'STORE'] })),
    }),
}));

import { ScopeContext, type ScopeContextValue } from '@/vdb/providers/scope-provider.js';
import { getScopeCoverage, type DashboardScope } from '@/vdb/utils/scope.js';

import { storeMarketsQuery } from '../stores.graphql.js';

import { StoreMarketsTable } from './store-markets-table.js';
import { StoreScope } from './store-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { storeHeaderKey } = uiConfig.api;
const STORE_READER = ['ReadSettings', 'ReadMarket', 'ReadSalesChannel', 'ReadPriceList', 'ReadCatalog'];
/** An administrator of Stores 1 and 2, without a global role assignment. */
const twoStoreAdmin = {
    global: [],
    stores: [
        { storeId: '1', permissions: STORE_READER },
        { storeId: '2', permissions: STORE_READER },
    ],
    sellers: [],
};
const FULL_SETTINGS = ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'];
const superadmin = { global: [...FULL_SETTINGS, 'ReadPriceList', 'ReadCatalog'], stores: [], sellers: [] };

const market = (code: string) => ({
    id: code,
    code,
    currencyCode: 'EUR',
    defaultLanguageCode: 'en',
    availableLanguageCodes: ['en'],
    pricesIncludeTax: false,
    taxCountryCode: null,
    countries: [],
    defaultTaxZone: { id: '1', name: 'Europe' },
    defaultShippingZone: { id: '1' },
});
const store = (id: string) => ({
    id,
    code: `store-${id}`,
    defaultLanguageCode: 'en',
    trackInventory: true,
    outOfStockThreshold: 0,
    defaultMarket: market(`default-${id}`),
});
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

/** The calls for the Markets of the Store page, with the Store of their header. */
const marketCalls = () =>
    mocks.query.mock.calls
        .filter(([document]) => document === storeMarketsQuery)
        .map(([, variables, headers]) => ({ storeId: variables.storeId, header: headers?.[storeHeaderKey] }));

// OSS-2005 — the Store page reads the Markets of the Store it shows, in the scope that its Markets
// page works in, also while the Dashboard works in another Store
describe('StoreScope', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        mocks.scopes = twoStoreAdmin;
        // The server answers in the Store of the request's header
        mocks.query.mockReset().mockImplementation(async (document, _variables, headers) => {
            const storeId = headers?.[storeHeaderKey];
            if (document === storeMarketsQuery) {
                return { markets: { items: [market(`market-of-${storeId ?? 'global'}`)], totalItems: 1 } };
            }
            return {
                activeScope: {
                    isGlobal: !storeId,
                    store: storeId ? store(storeId) : null,
                    market: null,
                    seller: null,
                },
                store: { defaultSalesChannel: { id: 'none' } },
                salesChannels: { items: [], totalItems: 0 },
            };
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render(storeIds: string[], dashboardScope: DashboardScope) {
        const outer: ScopeContextValue = {
            scope: dashboardScope,
            store: dashboardScope.kind === 'STORE' ? store(dashboardScope.storeId!) : undefined,
            market: undefined,
            seller: undefined,
            isGlobal: dashboardScope.kind === 'GLOBAL',
            canUseGlobal: getScopeCoverage(mocks.scopes as typeof twoStoreAdmin).global,
            coverage: getScopeCoverage(mocks.scopes as typeof twoStoreAdmin),
            setScope: vi.fn(),
            setMarket: vi.fn(),
            stores: {} as ScopeContextValue['stores'],
            sellers: {} as ScopeContextValue['sellers'],
            isLoading: false,
            refresh: vi.fn(),
        };
        const parent = createRootRoute();
        const route = createRoute({ getParentRoute: () => parent, path: 'stores/$id' });
        const router = createRouter({
            routeTree: parent.addChildren([route]),
            history: createMemoryHistory({ initialEntries: [`/stores/${storeIds[0]}`] }),
        });
        await router.load();
        const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
        await act(async () =>
            root.render(
                <RouterContextProvider router={router}>
                    <QueryClientProvider client={client}>
                        <I18nProvider i18n={i18n}>
                            <ScopeContext.Provider value={outer}>
                                {storeIds.map(storeId => (
                                    <StoreScope key={storeId} storeId={storeId} record="Market">
                                        <StoreMarketsTable
                                            storeId={storeId}
                                            defaultMarket={{ id: 'none', code: 'none', currencyCode: 'EUR' }}
                                            dashboardScope={dashboardScope}
                                        />
                                    </StoreScope>
                                ))}
                            </ScopeContext.Provider>
                        </I18nProvider>
                    </QueryClientProvider>
                </RouterContextProvider>,
            ),
        );
        await flush();
        await flush();
    }

    it('reads the Markets of a Store which an administrator of several Stores covers in that Store', async () => {
        await render(['2'], { kind: 'STORE', storeId: '1' });
        expect(marketCalls()).toEqual([{ storeId: '2', header: '2' }]);
        expect(screen.getByText('market-of-2')).toBeTruthy();
        // The Market page reads the Market in the Store of the page
        expect(screen.getByRole('link', { name: 'market-of-2' }).getAttribute('href')).toContain('store=');
        // The price lists page works in the Dashboard's Store
        expect(screen.queryByRole('link', { name: 'Price lists' })).toBeNull();
    });

    it('keeps one cache entry for the Markets of each Store', async () => {
        await render(['1', '2'], { kind: 'STORE', storeId: '1' });
        expect(marketCalls()).toEqual([
            { storeId: '1', header: '1' },
            { storeId: '2', header: '2' },
        ]);
        const keys = client
            .getQueryCache()
            .findAll({ queryKey: ['storePageMarkets'] })
            .map(query => query.queryKey[1]);
        expect(keys.sort()).toEqual(['1', '2']);
        expect(screen.getByText('market-of-1')).toBeTruthy();
        expect(screen.getByText('market-of-2')).toBeTruthy();
        expect(screen.getAllByRole('link', { name: 'Price lists' })).toHaveLength(1);
    });

    it("leaves a Store which the role assignments don't cover in the Dashboard's scope, without reading it", async () => {
        await render(['3'], { kind: 'STORE', storeId: '1' });
        expect(marketCalls()).toEqual([]);
        expect(
            screen.getByText('Ask a Store administrator to review country coverage and pricing.'),
        ).toBeTruthy();
    });

    it('reads the Markets of an administrator with every settings permission globally in the global scope', async () => {
        mocks.scopes = superadmin;
        await render(['2'], { kind: 'STORE', storeId: '1' });
        expect(marketCalls()).toEqual([{ storeId: '2', header: undefined }]);
        expect(screen.getByText('market-of-global')).toBeTruthy();
    });
});
