import { describe, expect, it } from 'vitest';

import {
    creationScopeForOwner,
    isCompleteOwner,
    ownerForKind,
    ownerFromActiveScope,
    permissionsForOwner,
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
