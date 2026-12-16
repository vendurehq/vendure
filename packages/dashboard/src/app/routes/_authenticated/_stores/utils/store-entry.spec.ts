import { describe, expect, it } from 'vitest';

import { soleStoreId } from './store-entry.js';

describe('Stores entry', () => {
    const one = { items: [{ id: '2' }], totalItems: 1 };
    const global = { kind: 'GLOBAL' } as const;
    const staff = { kind: 'STORE', storeId: '2' } as const;

    it('opens the only covered Store for both a global administrator and scoped staff', () => {
        expect(soleStoreId(one, global)).toBe('2');
        expect(soleStoreId(one, staff)).toBe('2');
    });

    it('keeps the list when the scope or page only shows one of several Stores', () => {
        expect(soleStoreId({ ...one, totalItems: 2 }, staff)).toBeUndefined();
        expect(soleStoreId({ ...one, totalItems: 200 }, global)).toBeUndefined();
    });

    it('requires a complete result and a matching Store or global scope', () => {
        expect(soleStoreId({ items: [], totalItems: 0 }, global)).toBeUndefined();
        expect(soleStoreId({ items: [], totalItems: 1 }, global)).toBeUndefined();
        expect(soleStoreId(one, undefined)).toBeUndefined();
        expect(soleStoreId(one, { kind: 'STORE', storeId: '1' })).toBeUndefined();
        expect(soleStoreId(one, { kind: 'SELLER', storeId: '2' })).toBeUndefined();
    });
});
