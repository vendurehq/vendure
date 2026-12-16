import { describe, expect, it } from 'vitest';

import {
    canCreateInStore,
    isStoreInScope,
    resolveSettingsStore,
    validateStoreIdSearch,
} from './settings-store.js';

describe('resolveSettingsStore', () => {
    it('leaves the Store to the server in a Store scope', () => {
        expect(
            resolveSettingsStore({
                scope: { kind: 'STORE', storeId: '2' },
                pickedStoreId: undefined,
                firstStoreId: '1',
            }),
        ).toEqual({ needsStore: false, storeId: undefined, ready: true });
    });

    it('ignores a Store picked in the URL in a Store scope, which shows no picker', () => {
        expect(
            resolveSettingsStore({
                scope: { kind: 'STORE', storeId: '1' },
                pickedStoreId: '3',
                firstStoreId: '1',
            }),
        ).toEqual({ needsStore: false, storeId: undefined, ready: true });
    });

    it('is not ready before the scope is chosen', () => {
        expect(
            resolveSettingsStore({ scope: undefined, pickedStoreId: undefined, firstStoreId: '1' }).ready,
        ).toBe(false);
    });

    it('uses the picked Store in the All Stores scope', () => {
        expect(
            resolveSettingsStore({ scope: { kind: 'GLOBAL' }, pickedStoreId: '3', firstStoreId: '1' }),
        ).toEqual({ needsStore: true, storeId: '3', ready: true });
    });

    it('falls back to the first Store in the All Stores scope', () => {
        expect(
            resolveSettingsStore({ scope: { kind: 'GLOBAL' }, pickedStoreId: undefined, firstStoreId: '1' }),
        ).toEqual({ needsStore: true, storeId: '1', ready: true });
    });

    it('waits for the Stores in the All Stores scope', () => {
        expect(
            resolveSettingsStore({
                scope: { kind: 'GLOBAL' },
                pickedStoreId: undefined,
                firstStoreId: undefined,
            }),
        ).toEqual({ needsStore: true, storeId: undefined, ready: false });
    });
});

describe('validateStoreIdSearch', () => {
    it('reads the Store id as a string and keeps the other parameters', () => {
        expect(validateStoreIdSearch({ storeId: 2, page: 3 })).toEqual({ storeId: '2', page: 3 });
        expect(validateStoreIdSearch({ sort: 'code' })).toEqual({ sort: 'code', storeId: undefined });
    });
});

describe('isStoreInScope', () => {
    it("covers a Store from the All Stores scope or from that Store's scope only", () => {
        expect(isStoreInScope({ kind: 'GLOBAL' }, '3')).toBe(true);
        expect(isStoreInScope({ kind: 'STORE', storeId: '3' }, '3')).toBe(true);
        expect(isStoreInScope({ kind: 'STORE', storeId: '1' }, '3')).toBe(false);
        expect(isStoreInScope(undefined, '3')).toBe(false);
    });
});

describe('canCreateInStore', () => {
    it("creates in a Store from the All Stores scope or from that Store's scope only", () => {
        expect(canCreateInStore({ kind: 'GLOBAL' }, '3')).toBe(true);
        expect(canCreateInStore({ kind: 'STORE', storeId: '3' }, '3')).toBe(true);
        expect(canCreateInStore({ kind: 'STORE', storeId: '1' }, '3')).toBe(false);
        expect(canCreateInStore(undefined, '3')).toBe(false);
    });
});
