import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SettingsStore } from './settings-store.js';

const mocks = vi.hoisted(() => ({
    canUseGlobal: true,
    // The global role assignments of an administrator of all Stores
    global: ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'],
    scope: { kind: 'STORE', storeId: '2' } as unknown,
    // The scope of the LocalScopeProvider around the page
    providerScope: 'no LocalScopeProvider' as unknown,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        canUseGlobal: mocks.canUseGlobal,
        isLoading: false,
        stores: { items: [{ id: '1' }] },
    }),
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({
        scopes: { global: mocks.global, stores: [{ storeId: '3', permissions: ['UpdateMarket'] }] },
    }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope?: unknown; children: unknown }) => {
        mocks.providerScope = scope;
        return children;
    },
}));

import { SettingsStoreScope } from './settings-store-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(pickedStoreId?: string) {
    let settingsStore: SettingsStore | undefined;
    const root = createRoot(document.createElement('div'));
    act(() =>
        root.render(
            <SettingsStoreScope record="Market" pickedStoreId={pickedStoreId}>
                {store => {
                    settingsStore = store;
                    return null;
                }}
            </SettingsStoreScope>,
        ),
    );
    act(() => root.unmount());
    return settingsStore;
}

// OSS-2005 — Markets and Sales channels pick their Store on the page, whatever the Dashboard's scope
describe('SettingsStoreScope', () => {
    beforeEach(() => {
        mocks.canUseGlobal = true;
        mocks.global = ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'];
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.providerScope = 'no LocalScopeProvider';
    });

    it("runs the page of an administrator of all Stores in the global scope, in the Dashboard's Store", () => {
        expect(render()).toEqual({ needsStore: true, storeId: '2', ready: true });
        expect(mocks.providerScope).toEqual({ kind: 'GLOBAL' });
    });

    it('shows the Store picked on the page', () => {
        expect(render('3')?.storeId).toBe('3');
        expect(mocks.providerScope).toEqual({ kind: 'GLOBAL' });
    });

    // A global ReadSettings next to UpdateMarket in Store 3: the global scope would drop the write
    it("runs the page of a global reader in the picked Store's own scope", () => {
        mocks.global = ['ReadSettings'];
        expect(render('3')?.storeId).toBe('3');
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
    });

    it("leaves the page of a global reader without a picked Store in the Dashboard's scope", () => {
        mocks.global = ['ReadSettings'];
        expect(render()?.storeId).toBe('2');
        expect(mocks.providerScope).toBe('no LocalScopeProvider');
    });

    it("keeps an administrator of one Store in the Dashboard's scope", () => {
        mocks.canUseGlobal = false;
        mocks.global = [];
        expect(render('3')).toEqual({ needsStore: false, storeId: undefined, ready: true });
        expect(mocks.providerScope).toBe('no LocalScopeProvider');
    });
});
