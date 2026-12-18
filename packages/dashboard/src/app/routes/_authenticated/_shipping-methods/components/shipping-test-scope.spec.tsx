import { act, type ReactNode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    scope: { kind: 'STORE', storeId: '2', marketCode: 'eu' } as Record<string, string> | undefined,
    coverage: { global: true, storeIds: [] as string[] },
    // The scope of the LocalScopeProvider around the panel, and its onScopeChange
    providerScope: undefined as unknown,
    onScopeChange: undefined as undefined | ((scope: unknown) => void),
    pickStore: undefined as undefined | ((storeId: string) => void),
    mounts: 0,
    // The Market the provider's scope resolves to without a picked one
    defaultMarketCode: 'default',
    isLoading: false,
    showsMarketPicker: false,
}));

// Inside the provider, the Store and Market are those the provider's scope resolves to
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => {
        const providerScope = mocks.providerScope as { storeId?: string; marketCode?: string } | undefined;
        return {
            scope: mocks.scope,
            coverage: mocks.coverage,
            stores: { items: [{ id: '1' }, { id: '2' }] },
            store: providerScope?.storeId ? { id: providerScope.storeId } : undefined,
            market: { code: providerScope?.marketCode ?? mocks.defaultMarketCode },
            isLoading: mocks.isLoading,
        };
    },
}));
vi.mock('@/vdb/hooks/use-market-picker.js', () => ({
    useMarketPicker: () => ({ isVisible: mocks.showsMarketPicker }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({
        scope,
        onScopeChange,
        children,
    }: {
        scope: unknown;
        onScopeChange: (scope: unknown) => void;
        children: ReactNode;
    }) => {
        mocks.providerScope = scope;
        mocks.onScopeChange = onScopeChange;
        return children;
    },
}));
vi.mock('@/vdb/components/layout/market-picker.js', () => ({ MarketPicker: () => null }));
vi.mock('../../../../common/settings-store/store-picker.js', () => ({
    StorePicker: ({ onChange }: { onChange: (storeId: string) => void }) => {
        mocks.pickStore = onChange;
        return null;
    },
}));

import { getDefaultShippingTestScope, ShippingTestScope } from './shipping-test-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Panel() {
    useEffect(() => {
        mocks.mounts++;
    }, []);
    return null;
}

function renderScope(defaultStoreId?: string) {
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() =>
        root.render(
            <ShippingTestScope defaultStoreId={defaultStoreId}>
                <Panel />
            </ShippingTestScope>,
        ),
    );
    return {
        hasPickerRow: () => !!container.querySelector('[data-testid="shipping-test-scope"]'),
        unmount: () => act(() => root.unmount()),
    };
}

// OSS-2005 — the shipping method test runs in a Store and Market of its own
describe('getDefaultShippingTestScope', () => {
    const storeTwo = { kind: 'STORE' as const, storeId: '2', marketCode: 'eu' };

    it('starts in the Store that owns the shipping method', () => {
        expect(
            getDefaultShippingTestScope({ defaultStoreId: '3', scope: storeTwo, firstStoreId: '1' }),
        ).toEqual({ kind: 'STORE', storeId: '3' });
    });

    it("keeps the page's Market when the method's Store is the page's", () => {
        expect(
            getDefaultShippingTestScope({ defaultStoreId: '2', scope: storeTwo, firstStoreId: '1' }),
        ).toEqual(storeTwo);
        expect(
            getDefaultShippingTestScope({ defaultStoreId: undefined, scope: storeTwo, firstStoreId: '1' }),
        ).toEqual(storeTwo);
    });

    it('starts in the first Store when the page works in no Store', () => {
        expect(
            getDefaultShippingTestScope({
                defaultStoreId: undefined,
                scope: { kind: 'GLOBAL' },
                firstStoreId: '1',
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
        expect(
            getDefaultShippingTestScope({
                defaultStoreId: undefined,
                scope: { kind: 'GLOBAL' },
                firstStoreId: undefined,
            }),
        ).toBeUndefined();
    });
});

describe('ShippingTestScope', () => {
    beforeEach(() => {
        mocks.scope = { kind: 'STORE', storeId: '2', marketCode: 'eu' };
        mocks.coverage = { global: true, storeIds: [] };
        mocks.providerScope = undefined;
        mocks.onScopeChange = undefined;
        mocks.pickStore = undefined;
        mocks.mounts = 0;
        mocks.defaultMarketCode = 'default';
        mocks.isLoading = false;
        mocks.showsMarketPicker = false;
    });

    it("runs the test in the method's Store, whatever the Dashboard's Store", () => {
        const panel = renderScope('3');
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
        panel.unmount();
    });

    it('starts the test anew in the Store or Market picked', () => {
        const panel = renderScope('3');
        expect(mocks.mounts).toBe(1);

        act(() => mocks.pickStore?.('1'));
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '1' });
        expect(mocks.mounts).toBe(2);

        // The Market picker changes the scope through the provider
        act(() => mocks.onScopeChange?.({ kind: 'STORE', storeId: '1', marketCode: 'ch' }));
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '1', marketCode: 'ch' });
        expect(mocks.mounts).toBe(3);
        panel.unmount();
    });

    it('keeps the test when the default Market is picked', () => {
        mocks.defaultMarketCode = 'eu';
        mocks.scope = { kind: 'STORE', storeId: '2' };
        const panel = renderScope();
        expect(mocks.mounts).toBe(1);

        act(() => mocks.onScopeChange?.({ kind: 'STORE', storeId: '2', marketCode: 'eu' }));
        expect(mocks.mounts).toBe(1);
        panel.unmount();
    });

    it('mounts the test once its Store and Market are known', () => {
        mocks.isLoading = true;
        const panel = renderScope('3');
        expect(mocks.mounts).toBe(0);
        panel.unmount();
    });

    it('offers no Store picker to an administrator of one Store', () => {
        mocks.coverage = { global: false, storeIds: ['2'] };
        const panel = renderScope();
        expect(mocks.pickStore).toBeUndefined();
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '2', marketCode: 'eu' });
        // Nor a Market picker, for a Store with one Market: no picker row
        expect(panel.hasPickerRow()).toBe(false);
        panel.unmount();
    });

    it('shows the picker row for the Market picker alone', () => {
        mocks.coverage = { global: false, storeIds: ['2'] };
        mocks.showsMarketPicker = true;
        const panel = renderScope();
        expect(panel.hasPickerRow()).toBe(true);
        panel.unmount();
    });
});
