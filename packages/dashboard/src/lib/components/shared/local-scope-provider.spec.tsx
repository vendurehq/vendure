import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DashboardScope } from '../../utils/scope.js';

const apiQueryMock = vi.hoisted(() => vi.fn());
const useAuthMock = vi.hoisted(() => vi.fn());
const withoutScopeHeaders = vi.hoisted(() => ({ 'x-vendure-dashboard-without-scope': '1' }));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: apiQueryMock },
    WITHOUT_SCOPE_HEADERS: withoutScopeHeaders,
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: useAuthMock }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ permissions: [{ name: 'ReadOrder', scopes: ['GLOBAL', 'STORE'] }] }),
}));

import { useLocalScope } from '../../hooks/use-local-scope.js';
import { usePermissions } from '../../hooks/use-permissions.js';
import { useScope } from '../../hooks/use-scope.js';
import { ScopeContext, ScopeContextValue } from '../../providers/scope-provider.js';
import { getScopeCoverage } from '../../utils/scope.js';

import { getLocalScopeRequest, LocalScopeContextValue, LocalScopeProvider } from './local-scope-provider.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { storeHeaderKey, marketCodeKey } = uiConfig.api;

const market = (code: string) => ({
    id: code,
    code,
    currencyCode: code === 'ch' ? 'CHF' : 'EUR',
    defaultLanguageCode: 'en',
    availableLanguageCodes: ['en'],
    pricesIncludeTax: false,
    defaultTaxZone: { id: '1' },
});
const store = (id: string) => ({
    id,
    code: `store-${id}`,
    defaultLanguageCode: 'en',
    trackInventory: true,
    outOfStockThreshold: 0,
    defaultMarket: market(`default-${id}`),
});

/** Store 1 may read Orders, Store 2 may not. Neither is global. */
const twoStoreAdmin = {
    global: [],
    stores: [
        { storeId: '1', permissions: ['ReadOrder'] },
        { storeId: '2', permissions: ['ReadProduct'] },
    ],
    sellers: [],
};

interface Seen {
    scope: ScopeContextValue;
    local: LocalScopeContextValue | undefined;
    canReadOrder: boolean;
}

function Probe({ onRender }: Readonly<{ onRender: (seen: Seen) => void }>) {
    const scope = useScope();
    const local = useLocalScope();
    const { hasPermissions } = usePermissions();
    onRender({ scope, local, canReadOrder: hasPermissions(['ReadOrder']) });
    return null;
}

describe('LocalScopeProvider', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let outer: ScopeContextValue;
    let seen: Seen | undefined;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        seen = undefined;
        useAuthMock.mockReturnValue({ scopes: twoStoreAdmin, isAuthenticated: true });
        outer = {
            scope: { kind: 'STORE', storeId: '2' },
            store: store('2'),
            market: market('default-2'),
            seller: undefined,
            isGlobal: false,
            canUseGlobal: false,
            coverage: getScopeCoverage(twoStoreAdmin),
            setScope: vi.fn(),
            setMarket: vi.fn(),
            stores: {} as ScopeContextValue['stores'],
            sellers: {} as ScopeContextValue['sellers'],
            isLoading: false,
            refresh: vi.fn(),
        };
        // The server answers in the scope of the request's Store and Market headers
        apiQueryMock.mockReset().mockImplementation(async (_document, _variables, headers) => {
            const storeId = headers?.[storeHeaderKey];
            const marketCode = headers?.[marketCodeKey];
            return {
                activeScope: {
                    isGlobal: !storeId,
                    store: storeId ? store(storeId) : null,
                    market: marketCode ? market(marketCode) : null,
                    seller: null,
                },
            };
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function render(props: {
        scope: DashboardScope | undefined;
        onScopeChange?: (s: DashboardScope) => void;
    }) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <ScopeContext.Provider value={outer}>
                        <LocalScopeProvider {...props}>
                            <Probe onRender={s => (seen = s)} />
                        </LocalScopeProvider>
                    </ScopeContext.Provider>
                </QueryClientProvider>,
            );
        });
        // The page's scope query answers after the first render
        await act(() => vi.waitFor(() => expect(seen?.scope.isLoading).toBe(false)));
    }

    it("keeps the Dashboard's scope without a page scope", async () => {
        await render({ scope: undefined });

        expect(seen?.local).toBeUndefined();
        expect(seen?.scope).toBe(outer);
        expect(apiQueryMock).not.toHaveBeenCalled();
    });

    it("gives the page its Store and Market, sent in the page's headers", async () => {
        await render({ scope: { kind: 'STORE', storeId: '1', marketCode: 'ch' } });

        expect(apiQueryMock).toHaveBeenCalledWith(
            expect.anything(),
            {},
            {
                [storeHeaderKey]: '1',
                [marketCodeKey]: 'ch',
            },
        );
        expect(seen?.local).toEqual({
            scope: { kind: 'STORE', storeId: '1', marketCode: 'ch' },
            isCovered: true,
            requestHeaders: { [storeHeaderKey]: '1', [marketCodeKey]: 'ch' },
            queryKey: 'local-scope:STORE:1::ch',
        });
        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '1', marketCode: 'ch' });
        expect(seen?.scope.store?.id).toBe('1');
        expect(seen?.scope.market?.currencyCode).toBe('CHF');
        expect(seen?.scope.isGlobal).toBe(false);
        expect(seen?.scope.isLoading).toBe(false);
    });

    it("uses the Store's default Market when the page names none", async () => {
        await render({ scope: { kind: 'STORE', storeId: '1' } });

        expect(seen?.scope.market?.code).toBe('default-1');
    });

    it('sends a Seller in a Store with both headers', async () => {
        const { sellerHeaderKey } = uiConfig.api;
        outer.coverage = { global: false, storeIds: [], sellerIds: ['5'] };
        await render({ scope: { kind: 'SELLER', sellerId: '5', storeId: '1' } });

        expect(apiQueryMock).toHaveBeenCalledWith(
            expect.anything(),
            {},
            {
                [sellerHeaderKey]: '5',
                [storeHeaderKey]: '1',
            },
        );
        expect(seen?.local?.isCovered).toBe(true);
        expect(seen?.scope.store?.id).toBe('1');
        expect(seen?.scope.isGlobal).toBe(false);
    });

    it('sends a global page scope without the scope headers', async () => {
        outer.coverage = { global: true, storeIds: [], sellerIds: [] };
        await render({ scope: { kind: 'GLOBAL' } });

        expect(apiQueryMock).toHaveBeenCalledWith(expect.anything(), {}, withoutScopeHeaders);
        expect(seen?.local?.requestHeaders).toBe(withoutScopeHeaders);
        expect(seen?.scope.isGlobal).toBe(true);
        expect(seen?.scope.store).toBeUndefined();
    });

    it("keeps the Dashboard's scope for a scope the administrator doesn't cover", async () => {
        await render({ scope: { kind: 'STORE', storeId: '9' } });

        expect(seen?.local).toEqual({
            scope: { kind: 'STORE', storeId: '9' },
            isCovered: false,
            requestHeaders: undefined,
            queryKey: undefined,
        });
        expect(seen?.scope).toBe(outer);
        expect(apiQueryMock).not.toHaveBeenCalled();
    });

    // The server refuses a Store which was deleted or is no longer covered
    it("keeps the Dashboard's scope and exposes the error when the server refuses the page's Store", async () => {
        const refusal = { message: 'No Store 1', extensions: { code: 'ENTITY_NOT_FOUND' } };
        apiQueryMock.mockRejectedValue(refusal);
        await render({ scope: { kind: 'STORE', storeId: '1' } });
        await act(() => vi.waitFor(() => expect(seen?.local?.isCovered).toBe(false)));

        expect(seen?.local).toEqual({
            scope: { kind: 'STORE', storeId: '1' },
            isCovered: false,
            requestHeaders: undefined,
            queryKey: undefined,
            error: refusal,
        });
        expect(seen?.scope).toBe(outer);
        expect(apiQueryMock).toHaveBeenCalledOnce();
    });

    it("leaves out a Market the server refuses and keeps the page's Store", async () => {
        const refusal = {
            message: 'No Market xx',
            extensions: { vendureCode: 'core.market-code-not-found' },
        };
        apiQueryMock.mockRejectedValueOnce(refusal);
        await render({ scope: { kind: 'STORE', storeId: '1', marketCode: 'xx' } });
        await act(() => vi.waitFor(() => expect(seen?.scope.market?.code).toBe('default-1')));

        expect(apiQueryMock).toHaveBeenLastCalledWith(expect.anything(), {}, { [storeHeaderKey]: '1' });
        expect(seen?.local).toMatchObject({
            isCovered: true,
            requestHeaders: { [storeHeaderKey]: '1' },
            queryKey: 'local-scope:STORE:1::',
            error: refusal,
        });
        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '1', marketCode: undefined });
    });

    it('keeps the page scope when its query fails for another reason', async () => {
        apiQueryMock.mockRejectedValue(new Error('Network error'));
        await render({ scope: { kind: 'STORE', storeId: '1' } });
        await act(() => vi.waitFor(() => expect(seen?.local?.error).toBeInstanceOf(Error)));

        expect(seen?.local?.isCovered).toBe(true);
        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('never treats the role assignments of several Stores as global', async () => {
        await render({ scope: { kind: 'GLOBAL' } });

        expect(seen?.local?.isCovered).toBe(false);
        expect(seen?.scope).toBe(outer);
    });

    it("checks permissions in the page's Store", async () => {
        await render({ scope: undefined });
        expect(seen?.canReadOrder).toBe(false);

        await render({ scope: { kind: 'STORE', storeId: '1' } });
        expect(seen?.canReadOrder).toBe(true);
    });

    it("changes the page's scope, not the Dashboard's", async () => {
        const onScopeChange = vi.fn();
        await render({ scope: { kind: 'STORE', storeId: '1' }, onScopeChange });

        act(() => seen?.scope.setScope({ kind: 'STORE', storeId: '2' }));
        act(() => seen?.scope.setMarket('ch'));

        expect(onScopeChange).toHaveBeenNthCalledWith(1, { kind: 'STORE', storeId: '2' });
        expect(onScopeChange).toHaveBeenNthCalledWith(2, { kind: 'STORE', storeId: '1', marketCode: 'ch' });
        expect(outer.setScope).not.toHaveBeenCalled();
        expect(outer.setMarket).not.toHaveBeenCalled();
    });

    it('keeps a fixed page scope and warns when something sets another', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await render({ scope: { kind: 'STORE', storeId: '1' } });

        act(() => seen?.scope.setScope({ kind: 'STORE', storeId: '2' }));

        expect(warn).toHaveBeenCalledOnce();
        expect(outer.setScope).not.toHaveBeenCalled();
        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '1' });
        warn.mockRestore();
    });
});

describe('getLocalScopeRequest()', () => {
    const coverage = getScopeCoverage(twoStoreAdmin);

    it('gives the headers and the query key part of a covered scope', () => {
        expect(getLocalScopeRequest({ kind: 'STORE', storeId: '1', marketCode: 'ch' }, coverage)).toEqual({
            requestHeaders: { [storeHeaderKey]: '1', [marketCodeKey]: 'ch' },
            queryKey: 'local-scope:STORE:1::ch',
        });
    });

    it('gives nothing without a scope, or for a scope the role assignments do not cover', () => {
        expect(getLocalScopeRequest(undefined, coverage)).toBeUndefined();
        expect(getLocalScopeRequest({ kind: 'STORE', storeId: '9' }, coverage)).toBeUndefined();
        expect(getLocalScopeRequest({ kind: 'GLOBAL' }, coverage)).toBeUndefined();
    });
});
