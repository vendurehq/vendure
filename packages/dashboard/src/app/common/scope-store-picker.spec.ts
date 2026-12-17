import { describe, expect, it } from 'vitest';

import { canPickScopeStore } from './scope-store-picker.js';

describe('canPickScopeStore', () => {
    const coverage = (global: boolean, storeIds: string[]) => ({ global, storeIds, sellerIds: [] });

    it('offers the picker to an administrator with a global role assignment', () => {
        expect(canPickScopeStore({ kind: 'GLOBAL' }, coverage(true, []))).toBe(true);
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(true, []))).toBe(true);
    });

    it('offers it to an administrator of several Stores', () => {
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1', '2']))).toBe(true);
    });

    it('offers nothing to the administrator of one Store or to a Seller', () => {
        expect(canPickScopeStore({ kind: 'STORE', storeId: '1' }, coverage(false, ['1']))).toBe(false);
        expect(canPickScopeStore({ kind: 'SELLER', sellerId: '5' }, coverage(true, []))).toBe(false);
    });
});
