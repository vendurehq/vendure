import { describe, expect, it } from 'vitest';

import { getShippingTestOrderStorageKey, LS_KEY_SHIPPING_TEST_ORDER } from './storage-keys.js';

// OSS-2005 — a test order's lines keep the prices of the Market they were added in
describe('getShippingTestOrderStorageKey', () => {
    it('keeps a test order for each Store and Market', () => {
        expect(getShippingTestOrderStorageKey({ storeId: '3', marketCode: 'eu' })).toBe(
            `${LS_KEY_SHIPPING_TEST_ORDER}:3:eu`,
        );
        expect(getShippingTestOrderStorageKey({ storeId: '3', marketCode: 'ch' })).toBe(
            `${LS_KEY_SHIPPING_TEST_ORDER}:3:ch`,
        );
    });

    it('never reads the old key of one test order', () => {
        expect(getShippingTestOrderStorageKey({ storeId: undefined, marketCode: undefined })).toBe(
            `${LS_KEY_SHIPPING_TEST_ORDER}:none`,
        );
        expect(getShippingTestOrderStorageKey({ storeId: '3', marketCode: undefined })).not.toBe(
            LS_KEY_SHIPPING_TEST_ORDER,
        );
    });
});
