import { describe, expect, it } from 'vitest';

import {
    canCreateInStore,
    isStoreInScope,
    resolveSettingsStore,
    validateStoreIdSearch,
} from './settings-store.js';

describe('resolveSettingsStore', () => {
    const resolve = (input: Partial<Parameters<typeof resolveSettingsStore>[0]>) =>
        resolveSettingsStore({
            scope: undefined,
            canUseGlobal: false,
            isLoading: false,
            pickedStoreId: undefined,
            firstStoreId: '1',
            ...input,
        });

    it('leaves the Store to the server for an administrator of one Store', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '2' } })).toEqual({
            needsStore: false,
            storeId: undefined,
            ready: true,
        });
    });

    it('ignores a Store picked in the URL for an administrator of one Store, who gets no picker', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '1' }, pickedStoreId: '3' })).toEqual({
            needsStore: false,
            storeId: undefined,
            ready: true,
        });
    });

    it('is not ready before the scope is chosen', () => {
        expect(resolve({ scope: undefined }).ready).toBe(false);
        expect(resolve({ scope: { kind: 'STORE', storeId: '2' }, isLoading: true }).ready).toBe(false);
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true, isLoading: true }).ready).toBe(false);
    });

    it('uses the picked Store for an administrator of all Stores', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true, pickedStoreId: '3' })).toEqual({
            needsStore: true,
            storeId: '3',
            ready: true,
        });
    });

    // OSS-2005: the Store picker no longer needs the Dashboard to work in All Stores
    it('offers the picker to an administrator of all Stores while the Dashboard works in a Store', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '2' }, canUseGlobal: true })).toEqual({
            needsStore: true,
            storeId: '2',
            ready: true,
        });
        expect(
            resolve({ scope: { kind: 'STORE', storeId: '2' }, canUseGlobal: true, pickedStoreId: '3' })
                .storeId,
        ).toBe('3');
    });

    it('falls back to the first Store for an administrator of all Stores without a Store', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true })).toEqual({
            needsStore: true,
            storeId: '1',
            ready: true,
        });
        expect(resolve({ scope: { kind: 'SELLER', sellerId: '4' }, canUseGlobal: true }).storeId).toBe('1');
    });

    it('waits for the Stores of an administrator of all Stores', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true, firstStoreId: undefined })).toEqual({
            needsStore: true,
            storeId: undefined,
            ready: false,
        });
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
