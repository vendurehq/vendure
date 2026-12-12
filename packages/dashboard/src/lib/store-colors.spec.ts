import { Permission, SettingsStoreScopes } from '@vendure/core';
import { describe, expect, it } from 'vitest';

import { storeColorsSettingsStoreField, validateStoreColors } from '../../plugin/store-colors.js';

describe('validateStoreColors', () => {
    it('accepts an empty map and all supported palette values', () => {
        expect(validateStoreColors({})).toBeUndefined();
        expect(
            validateStoreColors({
                store1: 'neutral',
                store2: 'viz-1',
                store3: 'viz-5',
            }),
        ).toBeUndefined();
    });

    it('rejects invalid palette values and non-map input', () => {
        expect(validateStoreColors({ store1: 'red' })).toBeTruthy();
        expect(validateStoreColors(['viz-1'])).toBeTruthy();
        expect(validateStoreColors(null)).toBeTruthy();
    });

    it('uses authenticated reads and UpdateStore writes in global scope', () => {
        expect(storeColorsSettingsStoreField.scope).toBe(SettingsStoreScopes.global);
        expect(storeColorsSettingsStoreField.requiresPermission).toEqual({
            read: Permission.Authenticated,
            write: Permission.UpdateStore,
        });
    });
});
