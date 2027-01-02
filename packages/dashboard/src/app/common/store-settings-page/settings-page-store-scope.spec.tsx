import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SettingsPageStore } from './settings-page-store.js';

const mocks = vi.hoisted(() => ({
    canUseGlobal: true,
    // The global role assignments of an administrator of all Stores
    global: ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'],
    // The Store role assignments
    stores: [{ storeId: '3', permissions: ['UpdateMarket'] }],
    scope: { kind: 'STORE', storeId: '2' } as unknown,
    // The scope of the LocalScopeProvider around the page
    providerScope: 'no LocalScopeProvider' as unknown,
    onScopeChange: undefined as unknown,
    // Changes the Dashboard's scope
    setScope: () => {},
    // The administrator always works in all Stores
    isScopeFixed: false,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: mocks.scope,
        setScope: mocks.setScope,
        isScopeFixed: mocks.isScopeFixed,
        canUseGlobal: mocks.canUseGlobal,
        coverage: {
            global: mocks.global.length > 0,
            storeIds: mocks.stores.map(store => store.storeId),
            sellerIds: [],
        },
        stores: { items: [{ id: '1' }] },
    }),
}));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => 4 }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({
        scopes: { global: mocks.global, stores: mocks.stores },
    }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: (props: { scope?: unknown; onScopeChange?: unknown; children: unknown }) => {
        mocks.providerScope = props.scope;
        mocks.onScopeChange = props.onScopeChange;
        return props.children;
    },
}));

import { SettingsPageStoreScope } from './settings-page-store-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(pickedStoreId?: string) {
    let settingsPageStore: SettingsPageStore | undefined;
    const root = createRoot(document.createElement('div'));
    act(() =>
        root.render(
            <SettingsPageStoreScope record="Market" pickedStoreId={pickedStoreId}>
                {store => {
                    settingsPageStore = store;
                    return null;
                }}
            </SettingsPageStoreScope>,
        ),
    );
    act(() => root.unmount());
    return settingsPageStore;
}

// OSS-2005 — a new Market or Sales Channel picks its Store on the page, whatever the Dashboard's scope
describe('SettingsPageStoreScope', () => {
    beforeEach(() => {
        mocks.canUseGlobal = true;
        mocks.global = ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'];
        mocks.stores = [{ storeId: '3', permissions: ['UpdateMarket'] }];
        mocks.scope = { kind: 'STORE', storeId: '2' };
        mocks.providerScope = 'no LocalScopeProvider';
        mocks.isScopeFixed = false;
    });

    it("runs the page of an administrator of all Stores in the global scope, in the Dashboard's Store", () => {
        expect(render()).toEqual({ needsStore: true, picksStore: true, storeId: '2' });
        expect(mocks.providerScope).toEqual({ kind: 'GLOBAL' });
        // The scope of the page is fixed
        expect(mocks.onScopeChange).toBeUndefined();
    });

    it('uses the Store picked on the page', () => {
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
        // The provider stays, so that picking a Store keeps what the form holds
        expect(mocks.providerScope).toBeUndefined();
        // "Pick a Store to edit it" at a custom field changes the Dashboard's scope
        expect(mocks.onScopeChange).toBe(mocks.setScope);
    });

    it('offers no change of scope to a global reader who always works in all Stores', () => {
        mocks.global = ['ReadSettings'];
        mocks.scope = { kind: 'GLOBAL' };
        mocks.isScopeFixed = true;
        render();
        expect(mocks.providerScope).toBeUndefined();
        expect(mocks.onScopeChange).toBeUndefined();
    });

    it("keeps an administrator without a global role assignment in the Dashboard's scope for a Store they don't cover", () => {
        mocks.canUseGlobal = false;
        mocks.global = [];
        mocks.scope = { kind: 'STORE', storeId: '3' };
        expect(render('5')).toEqual({
            needsStore: false,
            picksStore: false,
            storeId: undefined,
        });
        expect(mocks.providerScope).toBeUndefined();
    });

    // The page of Store 3 links to its Markets while the Dashboard works in Store 4
    it("runs the page of an administrator of several Stores in the picked Store's scope, without a field", () => {
        mocks.canUseGlobal = false;
        mocks.global = [];
        mocks.stores = [
            { storeId: '3', permissions: ['ReadSettings', 'ReadMarket'] },
            { storeId: '4', permissions: ['ReadSettings', 'ReadMarket'] },
        ];
        mocks.scope = { kind: 'STORE', storeId: '4' };
        expect(render('3')).toEqual({ needsStore: false, picksStore: false, storeId: '3' });
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '3' });
    });
});
