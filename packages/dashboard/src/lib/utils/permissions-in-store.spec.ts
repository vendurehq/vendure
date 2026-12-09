import { describe, expect, it } from 'vitest';

import {
    allowedPermissionsAt,
    getPermissionsInScope,
    hasAllowedPermissionInScope,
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

describe('getPermissionsInScope()', () => {
    const scopes: UserScopes = {
        global: ['ReadSettings'],
        stores: [{ storeId: '2', permissions: ['UpdateProduct'] }],
        sellers: [{ sellerId: '7', permissions: ['ReadOrder'] }],
    };

    it('holds only the global permissions in a global scope', () => {
        expect([...getPermissionsInScope(scopes, { kind: 'GLOBAL' })]).toEqual(['ReadSettings']);
        expect([...getPermissionsInScope(scopes, undefined)]).toEqual(['ReadSettings']);
    });

    it("adds the Store's permissions in a Store scope", () => {
        expect([...getPermissionsInScope(scopes, { kind: 'STORE', storeId: '2' })]).toEqual([
            'ReadSettings',
            'UpdateProduct',
        ]);
        expect([...getPermissionsInScope(scopes, { kind: 'STORE', storeId: '3' })]).toEqual(['ReadSettings']);
    });

    it("adds the Seller's permissions in a Seller scope, also in a Store", () => {
        expect([...getPermissionsInScope(scopes, { kind: 'SELLER', sellerId: '7', storeId: '2' })]).toEqual([
            'ReadSettings',
            'ReadOrder',
        ]);
    });
});

describe('hasAllowedPermissionInScope()', () => {
    const scopes: UserScopes = {
        global: [],
        stores: [{ storeId: '2', permissions: ['UpdateSettings', 'UpdateFacet'] }],
        sellers: [{ sellerId: '7', permissions: ['UpdateProduct', 'UpdateFacet'] }],
    };

    it('allows a global holder in every scope', () => {
        expect(
            hasAllowedPermissionInScope(globalAdmin, { kind: 'GLOBAL' }, ['UpdateSettings'], scopesByName),
        ).toBe(true);
        expect(
            hasAllowedPermissionInScope(
                globalAdmin,
                { kind: 'SELLER', sellerId: '7' },
                ['UpdateSettings'],
                scopesByName,
            ),
        ).toBe(true);
    });

    it('checks only global assignments in a global scope', () => {
        expect(hasAllowedPermissionInScope(scopes, { kind: 'GLOBAL' }, ['UpdateFacet'], scopesByName)).toBe(
            false,
        );
    });

    it('allows a Store assignment in its Store', () => {
        expect(
            hasAllowedPermissionInScope(
                scopes,
                { kind: 'STORE', storeId: '2' },
                ['UpdateFacet'],
                scopesByName,
            ),
        ).toBe(true);
        expect(
            hasAllowedPermissionInScope(
                scopes,
                { kind: 'STORE', storeId: '3' },
                ['UpdateFacet'],
                scopesByName,
            ),
        ).toBe(false);
    });

    it('drops a global-only permission at Store scope', () => {
        expect(
            hasAllowedPermissionInScope(
                scopes,
                { kind: 'STORE', storeId: '2' },
                ['UpdateSettings', 'UpdateGlobalSettings'],
                scopesByName,
            ),
        ).toBe(false);
    });

    it('allows a Seller assignment only with permissions which apply to a Seller', () => {
        expect(
            hasAllowedPermissionInScope(
                scopes,
                { kind: 'SELLER', sellerId: '7' },
                ['UpdateProduct'],
                scopesByName,
            ),
        ).toBe(true);
        // UpdateFacet does not apply at Seller scope
        expect(
            hasAllowedPermissionInScope(
                scopes,
                { kind: 'SELLER', sellerId: '7' },
                ['UpdateFacet'],
                scopesByName,
            ),
        ).toBe(false);
    });
});
