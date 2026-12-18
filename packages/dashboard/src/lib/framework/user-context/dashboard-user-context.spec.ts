import { describe, expect, it, vi } from 'vitest';

import { buildDashboardUserContext, type DashboardRoleScope } from './dashboard-user-context.js';

const role = (code: string, scopes: DashboardRoleScope[] = [{ kind: 'STORE', storeId: '1' }]) => ({
    id: `role-${code}`,
    code,
    description: code,
    scopes,
});

const administrator = (roles = [role('floor-staff')]) => ({
    id: 'admin-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    emailAddress: 'ada@example.com',
    user: { id: 'user-1', identifier: 'ada', roles },
});

describe('buildDashboardUserContext', () => {
    it('returns empty collections when logged out', () => {
        const ctx = buildDashboardUserContext({
            administrator: undefined,
            hasPermissions: () => false,
        });
        expect(ctx.administrator).toBeUndefined();
        expect(ctx.roles).toEqual([]);
        expect(ctx.scope).toBeUndefined();
        expect(ctx.store).toBeUndefined();
        expect(ctx.market).toBeUndefined();
        expect(ctx.seller).toBeUndefined();
        expect(ctx.isSuperAdmin).toBe(false);
    });

    it('exposes roles unscoped, including roles from non-active stores and sellers', () => {
        const ctx = buildDashboardUserContext({
            administrator: administrator([role('seller', [{ kind: 'SELLER', sellerId: '2' }])]),
            scope: { kind: 'STORE', storeId: '1' },
            hasPermissions: () => true,
        });
        expect(ctx.roles.map(r => r.code)).toEqual(['seller']);
        expect(ctx.roles[0].scopes).toEqual([{ kind: 'SELLER', sellerId: '2' }]);
        expect(ctx.scope).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('detects the SuperAdmin role by code', () => {
        const ctx = buildDashboardUserContext({
            // The literal wire value, pinned on purpose: this is the code the server
            // ships the SuperAdmin role with.
            administrator: administrator([role('__super_admin_role__', [{ kind: 'GLOBAL' }])]),
            hasPermissions: () => true,
        });
        expect(ctx.isSuperAdmin).toBe(true);
    });

    it('merges custom fields onto the administrator', () => {
        const ctx = buildDashboardUserContext({
            administrator: administrator(),
            customFields: { isFloorStaff: true },
            hasPermissions: () => true,
        });
        expect(ctx.administrator?.customFields?.isFloorStaff).toBe(true);
    });

    it('passes hasPermissions through', () => {
        const hasPermissions = vi.fn().mockReturnValue(true);
        const ctx = buildDashboardUserContext({
            administrator: administrator(),
            hasPermissions,
        });
        expect(ctx.hasPermissions(['ReadOrder'])).toBe(true);
        expect(hasPermissions).toHaveBeenCalledWith(['ReadOrder']);
    });
});
