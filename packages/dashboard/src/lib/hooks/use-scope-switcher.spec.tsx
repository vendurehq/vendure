import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DashboardScope, ScopeCoverage } from '../utils/scope.js';

const useScopeMock = vi.hoisted(() => vi.fn());
const storeListMock = vi.hoisted(() => vi.fn());
const sellerListMock = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('@/vdb/hooks/use-scope-lists.js', () => ({
    useScopeStoreList: storeListMock,
    useScopeSellerList: sellerListMock,
}));

import { useScopeSwitcher } from './use-scope-switcher.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const list = <T,>(items: T[]) => ({
    items,
    totalItems: items.length,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    isLoading: false,
    isFetchingNextPage: false,
});

describe('useScopeSwitcher()', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let result: ReturnType<typeof useScopeSwitcher> | undefined;
    const setScope = vi.fn();

    beforeEach(() => {
        i18n.loadAndActivate({ locale: 'en', messages: {} });
        container = document.createElement('div');
        root = createRoot(container);
        setScope.mockReset();
        storeListMock.mockReturnValue(
            list([
                { id: '1', code: '__default_channel__' },
                { id: '2', code: 'store-b' },
            ]),
        );
        sellerListMock.mockReturnValue(list([{ id: '7', name: 'Seller Seven' }]));
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    async function render(scope: DashboardScope | undefined, coverage: ScopeCoverage, extra = {}) {
        useScopeMock.mockReturnValue({
            scope,
            store: undefined,
            seller: undefined,
            canUseGlobal: coverage.global,
            coverage,
            setScope,
            ...extra,
        });
        function Probe() {
            result = useScopeSwitcher();
            return null;
        }
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <Probe />
                </I18nProvider>,
            );
        });
    }

    const globalAdmin: ScopeCoverage = { global: true, storeIds: [], sellerIds: [] };

    it('is hidden for the admin of one Store or one Seller, not for a global admin', async () => {
        await render({ kind: 'STORE', storeId: '2' }, { global: false, storeIds: ['2'], sellerIds: [] });
        expect(result?.isHidden).toBe(true);
        await render({ kind: 'SELLER', sellerId: '7' }, { global: false, storeIds: [], sellerIds: ['7'] });
        expect(result?.isHidden).toBe(true);
        await render({ kind: 'STORE', storeId: '2' }, { global: false, storeIds: ['2'], sellerIds: ['7'] });
        expect(result?.isHidden).toBe(false);
        await render({ kind: 'GLOBAL' }, globalAdmin);
        expect(result?.isHidden).toBe(false);
    });

    it('labels the active scope, and the default Store by its label', async () => {
        await render({ kind: 'GLOBAL' }, globalAdmin);
        expect(result?.activeLabel).toBe('All Stores');
        await render({ kind: 'STORE', storeId: '1' }, globalAdmin, {
            store: { id: '1', code: '__default_channel__' },
        });
        expect(result?.activeLabel).toBe('Default channel');
        expect(result?.stores.options.map(o => o.label)).toEqual(['Default channel', 'store-b']);
        await render({ kind: 'SELLER', sellerId: '7' }, globalAdmin, {
            seller: { id: '7', name: 'Seller Seven' },
        });
        expect(result?.activeLabel).toBe('Seller Seven');
    });

    it('marks the active Store whatever its Market, and a Seller in a Store as its Seller', async () => {
        await render({ kind: 'STORE', storeId: '2', marketCode: 'ch' }, globalAdmin);
        expect(result?.stores.options.find(o => o.isActive)?.storeId).toBe('2');
        expect(result?.allStores?.isActive).toBe(false);

        await render({ kind: 'SELLER', sellerId: '7', storeId: '2' }, globalAdmin);
        expect(result?.sellers.options[0].isActive).toBe(true);
        expect(result?.stores.options.some(o => o.isActive)).toBe(false);
    });

    it('keeps the scope, and its Market, when the active option is picked again', async () => {
        await render({ kind: 'STORE', storeId: '2', marketCode: 'ch' }, globalAdmin);
        const [defaultStore, active] = result?.stores.options ?? [];
        act(() => result?.select(active));
        expect(setScope).not.toHaveBeenCalled();
        act(() => result?.select(defaultStore));
        expect(setScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '1' });
    });

    it('offers All Stores to a global admin only', async () => {
        await render({ kind: 'STORE', storeId: '2' }, { global: false, storeIds: ['1', '2'], sellerIds: [] });
        expect(result?.allStores).toBeUndefined();
        await render({ kind: 'STORE', storeId: '2' }, globalAdmin);
        expect(result?.allStores?.label).toBe('All Stores');
    });
});
