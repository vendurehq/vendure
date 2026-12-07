import { describe, expect, it } from 'vitest';

import { creationScopeForOwner, isCompleteOwner, ownerFromActiveScope } from './role-owner.js';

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
