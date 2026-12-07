import { describe, expect, it } from 'vitest';

import { PermissionScopesByName, UserScopes } from './permissions-in-store.js';
import { grantableEntityIds, GrantableRole, grantRefusalAt } from './role-grants.js';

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
