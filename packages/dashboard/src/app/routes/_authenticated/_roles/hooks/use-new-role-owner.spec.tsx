import { WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import type { UserScopes } from '@/vdb/utils/permissions-in-store.js';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    scopes: undefined as UserScopes | undefined,
}));

vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ scopes: mocks.scopes }) }));
vi.mock('@/vdb/hooks/use-permission-scopes-by-name.js', () => ({
    usePermissionScopesByName: () => new Map([['CreateRole', ['GLOBAL', 'STORE', 'SELLER']]]),
}));

import { useNewRoleOwner } from './use-new-role-owner.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderOwner() {
    let result: ReturnType<typeof useNewRoleOwner> | undefined;
    function Probe() {
        result = useNewRoleOwner();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    return { current: () => result!, unmount: () => act(() => root.unmount()) };
}

describe('useNewRoleOwner().requestHeaders', () => {
    const { storeHeaderKey, sellerHeaderKey } = uiConfig.api;

    beforeEach(() => {
        mocks.scopes = undefined;
    });

    it('creates a shared Role without scope headers for a global administrator', () => {
        mocks.scopes = { global: ['CreateRole'], stores: [{ storeId: '2', permissions: [] }] };
        const owner = renderOwner();
        expect(owner.current().canCreate).toBe(true);
        expect(owner.current().requestHeaders()).toEqual(WITHOUT_SCOPE_HEADERS);
        owner.unmount();
    });

    it('creates the Role in the only Store where the administrator may create Roles', () => {
        mocks.scopes = {
            global: [],
            stores: [
                { storeId: '2', permissions: ['CreateRole'] },
                { storeId: '3', permissions: ['ReadOrder'] },
            ],
        };
        const owner = renderOwner();
        expect(owner.current().owner).toEqual({ kind: 'STORE', storeId: '2' });
        expect(owner.current().requestHeaders()).toEqual({ [storeHeaderKey]: '2' });
        owner.unmount();
    });

    it('creates the Role in the only Seller where the administrator may create Roles', () => {
        mocks.scopes = {
            global: [],
            stores: [],
            sellers: [{ sellerId: '9', permissions: ['CreateRole'] }],
        };
        const owner = renderOwner();
        expect(owner.current().owner).toEqual({ kind: 'SELLER', sellerId: '9' });
        expect(owner.current().requestHeaders()).toEqual({ [sellerHeaderKey]: '9' });
        owner.unmount();
    });

    it('sends no headers until a Store is picked, then those of the Store picked', () => {
        mocks.scopes = {
            global: [],
            stores: [
                { storeId: '2', permissions: ['CreateRole'] },
                { storeId: '3', permissions: ['CreateRole'] },
            ],
        };
        const owner = renderOwner();
        expect(owner.current().isComplete).toBe(false);
        expect(owner.current().requestHeaders()).toBeUndefined();
        act(() => owner.current().setOwner({ kind: 'STORE', storeId: '3' }));
        expect(owner.current().requestHeaders()).toEqual({ [storeHeaderKey]: '3' });
        owner.unmount();
    });

    it('cannot create a Role without CreateRole anywhere', () => {
        mocks.scopes = { global: [], stores: [{ storeId: '2', permissions: ['ReadOrder'] }] };
        const owner = renderOwner();
        expect(owner.current().canCreate).toBe(false);
        expect(owner.current().requestHeaders()).toBeUndefined();
        owner.unmount();
    });
});
