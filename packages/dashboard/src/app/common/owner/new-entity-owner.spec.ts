import { describe, expect, it } from 'vitest';

import {
    getDefaultNewOwner,
    getNewOwnerPageScope,
    ownerFromStoreSearch,
    toOwnerInput,
} from './new-entity-owner.js';

// OSS-2005 — a new record's owner is chosen on its page, not taken from the sidebar
describe('getDefaultNewOwner', () => {
    const storeOrSeller = ['STORE', 'SELLER'] as const;

    it("is the owner of the Dashboard's scope when the record can have it", () => {
        expect(getDefaultNewOwner(storeOrSeller, { kind: 'STORE', storeId: '2' }, undefined)).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
        expect(getDefaultNewOwner(['GLOBAL', 'STORE'], { kind: 'GLOBAL' }, '2')).toEqual({ kind: 'GLOBAL' });
    });

    it('is the only Store in the global scope, for a record which cannot be shared', () => {
        expect(getDefaultNewOwner(storeOrSeller, { kind: 'GLOBAL' }, '2')).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
    });

    it('is a Store still to be picked in the global scope with several Stores', () => {
        expect(getDefaultNewOwner(storeOrSeller, { kind: 'GLOBAL' }, undefined)).toEqual({ kind: 'STORE' });
    });

    it('is an owner of the first kind still to be picked when the scope owner is not allowed', () => {
        expect(getDefaultNewOwner(['GLOBAL', 'STORE'], { kind: 'SELLER', sellerId: '4' }, undefined)).toEqual(
            { kind: 'GLOBAL' },
        );
    });
});

describe('getNewOwnerPageScope', () => {
    it("is the owner's Store", () => {
        expect(getNewOwnerPageScope({ kind: 'STORE', storeId: '2' })).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
    });

    it('is the global scope for a shared or Seller owner', () => {
        expect(getNewOwnerPageScope({ kind: 'GLOBAL' })).toEqual({ kind: 'GLOBAL' });
        expect(getNewOwnerPageScope({ kind: 'SELLER', sellerId: '4' })).toEqual({ kind: 'GLOBAL' });
    });

    it('is undefined while the Store or Seller is not picked', () => {
        expect(getNewOwnerPageScope({ kind: 'STORE' })).toBeUndefined();
        expect(getNewOwnerPageScope(undefined)).toBeUndefined();
    });
});

describe('ownerFromStoreSearch', () => {
    it('is the Store of the link, or the shared owner for `all`', () => {
        expect(ownerFromStoreSearch('3')).toEqual({ kind: 'STORE', storeId: '3' });
        expect(ownerFromStoreSearch('all')).toEqual({ kind: 'GLOBAL' });
    });

    it('is undefined without a Store', () => {
        expect(ownerFromStoreSearch(undefined)).toBeUndefined();
    });
});

describe('toOwnerInput', () => {
    it('sends the id of the owner kind only', () => {
        expect(toOwnerInput({ kind: 'STORE', storeId: '2', sellerId: '4' })).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
        expect(toOwnerInput({ kind: 'SELLER', sellerId: '4' })).toEqual({ kind: 'SELLER', sellerId: '4' });
        expect(toOwnerInput({ kind: 'GLOBAL' })).toEqual({ kind: 'GLOBAL' });
    });
});
