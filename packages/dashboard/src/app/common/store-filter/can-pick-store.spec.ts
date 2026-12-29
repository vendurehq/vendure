import { describe, expect, it } from 'vitest';

import { canPickScopeStore } from './can-pick-store.js';

describe('canPickScopeStore', () => {
    const coverage = (global: boolean, storeIds: string[]) => ({ global, storeIds, sellerIds: [] });

    it('is true for an administrator with a global role assignment', () => {
        expect(canPickScopeStore({ kind: 'GLOBAL' }, coverage(true, []))).toBe(true);
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(true, []))).toBe(true);
    });

    it('is true for an administrator of several Stores', () => {
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1', '2']))).toBe(true);
    });

    it('is false for the administrator of one Store and for a Seller', () => {
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1']))).toBe(false);
        expect(canPickScopeStore({ kind: 'SELLER', sellerId: '5' }, coverage(true, []))).toBe(false);
    });
});
