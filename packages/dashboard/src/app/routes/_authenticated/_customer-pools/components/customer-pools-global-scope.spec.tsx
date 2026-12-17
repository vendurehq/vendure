import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    // The permissions of the administrator's global role assignments
    globalPermissions: ['ReadCustomerPool'] as string[],
    permissionsLoaded: true,
    // The scope of the LocalScopeProvider around the children
    providerScope: 'no LocalScopeProvider' as unknown,
}));

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: mocks.permissionsLoaded,
        hasGlobalPermissions: (permissions: string[]) =>
            permissions.some(permission => mocks.globalPermissions.includes(permission)),
    }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope?: unknown; children: unknown }) => {
        mocks.providerScope = scope;
        return children;
    },
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));

import { canReadCustomerPools, CustomerPoolsGlobalScope } from './customer-pools-global-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render() {
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() =>
        root.render(
            <CustomerPoolsGlobalScope>
                <span data-testid="pools" />
            </CustomerPoolsGlobalScope>,
        ),
    );
    const result = {
        pools: container.querySelector('[data-testid="pools"]'),
        note: container.querySelector('[data-testid="customer-pools-global-scope"]'),
    };
    act(() => root.unmount());
    return result;
}

// OSS-2005 — customer pools work in All Stores, whatever the Dashboard's scope
describe('CustomerPoolsGlobalScope', () => {
    beforeEach(() => {
        mocks.globalPermissions = ['ReadCustomerPool'];
        mocks.permissionsLoaded = true;
        mocks.providerScope = 'no LocalScopeProvider';
    });

    it('shows the pools in the global scope to a global role which reads them', () => {
        const { pools, note } = render();
        expect(pools).not.toBeNull();
        expect(note).toBeNull();
        expect(mocks.providerScope).toEqual({ kind: 'GLOBAL' });
    });

    it('shows a note to an administrator whose global role does not read customer pools', () => {
        mocks.globalPermissions = ['ReadSettings'];
        const { pools, note } = render();
        expect(pools).toBeNull();
        expect(note).not.toBeNull();
    });

    it('shows nothing while the permissions load', () => {
        mocks.permissionsLoaded = false;
        const { pools, note } = render();
        expect(pools).toBeNull();
        expect(note).toBeNull();
    });
});

// The detail route's loader checks the same permission, so a Store administrator's deep link gets
// the note instead of the server's refusal
describe('canReadCustomerPools', () => {
    it('reads the global role assignments only', () => {
        expect(canReadCustomerPools({ global: ['ReadCustomerPool'], stores: [] })).toBe(true);
        expect(
            canReadCustomerPools({
                global: ['ReadSettings'],
                stores: [{ storeId: '1', permissions: ['ReadCustomerPool'] }],
            }),
        ).toBe(false);
        expect(canReadCustomerPools(undefined)).toBe(false);
    });
});
