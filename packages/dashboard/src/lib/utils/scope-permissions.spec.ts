import { describe, expect, it } from 'vitest';

import {
    allowedPermissionsAt,
    defaultGrantScopes,
    defaultScopeKind,
    getPermissionsInScope,
    grantableEntityIds,
    GrantableRole,
    grantRefusalAt,
    hasAllowedPermissionInScope,
    hasAllowedPermissionInStore,
    listedEntityIds,
    permissionAppliesAt,
    PermissionScopesByName,
    scopeKindOptions,
    toRoleScope,
    UserScopes,
} from './scope-permissions.js';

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

    it('starts a shared role on all Stores for an administrator who grants it globally', () => {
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

describe('permissions at a scope', () => {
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
                allowedPermissionsAt(
                    ['UpdateCatalog', 'UpdateProduct', 'UpdateFacet'],
                    'SELLER',
                    scopesByName,
                ),
            ).toEqual(['UpdateProduct']);
        });

        it('limits an aggregate listed alone by its own tags only', () => {
            expect(allowedPermissionsAt(['UpdateSettings'], 'STORE', scopesByName)).toEqual([
                'UpdateSettings',
            ]);
        });

        it('treats a permission without tags as applying everywhere, as the server does', () => {
            expect(
                allowedPermissionsAt(['UpdateSettings', 'MyPluginPermission'], 'STORE', scopesByName),
            ).toEqual(['UpdateSettings', 'MyPluginPermission']);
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
            expect(hasAllowedPermissionInStore(storeAdmin, '3', ['UpdateSettings'], scopesByName)).toBe(
                false,
            );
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
            expect([...getPermissionsInScope(scopes, { kind: 'STORE', storeId: '3' })]).toEqual([
                'ReadSettings',
            ]);
        });

        it("adds the Seller's permissions in a Seller scope, also in a Store", () => {
            expect([
                ...getPermissionsInScope(scopes, { kind: 'SELLER', sellerId: '7', storeId: '2' }),
            ]).toEqual(['ReadSettings', 'ReadOrder']);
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
                hasAllowedPermissionInScope(
                    globalAdmin,
                    { kind: 'GLOBAL' },
                    ['UpdateSettings'],
                    scopesByName,
                ),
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
            expect(
                hasAllowedPermissionInScope(scopes, { kind: 'GLOBAL' }, ['UpdateFacet'], scopesByName),
            ).toBe(false);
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
});
