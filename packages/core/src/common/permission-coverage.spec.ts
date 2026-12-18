import { Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import {
    getEntriesCoveringTarget,
    holdsAllPermissions,
    holdsAnyPermission,
    holdsPermissionInAnyScope,
    holdsSomePermissionFor,
    scopeAsTarget,
    ScopedPermissions,
} from './permission-coverage';

describe('permission coverage', () => {
    const source: ScopedPermissions = {
        globalPermissions: [Permission.ReadOrder],
        storePermissions: [
            { storeId: 1, permissions: [Permission.ReadProduct, Permission.UpdateGlobalSettings] },
            { storeId: 2, permissions: [Permission.UpdateProduct] },
        ],
        sellerPermissions: [{ sellerId: 7, permissions: [Permission.ReadAsset] }],
    };

    it('scopeAsTarget names exactly the scope of an assignment', () => {
        expect(scopeAsTarget({ storeId: null, sellerId: null })).toBe('global');
        expect(scopeAsTarget({ storeId: 3, sellerId: null })).toEqual({ storeId: 3 });
        expect(scopeAsTarget({ storeId: null, sellerId: 4 })).toEqual({ sellerId: 4 });
    });

    it('the global target is covered by the global entry only', () => {
        expect(getEntriesCoveringTarget(source, 'global').map(e => e.kind)).toEqual(['global']);
    });

    it('a Store target is covered by the global entry and its own Store entry', () => {
        expect(getEntriesCoveringTarget(source, { storeId: 1 }).map(e => e.kind)).toEqual([
            'global',
            'store',
        ]);
        expect(holdsAnyPermission(source, [Permission.UpdateProduct], { storeId: 1 }, [])).toBe(false);
        expect(holdsAnyPermission(source, [Permission.UpdateProduct], { storeId: '2' }, [])).toBe(true);
    });

    it('a Seller target is covered by the global entry and its own Seller entry', () => {
        expect(holdsAnyPermission(source, [Permission.ReadAsset], { sellerId: 7 }, [])).toBe(true);
        expect(holdsAnyPermission(source, [Permission.ReadAsset], { storeId: 1 }, [])).toBe(false);
        expect(holdsAnyPermission(source, [Permission.ReadOrder], { sellerId: 8 }, [])).toBe(true);
    });

    it('a permission which does not apply at the entry scope is not held through that entry', () => {
        expect(holdsAnyPermission(source, [Permission.UpdateGlobalSettings], { storeId: 1 }, [])).toBe(false);
    });

    it('combines entries for holdsAllPermissions', () => {
        expect(
            holdsAllPermissions(source, [Permission.ReadOrder, Permission.ReadProduct], { storeId: 1 }, []),
        ).toBe(true);
        expect(
            holdsAllPermissions(source, [Permission.ReadOrder, Permission.ReadProduct], 'global', []),
        ).toBe(false);
    });

    it('an empty list is held by holdsAllPermissions only with some permission for the target', () => {
        expect(holdsAllPermissions(source, [], { storeId: 1 }, [])).toBe(true);
        const none: ScopedPermissions = {
            globalPermissions: [],
            storePermissions: [],
            sellerPermissions: [],
        };
        expect(holdsAllPermissions(none, [], { storeId: 1 }, [])).toBe(false);
        expect(holdsAnyPermission(source, [], { storeId: 1 }, [])).toBe(false);
        expect(holdsSomePermissionFor(none, 'global')).toBe(false);
    });

    it('holdsPermissionInAnyScope checks global, store, and seller permissions', () => {
        expect(holdsPermissionInAnyScope(source, Permission.ReadOrder)).toBe(true);
        expect(holdsPermissionInAnyScope(source, Permission.UpdateProduct)).toBe(true);
        expect(holdsPermissionInAnyScope(source, Permission.ReadAsset)).toBe(true);
        expect(holdsPermissionInAnyScope(source, Permission.DeleteOrder)).toBe(false);
        const none: ScopedPermissions = {
            globalPermissions: [],
            storePermissions: [],
            sellerPermissions: [],
        };
        expect(holdsPermissionInAnyScope(none, Permission.Authenticated)).toBe(false);
    });
});
