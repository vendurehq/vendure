import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
import { getScopeCoverage, readPageStore } from '../../utils/scope.js';

import {
    getLocalScopeRequest,
    loadLocalScope,
    LocalScopeContextValue,
    LocalScopeProvider,
} from './local-scope-provider.js';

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
            isScopeFixed: false,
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
        localStorage.clear();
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

    /** The page works in the Dashboard's scope, but sets its own scope, never the Dashboard's. */
    function expectDashboardScopeWithPageSetters() {
        expect(seen?.scope).toEqual({
            ...outer,
            setScope: expect.any(Function),
            isScopeFixed: true,
            setMarket: expect.any(Function),
        });
        expect(seen?.scope.setScope).not.toBe(outer.setScope);
        expect(seen?.scope.setMarket).not.toBe(outer.setMarket);
    }

    it("keeps the Dashboard's scope without a page scope", async () => {
        await render({ scope: undefined });

        expect(seen?.local).toBeUndefined();
        expectDashboardScopeWithPageSetters();
        expect(apiQueryMock).not.toHaveBeenCalled();
    });

    it('says whether the page can change its scope, whatever the Dashboard around it can', async () => {
        outer.isScopeFixed = true;
        await render({ scope: undefined, onScopeChange: vi.fn() });
        expect(seen?.scope.isScopeFixed).toBe(false);

        outer.isScopeFixed = false;
        await render({ scope: { kind: 'STORE', storeId: '1' } });
        expect(seen?.scope.isScopeFixed).toBe(true);
    });

    // OSS-2005 — a table without a Store of its own works in the Store of the page around it
    it("keeps the enclosing page's scope and its headers without a scope of its own", async () => {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <ScopeContext.Provider value={outer}>
                        <LocalScopeProvider scope={{ kind: 'STORE', storeId: '1' }}>
                            <LocalScopeProvider scope={undefined}>
                                <Probe onRender={s => (seen = s)} />
                            </LocalScopeProvider>
                        </LocalScopeProvider>
                    </ScopeContext.Provider>
                </QueryClientProvider>,
            );
        });
        await act(() => vi.waitFor(() => expect(seen?.scope.isLoading).toBe(false)));

        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '1' });
        expect(seen?.local?.scope).toEqual({ kind: 'STORE', storeId: '1' });
        expect(seen?.local?.requestHeaders).toEqual({ [storeHeaderKey]: '1' });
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

    it("remembers the page's Store for the next load, and not the Dashboard's", async () => {
        await render({ scope: undefined });
        expect(readPageStore()).toBeUndefined();

        await render({ scope: { kind: 'STORE', storeId: '1' } });
        expect(readPageStore()).toEqual({ id: '1', code: 'store-1' });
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
        expectDashboardScopeWithPageSetters();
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
        expectDashboardScopeWithPageSetters();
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

    // OSS-2005 — a PickAStorePrompt on a page whose Store was refused fixes the page's URL, not the Dashboard's scope
    it("sets the page's scope, not the Dashboard's, while its own scope is refused", async () => {
        apiQueryMock.mockRejectedValue({ message: 'No Store 1', extensions: { code: 'ENTITY_NOT_FOUND' } });
        const onScopeChange = vi.fn();
        await render({ scope: { kind: 'STORE', storeId: '1' }, onScopeChange });
        await act(() => vi.waitFor(() => expect(seen?.local?.isCovered).toBe(false)));

        act(() => seen?.scope.setScope({ kind: 'STORE', storeId: '2' }));
        act(() => seen?.scope.setMarket('ch'));

        expect(onScopeChange).toHaveBeenNthCalledWith(1, { kind: 'STORE', storeId: '2' });
        expect(onScopeChange).toHaveBeenNthCalledWith(2, { kind: 'STORE', storeId: '1', marketCode: 'ch' });
        expect(outer.setScope).not.toHaveBeenCalled();
        expect(outer.setMarket).not.toHaveBeenCalled();
    });

    it("sets a Market on the Dashboard's Store as the page's scope without a page scope", async () => {
        const onScopeChange = vi.fn();
        await render({ scope: undefined, onScopeChange });

        act(() => seen?.scope.setMarket('ch'));

        expect(onScopeChange).toHaveBeenCalledWith({ kind: 'STORE', storeId: '2', marketCode: 'ch' });
        expect(outer.setMarket).not.toHaveBeenCalled();
    });

    // OSS-2005 — the page starts in the scope its route loader settled on, without a request of its own
    it('uses a refusal which a route loader found before the page rendered', async () => {
        apiQueryMock.mockRejectedValue({ message: 'No Store 1', extensions: { code: 'ENTITY_NOT_FOUND' } });
        // The Dashboard's query client keeps an unused query for minutes, which this test's client does not
        const loaderClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const request = await loadLocalScope(
            loaderClient,
            { kind: 'STORE', storeId: '1' },
            getScopeCoverage(twoStoreAdmin),
            true,
        );
        expect(request).toBeUndefined();

        const renders: Array<boolean | undefined> = [];
        await act(async () => {
            root.render(
                <QueryClientProvider client={loaderClient}>
                    <ScopeContext.Provider value={outer}>
                        <LocalScopeProvider scope={{ kind: 'STORE', storeId: '1' }}>
                            <Probe onRender={s => renders.push(s.local?.isCovered)} />
                        </LocalScopeProvider>
                    </ScopeContext.Provider>
                </QueryClientProvider>,
            );
        });

        expect(renders.every(isCovered => isCovered === false)).toBe(true);
        expect(apiQueryMock).toHaveBeenCalledOnce();
    });

    it('never treats the role assignments of several Stores as global', async () => {
        await render({ scope: { kind: 'GLOBAL' } });

        expect(seen?.local?.isCovered).toBe(false);
        expectDashboardScopeWithPageSetters();
    });

    it("checks permissions in the page's Store", async () => {
        await render({ scope: undefined });
        expect(seen?.canReadOrder).toBe(false);

        await render({ scope: { kind: 'STORE', storeId: '1' } });
        expect(seen?.canReadOrder).toBe(true);
    });

    // OSS-2005 — the Dashboard's query client keeps the previous data of a query by default
    it("never gives the Store and Market of the page's scope before while the new one loads", async () => {
        queryClient.setDefaultOptions({
            queries: { retry: false, gcTime: 0, placeholderData: keepPreviousData },
        });
        await render({ scope: { kind: 'STORE', storeId: '1', marketCode: 'ch' } });
        expect(seen?.scope.market?.currencyCode).toBe('CHF');
        let answer!: () => void;
        apiQueryMock.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    answer = () =>
                        resolve({
                            activeScope: { isGlobal: false, store: store('2'), market: null, seller: null },
                        });
                }),
        );

        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <ScopeContext.Provider value={outer}>
                        <LocalScopeProvider scope={{ kind: 'STORE', storeId: '2' }}>
                            <Probe onRender={s => (seen = s)} />
                        </LocalScopeProvider>
                    </ScopeContext.Provider>
                </QueryClientProvider>,
            );
        });

        expect(seen?.scope.scope).toEqual({ kind: 'STORE', storeId: '2' });
        expect(seen?.scope.isLoading).toBe(true);
        expect(seen?.scope.store).toBeUndefined();
        expect(seen?.scope.market).toBeUndefined();
        await act(async () => answer());
        await act(() => vi.waitFor(() => expect(seen?.scope.isLoading).toBe(false)));
        expect(seen?.scope.store?.id).toBe('2');
        expect(seen?.scope.market?.code).toBe('default-2');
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

describe('loadLocalScope()', () => {
    const coverage = getScopeCoverage(twoStoreAdmin);
    let queryClient: QueryClient;

    beforeEach(() => {
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        apiQueryMock
            .mockReset()
            .mockResolvedValue({ activeScope: { isGlobal: false, store: null, market: null, seller: null } });
    });

    it('gives the request of a scope the server accepts', async () => {
        expect(await loadLocalScope(queryClient, { kind: 'STORE', storeId: '1' }, coverage, true)).toEqual(
            getLocalScopeRequest({ kind: 'STORE', storeId: '1' }, coverage),
        );
    });

    it('leaves out a Market the server refuses', async () => {
        apiQueryMock.mockRejectedValueOnce({ extensions: { vendureCode: 'core.market-code-not-found' } });
        expect(
            await loadLocalScope(
                queryClient,
                { kind: 'STORE', storeId: '1', marketCode: 'xx' },
                coverage,
                true,
            ),
        ).toEqual(getLocalScopeRequest({ kind: 'STORE', storeId: '1' }, coverage));
    });

    it('keeps the scope when its query fails for another reason', async () => {
        apiQueryMock.mockRejectedValueOnce(new Error('Network error'));
        expect(await loadLocalScope(queryClient, { kind: 'STORE', storeId: '1' }, coverage, true)).toEqual(
            getLocalScopeRequest({ kind: 'STORE', storeId: '1' }, coverage),
        );
    });

    it('sends nothing for a scope the role assignments do not cover', async () => {
        expect(
            await loadLocalScope(queryClient, { kind: 'STORE', storeId: '9' }, coverage, true),
        ).toBeUndefined();
        expect(apiQueryMock).not.toHaveBeenCalled();
    });
});
