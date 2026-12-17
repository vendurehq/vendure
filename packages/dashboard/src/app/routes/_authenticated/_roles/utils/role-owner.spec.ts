import type { PermissionScopesByName, UserScopes } from '@/vdb/utils/permissions-in-store.js';
import { describe, expect, it } from 'vitest';

import {
    canChooseRoleOwner,
    creationScopeForOwner,
    getDefaultRoleOwner,
    getRoleOwnerChoices,
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    permissionsForOwner,
    roleOwnerKinds,
} from './role-owner.js';

describe('ownerFromActiveScope', () => {
    it('is global when the server treats the scope as global', () => {
        expect(ownerFromActiveScope({ kind: 'STORE', storeId: '1' }, true)).toEqual({ kind: 'GLOBAL' });
    });

    it('is the Store, or the Seller of a Seller scope', () => {
        expect(ownerFromActiveScope({ kind: 'STORE', storeId: '2' }, false)).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
        expect(ownerFromActiveScope({ kind: 'SELLER', storeId: '2', sellerId: '5' }, false)).toEqual({
            kind: 'SELLER',
            sellerId: '5',
        });
        expect(ownerFromActiveScope(undefined, false)).toBeUndefined();
    });
});

describe('creationScopeForOwner and isCompleteOwner', () => {
    it('creates a shared role globally, and a Seller-owned one for the Seller without a Store', () => {
        expect(creationScopeForOwner({ kind: 'GLOBAL' })).toEqual({ kind: 'GLOBAL' });
        expect(creationScopeForOwner({ kind: 'STORE', storeId: '3' })).toEqual({
            kind: 'STORE',
            storeId: '3',
        });
        expect(creationScopeForOwner({ kind: 'SELLER', sellerId: '5' })).toEqual({
            kind: 'SELLER',
            sellerId: '5',
        });
    });

    it('is incomplete until the Store or Seller is picked', () => {
        expect(isCompleteOwner({ kind: 'STORE' })).toBe(false);
        expect(isCompleteOwner({ kind: 'SELLER' })).toBe(false);
        expect(isCompleteOwner({ kind: 'GLOBAL' })).toBe(true);
        expect(isCompleteOwner(undefined)).toBe(false);
    });
});

describe('permissionsForOwner', () => {
    const scopesByName = new Map([
        ['UpdateGlobalSettings', ['GLOBAL']],
        ['UpdateSettings', ['GLOBAL', 'STORE']],
        ['ReadCatalog', ['GLOBAL', 'STORE', 'SELLER']],
    ] as const);

    it('drops the permissions which do not apply for the owner kind', () => {
        const picked = ['UpdateGlobalSettings', 'UpdateSettings', 'ReadCatalog'];
        expect(permissionsForOwner(picked, 'GLOBAL', scopesByName)).toEqual(picked);
        expect(permissionsForOwner(picked, 'STORE', scopesByName)).toEqual(['UpdateSettings', 'ReadCatalog']);
        expect(permissionsForOwner(picked, 'SELLER', scopesByName)).toEqual(['ReadCatalog']);
    });
});

describe('ownerForKind', () => {
    it("goes back to the active scope's owner when switching to its kind", () => {
        const active = { kind: 'STORE' as const, storeId: '2' };
        // Undefined means the active scope's owner is used
        expect(ownerForKind('STORE', active)).toBeUndefined();
        expect(ownerForKind('SELLER', active)).toEqual({ kind: 'SELLER' });
        expect(ownerForKind('GLOBAL', active)).toEqual({ kind: 'GLOBAL' });
    });
});

// OSS-2005 — the owner of a new Role never comes from the Dashboard's scope
describe('the owner of a new Role', () => {
    const scopesByName: PermissionScopesByName = new Map([['CreateRole', ['GLOBAL', 'STORE', 'SELLER']]]);
    const ownerFor = (scopes: UserScopes) => {
        const choices = getRoleOwnerChoices(scopes, scopesByName);
        return {
            kinds: roleOwnerKinds(choices),
            canChoose: canChooseRoleOwner(choices),
            owner: getDefaultRoleOwner(choices),
            choices,
        };
    };

    it('is shared by default for an administrator who may create shared Roles, as before', () => {
        const { kinds, canChoose, owner, choices } = ownerFor({
            global: ['CreateRole'],
            stores: [{ storeId: '2', permissions: [] }],
        });
        expect(owner).toEqual({ kind: 'GLOBAL' });
        expect(canChoose).toBe(true);
        expect(kinds).toEqual(['GLOBAL', 'STORE', 'SELLER']);
        expect(choices).toEqual({ shared: true, storeIds: 'ALL', sellerIds: 'ALL' });
    });

    it('is the only Store where the administrator may create Roles, with nothing to choose', () => {
        const { kinds, canChoose, owner } = ownerFor({
            global: [],
            stores: [
                { storeId: '2', permissions: ['CreateRole'] },
                { storeId: '3', permissions: ['ReadOrder'] },
            ],
        });
        expect(owner).toEqual({ kind: 'STORE', storeId: '2' });
        expect(canChoose).toBe(false);
        expect(kinds).toEqual(['STORE']);
    });

    it('is picked by an administrator who may create Roles in several Stores, among those only', () => {
        const { kinds, canChoose, owner, choices } = ownerFor({
            global: ['ReadOrder'],
            stores: [
                { storeId: '2', permissions: ['CreateRole'] },
                { storeId: '3', permissions: ['CreateRole'] },
                { storeId: '4', permissions: ['ReadOrder'] },
            ],
            sellers: [{ sellerId: '9', permissions: ['CreateRole'] }],
        });
        expect(owner).toBeUndefined();
        expect(canChoose).toBe(true);
        expect(kinds).toEqual(['STORE', 'SELLER']);
        expect(choices).toEqual({ shared: false, storeIds: ['2', '3'], sellerIds: ['9'] });
    });

    it('offers nothing to an administrator who may not create Roles', () => {
        const { kinds, owner } = ownerFor({
            global: [],
            stores: [{ storeId: '2', permissions: ['ReadOrder'] }],
        });
        expect(kinds).toEqual([]);
        expect(owner).toBeUndefined();
    });
});
