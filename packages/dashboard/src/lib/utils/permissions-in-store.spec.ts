import { describe, expect, it } from 'vitest';

import {
    allowedPermissionsAt,
    hasAllowedPermissionInStore,
    PermissionScopesByName,
    UserScopes,
} from './permissions-in-store.js';

// The tags the server reports for these permissions: UpdateGlobalSettings applies only globally,
// UpdateSettings in a Store too, and UpdateProduct for a Seller as well.
const scopesByName: PermissionScopesByName = new Map([
    ['UpdateGlobalSettings', ['GLOBAL']],
    ['UpdateSettings', ['GLOBAL', 'STORE']],
    ['UpdateCatalog', ['GLOBAL', 'STORE', 'SELLER']],
    ['UpdateProduct', ['GLOBAL', 'STORE', 'SELLER']],
    ['UpdateFacet', ['GLOBAL', 'STORE']],
]);

const storeAdmin: UserScopes = {
    global: [],
    stores: [{ storeId: '2', permissions: ['UpdateSettings', 'UpdateCatalog'] }],
};
const globalAdmin: UserScopes = { global: ['UpdateSettings'], stores: [] };

describe('allowedPermissionsAt()', () => {
    it('drops an aggregate listed with a specific permission which does not apply', () => {
        expect(
            allowedPermissionsAt(['UpdateSettings', 'UpdateGlobalSettings'], 'STORE', scopesByName),
        ).toEqual([]);
    });

    it('keeps an aggregate listed with specific permissions which all apply', () => {
        expect(allowedPermissionsAt(['UpdateCatalog', 'UpdateProduct'], 'STORE', scopesByName)).toEqual([
            'UpdateCatalog',
            'UpdateProduct',
        ]);
    });

    it('keeps only the specific permission where another one does not apply', () => {
        expect(
            allowedPermissionsAt(['UpdateCatalog', 'UpdateProduct', 'UpdateFacet'], 'SELLER', scopesByName),
        ).toEqual(['UpdateProduct']);
    });

    it('limits an aggregate listed alone by its own tags only', () => {
        expect(allowedPermissionsAt(['UpdateSettings'], 'STORE', scopesByName)).toEqual(['UpdateSettings']);
    });

    it('treats a permission without tags as applying everywhere, as the server does', () => {
        expect(allowedPermissionsAt(['UpdateSettings', 'MyPluginPermission'], 'STORE', scopesByName)).toEqual(
            ['UpdateSettings', 'MyPluginPermission'],
        );
    });
});

describe('hasAllowedPermissionInStore()', () => {
    // The Update button of the Global Settings page, which needs updateGlobalSettings' permissions
    it('refuses the global settings update to a Store admin with UpdateSettings', () => {
        expect(
            hasAllowedPermissionInStore(
                storeAdmin,
                '2',
                ['UpdateSettings', 'UpdateGlobalSettings'],
                scopesByName,
            ),
        ).toBe(false);
    });

    it('allows the global settings update to a global UpdateSettings holder', () => {
        expect(
            hasAllowedPermissionInStore(
                globalAdmin,
                '2',
                ['UpdateSettings', 'UpdateGlobalSettings'],
                scopesByName,
            ),
        ).toBe(true);
    });

    it('allows an operation the Store assignment covers in its own Store only', () => {
        expect(hasAllowedPermissionInStore(storeAdmin, '2', ['UpdateSettings'], scopesByName)).toBe(true);
        expect(hasAllowedPermissionInStore(storeAdmin, '3', ['UpdateSettings'], scopesByName)).toBe(false);
    });

    it('allows nothing without scopes', () => {
        expect(hasAllowedPermissionInStore(undefined, '2', ['UpdateSettings'], scopesByName)).toBe(false);
    });
});
