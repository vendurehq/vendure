import { LS_KEY_SHIPPING_TEST_ORDER } from '@/vdb/constants.js';
import { describe, expect, it } from 'vitest';

import { getTestOrderStorageKey } from './test-order-builder.js';

// OSS-2005 — a test order's lines keep the prices of the Market they were added in
describe('getTestOrderStorageKey', () => {
    it('keeps a test order for each Store and Market', () => {
        expect(getTestOrderStorageKey({ kind: 'STORE', storeId: '3' })).toBe(
            `${LS_KEY_SHIPPING_TEST_ORDER}:3:`,
        );
        expect(getTestOrderStorageKey({ kind: 'STORE', storeId: '3', marketCode: 'ch' })).toBe(
            `${LS_KEY_SHIPPING_TEST_ORDER}:3:ch`,
        );
    });

    it('keeps the one test order without a Store', () => {
        expect(getTestOrderStorageKey(undefined)).toBe(LS_KEY_SHIPPING_TEST_ORDER);
    });
});
