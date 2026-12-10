import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useAuthMock = vi.hoisted(() => vi.fn());
const useScopeMock = vi.hoisted(() => vi.fn());
const usePermissionsMock = vi.hoisted(() => vi.fn());
const useAdminCustomFieldsMock = vi.hoisted(() => vi.fn());

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: useAuthMock }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({ usePermissions: usePermissionsMock }));
vi.mock('@/vdb/hooks/use-admin-custom-fields.js', () => ({
    useAdminCustomFields: useAdminCustomFieldsMock,
}));

import { useDashboardUserContext } from './use-dashboard-user-context.js';

type HookResult = ReturnType<typeof useDashboardUserContext>;

const administrator = {
    id: 'admin-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    emailAddress: 'ada@example.com',
    user: {
        id: 'user-1',
        identifier: 'ada',
        roleAssignments: [
            {
                scope: { kind: 'STORE', storeId: 'store-2', sellerId: null },
                role: { id: 'role-1', code: 'floor-staff', description: 'Floor staff' },
            },
        ],
    },
};

const activeScope = { kind: 'STORE' as const, storeId: 'store-2' };
const activeMarket = {
    id: 'market-2',
    code: 'store',
    currencyCode: 'USD',
    defaultLanguageCode: 'en',
    availableLanguageCodes: ['en'],
    pricesIncludeTax: false,
    defaultTaxZone: { id: 'zone-1' },
};
const activeStore = {
    id: 'store-2',
    code: 'store',
    defaultLanguageCode: 'en',
    trackInventory: true,
    outOfStockThreshold: 0,
    defaultMarket: activeMarket,
    defaultSalesChannel: { id: 'sc-2', token: 'store' },
};

let result: HookResult | undefined;
let probeOptions: Parameters<typeof useDashboardUserContext>[0];

// Defined once so a re-render reconciles the same instance instead of remounting.
function Probe() {
    result = useDashboardUserContext(probeOptions);
    return null;
}

describe('useDashboardUserContext', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    async function render() {
        await act(async () => {
            root.render(<Probe />);
        });
    }

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        result = undefined;
        probeOptions = undefined;
        useAuthMock.mockReturnValue({ user: administrator });
        useScopeMock.mockReturnValue({
            scope: activeScope,
            store: activeStore,
            market: activeMarket,
            seller: undefined,
        });
        usePermissionsMock.mockReturnValue({ hasPermissions: () => true });
        useAdminCustomFieldsMock.mockReturnValue({ customFields: undefined, ready: true });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.clearAllMocks();
    });

    it('loads administrator custom fields by default', async () => {
        await render();

        expect(useAdminCustomFieldsMock).toHaveBeenCalledWith({ enabled: true });
    });

    it('passes the opt-out through so no request is made', async () => {
        probeOptions = { includeCustomFields: false };

        await render();

        expect(useAdminCustomFieldsMock).toHaveBeenCalledWith({ enabled: false });
    });

    it('composes the administrator and their roles', async () => {
        await render();

        expect(result?.ctx.administrator?.id).toBe('admin-1');
        expect(result?.ctx.roles.map(role => role.code)).toEqual(['floor-staff']);
    });

    it('groups the assignments of a role into its scopes', async () => {
        const role = { id: 'role-1', code: 'floor-staff', description: 'Floor staff' };
        useAuthMock.mockReturnValue({
            user: {
                ...administrator,
                user: {
                    ...administrator.user,
                    roleAssignments: [
                        { scope: { kind: 'STORE', storeId: 'store-1', sellerId: null }, role },
                        { scope: { kind: 'STORE', storeId: 'store-2', sellerId: null }, role },
                        { scope: { kind: 'SELLER', storeId: null, sellerId: 'seller-1' }, role },
                    ],
                },
            },
        });
        await render();

        expect(result?.ctx.roles).toEqual([
            {
                ...role,
                scopes: [
                    { kind: 'STORE', storeId: 'store-1' },
                    { kind: 'STORE', storeId: 'store-2' },
                    { kind: 'SELLER', sellerId: 'seller-1' },
                ],
            },
        ]);
    });

    it('records global role assignments with GLOBAL scope', async () => {
        const superAdminRole = { id: 'role-sa', code: '__super_admin_role__', description: 'SuperAdmin' };
        useAuthMock.mockReturnValue({
            user: {
                ...administrator,
                user: {
                    ...administrator.user,
                    roleAssignments: [
                        { scope: { kind: 'GLOBAL', storeId: null, sellerId: null }, role: superAdminRole },
                    ],
                },
            },
        });
        await render();

        expect(result?.ctx.isSuperAdmin).toBe(true);
        expect(result?.ctx.roles[0].scopes).toEqual([{ kind: 'GLOBAL' }]);
    });

    it('exposes the active scope, store, market, and seller from useScope', async () => {
        const activeSeller = { id: 'seller-1', name: 'Acme Seller' };
        useScopeMock.mockReturnValue({
            scope: { kind: 'SELLER', sellerId: 'seller-1', storeId: 'store-2' },
            store: activeStore,
            market: activeMarket,
            seller: activeSeller,
        });

        await render();

        expect(result?.ctx.scope).toEqual({ kind: 'SELLER', sellerId: 'seller-1', storeId: 'store-2' });
        expect(result?.ctx.store).toBe(activeStore);
        expect(result?.ctx.market).toBe(activeMarket);
        expect(result?.ctx.seller).toBe(activeSeller);
    });

    it('merges administrator custom fields once they have loaded', async () => {
        useAdminCustomFieldsMock.mockReturnValue({
            customFields: { isFloorStaff: true },
            ready: true,
        });

        await render();

        expect(result?.ctx.administrator?.customFields).toEqual({ isFloorStaff: true });
    });

    it('reports not ready while custom fields are still loading', async () => {
        useAdminCustomFieldsMock.mockReturnValue({ customFields: undefined, ready: false });

        await render();

        expect(result?.ready).toBe(false);
        expect(result?.ctx.administrator?.customFields).toBeUndefined();
    });

    it('returns an empty context when logged out', async () => {
        useAuthMock.mockReturnValue({ user: undefined });
        useScopeMock.mockReturnValue({
            scope: undefined,
            store: undefined,
            market: undefined,
            seller: undefined,
        });

        await render();

        expect(result?.ctx.administrator).toBeUndefined();
        expect(result?.ctx.roles).toEqual([]);
        expect(result?.ctx.scope).toBeUndefined();
        expect(result?.ctx.store).toBeUndefined();
    });

    it('keeps the context reference stable across re-renders with unchanged inputs', async () => {
        // Every visibility rule re-runs when the context identity changes.
        await render();
        const first = result?.ctx;

        await render();

        expect(result?.ctx).toBe(first);
    });
});
