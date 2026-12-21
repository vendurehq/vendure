import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LS_KEY_ACTIVE_SCOPE } from '../storage-keys.js';
import type { DashboardScope } from '../utils/scope.js';

const apiQueryMock = vi.hoisted(() => vi.fn());
const useAuthMock = vi.hoisted(() => vi.fn());
const useUserSettingsMock = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: apiQueryMock }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: useAuthMock }));
vi.mock('@/vdb/components/shared/store-code-label.js', () => ({
    useStoreCodeLabel: () => (code: string) => code,
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: useUserSettingsMock }));

import { useScope } from '../hooks/use-scope.js';

import { ScopeContextValue, ScopeProvider } from './scope-provider.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const market = {
    id: '1',
    code: 'default',
    currencyCode: 'USD',
    defaultLanguageCode: 'en',
    availableLanguageCodes: ['en'],
    pricesIncludeTax: false,
    defaultTaxZone: { id: '1' },
};
const store = (id: string) => ({
    id,
    code: `store-${id}`,
    defaultLanguageCode: 'en',
    trackInventory: true,
    outOfStockThreshold: 0,
    defaultMarket: market,
});
const globalAdmin = { global: ['ReadProduct'], stores: [], sellers: [] };
const storeAdmin = {
    global: [],
    stores: ['1', '2', '3'].map(storeId => ({ storeId, permissions: ['ReadProduct'] })),
    sellers: [],
};
/** An administrator of Store 2 only, who doesn't cover the default Store. */
const soleStoreAdmin = { global: [], stores: [{ storeId: '2', permissions: ['ReadProduct'] }], sellers: [] };
const settingsReadDocument = { definitions: [{ name: { value: 'GetSettingsStoreValue' } }] };
const forbidden = { extensions: { code: 'FORBIDDEN' } };

function operationName(document: any): string {
    return document?.definitions?.[0]?.name?.value ?? '';
}

function storedScope(): DashboardScope | undefined {
    const raw = localStorage.getItem(LS_KEY_ACTIVE_SCOPE);
    return raw ? JSON.parse(raw) : undefined;
}

describe('ScopeProvider', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: ScopeContextValue | undefined;
    let settings: Record<string, unknown>;
    const setActiveScope = vi.fn();
    /**
     * The ids of the Stores (with `:<marketCode>` for a Market) whose activeScope request fails,
     * with the error it fails with.
     */
    let failingStores: Record<string, unknown>;
    let activeScopeCalls: number;
    /** The ids of the Stores the installation has. */
    let storeIds: string[];
    /**
     * Whether the server refuses a request which names no Store or Seller, as it does for an
     * administrator who doesn't cover the default Store.
     */
    let refuseWithoutScope: boolean;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        settings = {};
        failingStores = {};
        activeScopeCalls = 0;
        storeIds = ['1', '2', '3'];
        refuseWithoutScope = false;
        setActiveScope.mockReset();
        useAuthMock.mockReturnValue({
            scopes: storeAdmin,
            isAuthenticated: true,
            refreshCurrentUser: vi.fn(),
        });
        useUserSettingsMock.mockImplementation(() => ({ settings, settingsReady: true, setActiveScope }));
        apiQueryMock.mockImplementation(async (document: any) => {
            const name = operationName(document);
            const sentScope = storedScope();
            const refused = refuseWithoutScope && !sentScope?.storeId && !sentScope?.sellerId;
            if (refused && (name === 'ActiveScope' || name === 'GetSettingsStoreValue')) {
                throw forbidden;
            }
            if (name === 'GetSettingsStoreValue') {
                return { getSettingsStoreValue: null };
            }
            if (name === 'ScopeStores') {
                return { stores: { items: storeIds.map(store), totalItems: storeIds.length } };
            }
            if (name === 'ScopeSellers') {
                return { sellers: { items: [], totalItems: 0 } };
            }
            if (name === 'ActiveScope') {
                const scope = storedScope();
                activeScopeCalls++;
                const failureKey = scope?.marketCode
                    ? `${scope.storeId}:${scope.marketCode}`
                    : scope?.storeId;
                if (failureKey && failingStores[failureKey]) {
                    throw failingStores[failureKey];
                }
                return {
                    activeScope: {
                        isGlobal: scope?.kind === 'GLOBAL',
                        store: scope?.storeId ? store(scope.storeId) : null,
                        market: null,
                        seller: null,
                    },
                };
            }
            throw new Error(`Unexpected query ${name}`);
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
        localStorage.clear();
    });

    async function render(useProbe?: () => void) {
        function Probe() {
            result = useScope();
            useProbe?.();
            return null;
        }
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <ScopeProvider>
                        <Probe />
                    </ScopeProvider>
                </QueryClientProvider>,
            );
        });
    }

    /**
     * Waits until the check passes. Each attempt flushes React's pending updates in its own act(),
     * because an update queued inside one long act() is only rendered when that act() ends.
     */
    async function waitUntil(check: () => void) {
        await vi.waitFor(async () => {
            await act(async () => undefined);
            check();
        });
    }

    async function settleOn(storeId: string) {
        await waitUntil(() => {
            if (result?.scope?.storeId !== storeId || result.store?.id !== storeId) {
                throw new Error(`scope is ${JSON.stringify(result?.scope)}`);
            }
        });
    }

    /**
     * Reads the user settings as the UserSettingsProvider does: with the headers of the stored
     * scope, so that they are not ready while the server refuses that scope.
     */
    function readSettingsInStoredScope() {
        useUserSettingsMock.mockImplementation(() => {
            const read = useQuery({
                queryKey: ['user-settings'],
                queryFn: () => apiQueryMock(settingsReadDocument),
            });
            return { settings, settingsReady: read.isSuccess, setActiveScope };
        });
    }

    function asSoleStoreAdmin() {
        useAuthMock.mockReturnValue({
            scopes: soleStoreAdmin,
            isAuthenticated: true,
            refreshCurrentUser: vi.fn(),
        });
        storeIds = ['2'];
        refuseWithoutScope = true;
        readSettingsInStoredScope();
    }

    function asGlobalAdmin() {
        useAuthMock.mockReturnValue({
            scopes: globalAdmin,
            isAuthenticated: true,
            refreshCurrentUser: vi.fn(),
        });
    }

    async function settleOnGlobal() {
        await waitUntil(() => {
            if (result?.scope?.kind !== 'GLOBAL' || !result.isGlobal) {
                throw new Error(`scope is ${JSON.stringify(result?.scope)}`);
            }
        });
    }

    it("chooses a Store admin's first Store", async () => {
        await render();
        await settleOn('1');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '1' });
        expect(setActiveScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '1' });
    });

    // A scope with a Store is never global on the server, also for the default Store
    // Orders, metrics, Promotions and payment methods are those of a Store
    it('chooses the first Store for a global admin with no saved scope', async () => {
        asGlobalAdmin();
        await render();
        await settleOn('1');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '1' });
        expect(setActiveScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '1' });
    });

    it("keeps a global admin's saved Store", async () => {
        asGlobalAdmin();
        settings = { activeScope: { kind: 'STORE', storeId: '2' } };
        await render();
        await settleOn('2');
    });

    // The server gives a global context the only Store; a request which names it is not global
    it('reads the active Channel of a Dashboard before 4.0.0 as the global scope with a single Store', async () => {
        asGlobalAdmin();
        storeIds = ['1'];
        settings = { activeChannelId: '1' };
        await render();
        await settleOnGlobal();
        expect(storedScope()).toEqual({ kind: 'GLOBAL' });
        expect(setActiveScope).toHaveBeenCalledWith({ kind: 'GLOBAL' });
    });

    it('keeps the Store scope this Dashboard saved, also with a single Store', async () => {
        asGlobalAdmin();
        storeIds = ['1'];
        settings = { activeScope: { kind: 'STORE', storeId: '1' } };
        await render();
        await settleOn('1');
    });

    it('keeps the active Channel of a global admin as a Store once there are several Stores', async () => {
        asGlobalAdmin();
        storeIds = ['1', '2'];
        settings = { activeChannelId: '1' };
        await render();
        await settleOn('1');
    });

    it('keeps the Store scope of an admin without a global role, whatever the number of Stores', async () => {
        storeIds = ['1'];
        await render();
        await settleOn('1');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('falls back to the first Store when the saved Store of a global admin was deleted', async () => {
        asGlobalAdmin();
        failingStores = { '9': { extensions: { code: 'ENTITY_NOT_FOUND' } } };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '9' }));
        settings = { activeScope: { kind: 'STORE', storeId: '9' } };
        await render();
        await settleOn('1');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('reads the active Channel saved by a Dashboard before 4.0.0 as a Store scope', async () => {
        settings = { activeChannelId: '2' };
        await render();
        await settleOn('2');
    });

    it('prefers the scope saved in the user settings to the one the login wrote', async () => {
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '3' }));
        settings = { activeScope: { kind: 'STORE', storeId: '2' } };
        await render();
        await settleOn('2');
    });

    it('falls back to the first Store when the saved Store was deleted', async () => {
        failingStores = { '9': { extensions: { code: 'ENTITY_NOT_FOUND' } } };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '9' }));
        settings = { activeScope: { kind: 'STORE', storeId: '9' } };
        await render();
        await settleOn('1');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('keeps the scope after an error which is not a refusal', async () => {
        failingStores = { '2': new TypeError('Failed to fetch') };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '2' }));
        settings = { activeScope: { kind: 'STORE', storeId: '2' } };
        await render();
        await waitUntil(() => {
            if (!queryClient.getQueryState(['activeScope', 'STORE:2::', true])?.error) {
                throw new Error('activeScope has not failed yet');
            }
        });
        expect(result?.scope).toEqual({ kind: 'STORE', storeId: '2' });
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('refetches the queries only when the scope changes', async () => {
        await render();
        await settleOn('1');
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        await act(async () => result?.setScope({ kind: 'STORE', storeId: '1' }));
        expect(invalidate).not.toHaveBeenCalled();
        await act(async () => result?.setScope({ kind: 'STORE', storeId: '2' }));
        expect(invalidate).toHaveBeenCalledTimes(1);
    });

    // OSS-2043: the server refuses every request of the global scope, also the settings read
    it('replaces a stored global scope with the Store of an admin of one Store', async () => {
        asSoleStoreAdmin();
        const globalScope = { kind: 'GLOBAL' };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify(globalScope));
        settings = { activeScope: globalScope };
        await render();
        await settleOn('2');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '2' });
        await waitUntil(() => expect(setActiveScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '2' }));
        expect(result?.isLoading).toBe(false);
    });

    // OSS-2043: without a Store header the server checks the request in the default Store
    it('chooses the Store of an admin of one Store when no scope is stored', async () => {
        asSoleStoreAdmin();
        await render();
        await settleOn('2');
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '2' });
        await waitUntil(() => expect(setActiveScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '2' }));
    });

    // OSS-2043: the server config is sent as soon as the session is known, before the scope is chosen
    it('sends a query again in the chosen scope when it was still loading in the previous one', async () => {
        let releaseFirstRequest = () => {};
        const firstRequestHeld = new Promise<void>(resolve => (releaseFirstRequest = resolve));
        let requests = 0;
        let sentIn: string | undefined;
        await render(() => {
            sentIn = useQuery({
                queryKey: ['serverConfig'],
                queryFn: async () => {
                    const storeId = storedScope()?.storeId ?? 'none';
                    if (requests++ === 0) {
                        await firstRequestHeld;
                    }
                    return storeId;
                },
            }).data;
        });
        await settleOn('1');
        releaseFirstRequest();
        await waitUntil(() => expect(sentIn).toBe('1'));
    });

    it('drops a Market the Store does not have for the session, without saving that', async () => {
        failingStores = {
            '2:xx': { extensions: { code: 'USER_INPUT_ERROR', vendureCode: 'core.market-code-not-found' } },
        };
        const saved = { kind: 'STORE', storeId: '2', marketCode: 'xx' };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify(saved));
        settings = { activeScope: saved };
        await render();
        await waitUntil(() => {
            if (result?.scope?.marketCode !== undefined || result?.store?.id !== '2') {
                throw new Error(`scope is ${JSON.stringify(result?.scope)}`);
            }
        });
        expect(storedScope()).toEqual({ kind: 'STORE', storeId: '2' });
        expect(setActiveScope).not.toHaveBeenCalled();
    });

    it('keeps the Market after another server error', async () => {
        failingStores = {
            '2:ch': { extensions: { code: 'INTERNAL_SERVER_ERROR', vendureCode: 'core.internal' } },
        };
        const saved = { kind: 'STORE', storeId: '2', marketCode: 'ch' };
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify(saved));
        settings = { activeScope: saved };
        await render();
        await waitUntil(() => {
            if (!queryClient.getQueryState(['activeScope', 'STORE:2::ch', true])?.error) {
                throw new Error('activeScope has not failed yet');
            }
        });
        expect(result?.scope).toEqual(saved);
        expect(storedScope()).toEqual(saved);
    });

    it('stops when the server refuses every Store', async () => {
        failingStores = { '1': forbidden, '2': forbidden, '3': forbidden };
        await render();
        await waitUntil(() => {
            if (!queryClient.getQueryState(['activeScope', 'STORE:3::', true])?.error) {
                throw new Error('the last Store has not been tried yet');
            }
        });
        const calls = activeScopeCalls;
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 100));
        });
        expect(activeScopeCalls).toBe(calls);
        expect(calls).toBe(3);
    });
});
