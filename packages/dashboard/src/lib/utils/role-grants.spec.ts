import { describe, expect, it } from 'vitest';

import { PermissionScopesByName, UserScopes } from './permissions-in-store.js';
import {
    defaultGrantScopes,
    defaultScopeKind,
    grantableEntityIds,
    GrantableRole,
    grantRefusalAt,
    listedEntityIds,
    permissionAppliesAt,
    scopeKindOptions,
    toRoleScope,
} from './role-grants.js';

const scopesByName: PermissionScopesByName = new Map([
    ['UpdateGlobalSettings', ['GLOBAL']],
    ['ReadCatalog', ['GLOBAL', 'STORE', 'SELLER']],
    ['ReadOrder', ['GLOBAL', 'STORE', 'SELLER']],
    ['UpdateSettings', ['GLOBAL', 'STORE']],
]);

const sharedRole: GrantableRole = { id: '1', permissions: ['ReadCatalog'], owner: { kind: 'GLOBAL' } };
const settingsRole: GrantableRole = {
    id: '2',
    permissions: ['UpdateSettings', 'UpdateGlobalSettings'],
    owner: { kind: 'GLOBAL' },
};
const storeOwnedRole: GrantableRole = {
    id: '3',
    permissions: ['ReadCatalog'],
    owner: { kind: 'STORE', storeId: '7' },
};
const sellerOwnedRole: GrantableRole = {
    id: '4',
    permissions: ['ReadOrder'],
    owner: { kind: 'SELLER', sellerId: '9' },
};
const superAdminRole: GrantableRole = { id: '5', permissions: ['SuperAdmin'], owner: { kind: 'GLOBAL' } };

const globalAdmin: UserScopes = {
    global: ['SuperAdmin', 'ReadCatalog', 'ReadOrder', 'UpdateSettings', 'UpdateGlobalSettings'],
    stores: [],
    sellers: [],
};
const storeAdmin: UserScopes = {
    global: [],
    stores: [
        { storeId: '7', permissions: ['ReadCatalog', 'UpdateSettings'] },
        { storeId: '8', permissions: ['ReadOrder'] },
    ],
    sellers: [{ sellerId: '9', permissions: ['ReadOrder'] }],
};

describe('grantRefusalAt', () => {
    it('lets a global admin grant a shared role at every scope', () => {
        expect(grantRefusalAt(sharedRole, { kind: 'GLOBAL' }, globalAdmin, scopesByName)).toBeUndefined();
        expect(
            grantRefusalAt(sharedRole, { kind: 'STORE', storeId: '42' }, globalAdmin, scopesByName),
        ).toBeUndefined();
        expect(
            grantRefusalAt(sharedRole, { kind: 'SELLER', sellerId: '9' }, globalAdmin, scopesByName),
        ).toBeUndefined();
    });

    it('needs every permission of the role at the scope', () => {
        expect(grantRefusalAt(sharedRole, { kind: 'GLOBAL' }, storeAdmin, scopesByName)).toBe(
            'MISSING_PERMISSIONS',
        );
        expect(
            grantRefusalAt(sharedRole, { kind: 'STORE', storeId: '7' }, storeAdmin, scopesByName),
        ).toBeUndefined();
        expect(grantRefusalAt(sharedRole, { kind: 'STORE', storeId: '8' }, storeAdmin, scopesByName)).toBe(
            'MISSING_PERMISSIONS',
        );
    });

    it('does not need a global-only permission for a Store grant', () => {
        expect(
            grantRefusalAt(settingsRole, { kind: 'STORE', storeId: '7' }, storeAdmin, scopesByName),
        ).toBeUndefined();
        expect(grantRefusalAt(settingsRole, { kind: 'GLOBAL' }, storeAdmin, scopesByName)).toBe(
            'MISSING_PERMISSIONS',
        );
    });

    it('grants a Store- or Seller-owned role only at its owner', () => {
        expect(
            grantRefusalAt(storeOwnedRole, { kind: 'STORE', storeId: '7' }, globalAdmin, scopesByName),
        ).toBeUndefined();
        expect(
            grantRefusalAt(storeOwnedRole, { kind: 'STORE', storeId: '8' }, globalAdmin, scopesByName),
        ).toBe('OWNED_ELSEWHERE');
        expect(grantRefusalAt(storeOwnedRole, { kind: 'GLOBAL' }, globalAdmin, scopesByName)).toBe(
            'OWNED_ELSEWHERE',
        );
        expect(
            grantRefusalAt(sellerOwnedRole, { kind: 'SELLER', sellerId: '9' }, storeAdmin, scopesByName),
        ).toBeUndefined();
        expect(
            grantRefusalAt(sellerOwnedRole, { kind: 'STORE', storeId: '8' }, storeAdmin, scopesByName),
        ).toBe('OWNED_ELSEWHERE');
    });

    it('grants the SuperAdmin role globally only, and never to an API key', () => {
        expect(grantRefusalAt(superAdminRole, { kind: 'GLOBAL' }, globalAdmin, scopesByName)).toBeUndefined();
        expect(
            grantRefusalAt(superAdminRole, { kind: 'STORE', storeId: '7' }, globalAdmin, scopesByName),
        ).toBe('GLOBAL_ONLY');
        expect(
            grantRefusalAt(superAdminRole, { kind: 'GLOBAL' }, globalAdmin, scopesByName, {
                forApiKey: true,
            }),
        ).toBe('NOT_FOR_API_KEY');
    });
});

describe('grantableEntityIds', () => {
    it('returns ALL when the global permissions cover the role, without listing Stores', () => {
        expect(grantableEntityIds(sharedRole, 'STORE', globalAdmin, scopesByName)).toBe('ALL');
        expect(grantableEntityIds(sharedRole, 'SELLER', globalAdmin, scopesByName)).toBe('ALL');
    });

    it('lists the own Stores where the role can be granted', () => {
        expect(grantableEntityIds(sharedRole, 'STORE', storeAdmin, scopesByName)).toEqual(['7']);
        expect(grantableEntityIds(sharedRole, 'SELLER', storeAdmin, scopesByName)).toEqual([]);
    });

    it('lists only the owner of an owned role', () => {
        expect(grantableEntityIds(storeOwnedRole, 'STORE', globalAdmin, scopesByName)).toEqual(['7']);
        expect(grantableEntityIds(storeOwnedRole, 'SELLER', globalAdmin, scopesByName)).toEqual([]);
        expect(grantableEntityIds(sellerOwnedRole, 'SELLER', storeAdmin, scopesByName)).toEqual(['9']);
    });

    it('lists nothing for the SuperAdmin role', () => {
        expect(grantableEntityIds(superAdminRole, 'STORE', globalAdmin, scopesByName)).toEqual([]);
    });

    it('scales with the own assignments, not the number of Stores', () => {
        const manyStores: UserScopes = {
            global: [],
            stores: Array.from({ length: 3000 }, (_, i) => ({
                storeId: String(i + 1),
                permissions: i % 2 === 0 ? ['ReadCatalog'] : [],
            })),
        };
        const ids = grantableEntityIds(sharedRole, 'STORE', manyStores, scopesByName);
        expect(ids).toHaveLength(1500);
    });
});

describe('permissionAppliesAt', () => {
    it('applies every permission globally, and only the tagged ones in a Store or for a Seller', () => {
        expect(permissionAppliesAt('UpdateGlobalSettings', 'GLOBAL', scopesByName)).toBe(true);
        expect(permissionAppliesAt('UpdateGlobalSettings', 'STORE', scopesByName)).toBe(false);
        expect(permissionAppliesAt('UpdateSettings', 'SELLER', scopesByName)).toBe(false);
        expect(permissionAppliesAt('ReadOrder', 'SELLER', scopesByName)).toBe(true);
        expect(permissionAppliesAt('SomePluginPermission', 'STORE', scopesByName)).toBe(true);
    });
});

describe('scopeKindOptions', () => {
    it('offers every kind to a global admin', () => {
        expect(scopeKindOptions(sharedRole, globalAdmin, scopesByName)).toEqual([
            { kind: 'GLOBAL', refusal: undefined },
            { kind: 'STORE' },
            { kind: 'SELLER' },
        ]);
    });

    it('refuses all Stores to a Store admin, and the kinds where they hold nothing', () => {
        // The store admin holds ReadCatalog in Store 7 only, and no Seller permission covers it
        expect(scopeKindOptions(sharedRole, storeAdmin, scopesByName)).toEqual([
            { kind: 'GLOBAL', refusal: 'MISSING_PERMISSIONS' },
            { kind: 'STORE' },
            { kind: 'SELLER', refusal: 'MISSING_PERMISSIONS' },
        ]);
    });

    it('offers an owned role only at its owner kind', () => {
        expect(scopeKindOptions(sellerOwnedRole, globalAdmin, scopesByName)).toEqual([
            { kind: 'GLOBAL', refusal: 'OWNED_ELSEWHERE' },
            { kind: 'STORE', refusal: 'OWNED_ELSEWHERE' },
            { kind: 'SELLER' },
        ]);
    });

    it('offers the SuperAdmin role globally only, and never to an API key', () => {
        expect(scopeKindOptions(superAdminRole, globalAdmin, scopesByName)).toEqual([
            { kind: 'GLOBAL', refusal: undefined },
            { kind: 'STORE', refusal: 'GLOBAL_ONLY' },
            { kind: 'SELLER', refusal: 'GLOBAL_ONLY' },
        ]);
        expect(
            scopeKindOptions(superAdminRole, globalAdmin, scopesByName, { forApiKey: true }).every(
                option => option.refusal === 'NOT_FOR_API_KEY',
            ),
        ).toBe(true);
    });
});

describe('listedEntityIds', () => {
    it('pages through every Store when the global permissions cover the role', () => {
        expect(listedEntityIds(sharedRole, 'STORE', globalAdmin, scopesByName)).toBe('ALL');
    });

    it("lists a Store admin's own Stores, including those where the role is refused", () => {
        expect(listedEntityIds(sharedRole, 'STORE', storeAdmin, scopesByName)).toEqual(['7', '8']);
    });

    it('lists the owner of an owned role to a global admin, who has no own Stores', () => {
        expect(listedEntityIds(storeOwnedRole, 'STORE', globalAdmin, scopesByName)).toEqual(['7']);
        expect(listedEntityIds(sellerOwnedRole, 'SELLER', globalAdmin, scopesByName)).toEqual(['9']);
    });
});

describe('toRoleScope', () => {
    it('maps the active scope, a Seller in a Store being the Seller', () => {
        expect(toRoleScope(undefined)).toBeUndefined();
        expect(toRoleScope({ kind: 'GLOBAL' })).toEqual({ kind: 'GLOBAL' });
        expect(toRoleScope({ kind: 'STORE', storeId: '2' })).toEqual({ kind: 'STORE', storeId: '2' });
        expect(toRoleScope({ kind: 'SELLER', storeId: '2', sellerId: '5' })).toEqual({
            kind: 'SELLER',
            sellerId: '5',
        });
    });
});

// OSS-2005 — the scope of a new role assignment never comes from the Dashboard's scope
describe('defaultGrantScopes and defaultScopeKind', () => {
    const startKind = (role: GrantableRole, scopes: UserScopes) =>
        defaultScopeKind(
            scopeKindOptions(role, scopes, scopesByName),
            defaultGrantScopes(role, scopes, scopesByName),
        );

    it('picks the owner of an owned role', () => {
        expect(defaultGrantScopes(sellerOwnedRole, globalAdmin, scopesByName)).toEqual([
            { kind: 'SELLER', sellerId: '9' },
        ]);
        expect(defaultGrantScopes(storeOwnedRole, globalAdmin, scopesByName)).toEqual([
            { kind: 'STORE', storeId: '7' },
        ]);
    });

    it('picks all Stores for the SuperAdmin role', () => {
        expect(defaultGrantScopes(superAdminRole, globalAdmin, scopesByName)).toEqual([{ kind: 'GLOBAL' }]);
    });

    it('starts a shared role on all Stores for an administrator who grants it globally, as before', () => {
        expect(defaultGrantScopes(sharedRole, globalAdmin, scopesByName)).toEqual([]);
        expect(startKind(sharedRole, globalAdmin)).toBe('GLOBAL');
    });

    it('picks the only Store or Seller where a shared role can be granted', () => {
        // The store admin can grant ReadCatalog in Store 7 only
        expect(defaultGrantScopes(sharedRole, storeAdmin, scopesByName)).toEqual([
            { kind: 'STORE', storeId: '7' },
        ]);
        const sellerAdmin: UserScopes = {
            global: [],
            stores: [],
            sellers: [{ sellerId: '9', permissions: ['ReadCatalog'] }],
        };
        expect(defaultGrantScopes(sharedRole, sellerAdmin, scopesByName)).toEqual([
            { kind: 'SELLER', sellerId: '9' },
        ]);
    });

    it('picks nothing when a shared role can be granted in several Stores or Sellers', () => {
        const twoStores: UserScopes = {
            global: [],
            stores: [
                { storeId: '7', permissions: ['ReadCatalog'] },
                { storeId: '8', permissions: ['ReadCatalog'] },
            ],
            sellers: [],
        };
        expect(defaultGrantScopes(sharedRole, twoStores, scopesByName)).toEqual([]);
        expect(startKind(sharedRole, twoStores)).toBe('STORE');
        const storeAndSeller: UserScopes = {
            global: [],
            stores: [{ storeId: '7', permissions: ['ReadCatalog'] }],
            sellers: [{ sellerId: '9', permissions: ['ReadCatalog'] }],
        };
        expect(defaultGrantScopes(sharedRole, storeAndSeller, scopesByName)).toEqual([]);
    });

    it('starts an owned role on its owner kind, not on the refused Stores', () => {
        expect(startKind(sellerOwnedRole, globalAdmin)).toBe('SELLER');
    });
});
