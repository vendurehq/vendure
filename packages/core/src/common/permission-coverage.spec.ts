import { Permission } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import {
    getEntriesCoveringTarget,
    holdsAllPermissions,
    holdsAnyPermission,
    holdsPermissionInAnyScope,
    holdsSomePermissionFor,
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

    it('the global target is covered by the global entry only', () => {
        expect(getEntriesCoveringTarget(source, { kind: 'global' }).map(e => e.kind)).toEqual(['global']);
    });

    it('a Store target is covered by the global entry and its own Store entry', () => {
        expect(getEntriesCoveringTarget(source, { kind: 'store', storeId: 1 }).map(e => e.kind)).toEqual([
            'global',
            'store',
        ]);
        expect(
            holdsAnyPermission(source, [Permission.UpdateProduct], { kind: 'store', storeId: 1 }, []),
        ).toBe(false);
        expect(
            holdsAnyPermission(source, [Permission.UpdateProduct], { kind: 'store', storeId: '2' }, []),
        ).toBe(true);
    });

    it('a Seller target is covered by the global entry and its own Seller entry', () => {
        expect(holdsAnyPermission(source, [Permission.ReadAsset], { kind: 'seller', sellerId: 7 }, [])).toBe(
            true,
        );
        expect(holdsAnyPermission(source, [Permission.ReadAsset], { kind: 'store', storeId: 1 }, [])).toBe(
            false,
        );
        expect(holdsAnyPermission(source, [Permission.ReadOrder], { kind: 'seller', sellerId: 8 }, [])).toBe(
            true,
        );
    });

    it('a permission which does not apply at the entry scope is not held through that entry', () => {
        expect(
            holdsAnyPermission(source, [Permission.UpdateGlobalSettings], { kind: 'store', storeId: 1 }, []),
        ).toBe(false);
    });

    it('combines entries for holdsAllPermissions', () => {
        expect(
            holdsAllPermissions(
                source,
                [Permission.ReadOrder, Permission.ReadProduct],
                { kind: 'store', storeId: 1 },
                [],
            ),
        ).toBe(true);
        expect(
            holdsAllPermissions(
                source,
                [Permission.ReadOrder, Permission.ReadProduct],
                { kind: 'global' },
                [],
            ),
        ).toBe(false);
    });

    it('an empty list is held by holdsAllPermissions only with some permission for the target', () => {
        expect(holdsAllPermissions(source, [], { kind: 'store', storeId: 1 }, [])).toBe(true);
        const none: ScopedPermissions = {
            globalPermissions: [],
            storePermissions: [],
            sellerPermissions: [],
        };
        expect(holdsAllPermissions(none, [], { kind: 'store', storeId: 1 }, [])).toBe(false);
        expect(holdsAnyPermission(source, [], { kind: 'store', storeId: 1 }, [])).toBe(false);
        expect(holdsSomePermissionFor(none, { kind: 'global' })).toBe(false);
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
