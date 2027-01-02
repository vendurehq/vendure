import { describe, expect, it } from 'vitest';

import {
    getSettingsPageScope,
    hasGlobalSettingsPermissions,
    isStoreInScope,
    resolveSettingsPageStore,
} from './settings-page-store.js';

describe('resolveSettingsPageStore', () => {
    const resolve = (input: Partial<Parameters<typeof resolveSettingsPageStore>[0]>) =>
        resolveSettingsPageStore({
            scope: undefined,
            canUseGlobal: false,
            coverage: { global: false, storeIds: ['1'], sellerIds: [] },
            storeCount: 2,
            pickedStoreId: undefined,
            firstStoreId: '1',
            ...input,
        });

    it('leaves the Store to the server for an administrator of one Store', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '2' } })).toEqual({
            needsStore: false,
            picksStore: false,
            storeId: undefined,
        });
    });

    it('ignores a Store in the URL which an administrator of one Store does not cover', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '1' }, pickedStoreId: '3' })).toEqual({
            needsStore: false,
            picksStore: false,
            storeId: undefined,
        });
    });

    // OSS-2005 — the page of a Store links to its Markets and sales channels with the Store
    it('uses the Store in the URL which an administrator of several Stores covers, without a field', () => {
        const coverage = { global: false, storeIds: ['1', '2'], sellerIds: [] };
        expect(resolve({ scope: { kind: 'STORE', storeId: '1' }, coverage, pickedStoreId: '2' })).toEqual({
            needsStore: false,
            picksStore: false,
            storeId: '2',
        });
        expect(
            resolve({ scope: { kind: 'STORE', storeId: '1' }, coverage, pickedStoreId: '3' }).storeId,
        ).toBe(undefined);
    });

    it('uses the picked Store for an administrator of all Stores', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true, pickedStoreId: '3' })).toEqual({
            needsStore: true,
            picksStore: true,
            storeId: '3',
        });
    });

    // OSS-2005: the Store field does not need the Dashboard to work in All Stores
    it('lets an administrator of all Stores pick while the Dashboard works in a Store', () => {
        expect(resolve({ scope: { kind: 'STORE', storeId: '2' }, canUseGlobal: true })).toEqual({
            needsStore: true,
            picksStore: true,
            storeId: '2',
        });
        expect(
            resolve({ scope: { kind: 'STORE', storeId: '2' }, canUseGlobal: true, pickedStoreId: '3' })
                .storeId,
        ).toBe('3');
    });

    it('leaves the Store open until an administrator of all Stores picks one of several', () => {
        const open = { needsStore: true, picksStore: true, storeId: undefined };
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true })).toEqual(open);
        expect(resolve({ scope: { kind: 'SELLER', sellerId: '4' }, canUseGlobal: true })).toEqual(open);
    });

    it('uses the only Store of a shop, with nothing to pick', () => {
        expect(resolve({ scope: { kind: 'GLOBAL' }, canUseGlobal: true, storeCount: 1 })).toEqual({
            needsStore: true,
            picksStore: false,
            storeId: '1',
        });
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

const FULL_SETTINGS = ['ReadSettings', 'CreateSettings', 'UpdateSettings', 'DeleteSettings'];
const MARKET_WRITES = ['CreateMarket', 'UpdateMarket', 'DeleteMarket'];

// OSS-2005 — the global scope checks only the global role assignments, so a page works there only
// when they hold every permission it uses
describe('getSettingsPageScope', () => {
    const pageScope = (
        global: string[],
        stores: Array<{ storeId: string; permissions: string[] }>,
        storeId?: string,
    ) => getSettingsPageScope({ scopes: { global, stores }, record: 'Market', storeId });

    it('runs the page of an administrator with every permission globally in the global scope', () => {
        expect(pageScope(FULL_SETTINGS, [], '3')).toEqual({ kind: 'GLOBAL' });
        expect(pageScope(['ReadMarket', ...MARKET_WRITES], [])).toEqual({ kind: 'GLOBAL' });
    });

    it("runs the page of a global reader in the Store's own scope, where a Store role adds its writes", () => {
        const stores = [{ storeId: '3', permissions: MARKET_WRITES }];
        expect(pageScope(['ReadSettings'], stores, '3')).toEqual({ kind: 'STORE', storeId: '3' });
        // Another Store's page is read-only, in that Store's scope
        expect(pageScope(['ReadSettings'], stores, '4')).toEqual({ kind: 'STORE', storeId: '4' });
    });

    it("leaves a global reader without a Store in the URL in the Dashboard's scope", () => {
        expect(pageScope(['ReadSettings'], [], undefined)).toBeUndefined();
    });

    // OSS-2005 — the page of a Store links to its Markets and sales channels with the Store
    it('runs the page of an administrator of several Stores in the scope of the Store in the URL', () => {
        const stores = [
            { storeId: '3', permissions: FULL_SETTINGS },
            { storeId: '4', permissions: FULL_SETTINGS },
        ];
        expect(pageScope([], stores, '4')).toEqual({ kind: 'STORE', storeId: '4' });
    });

    it("leaves an administrator without a global role assignment in the Dashboard's scope for another Store", () => {
        const stores = [{ storeId: '3', permissions: FULL_SETTINGS }];
        expect(pageScope([], stores, '5')).toBeUndefined();
        expect(pageScope([], stores, undefined)).toBeUndefined();
    });
});

describe('hasGlobalSettingsPermissions', () => {
    it('needs read, create, update and delete in the global role assignments', () => {
        const scopes = (global: string[]) => ({ global, stores: [] });
        expect(hasGlobalSettingsPermissions(scopes(FULL_SETTINGS), 'SalesChannel')).toBe(true);
        expect(hasGlobalSettingsPermissions(scopes(['ReadSettings', 'UpdateSettings']), 'Market')).toBe(
            false,
        );
        expect(hasGlobalSettingsPermissions(scopes(['ReadSettings', ...MARKET_WRITES]), 'Market')).toBe(true);
        expect(hasGlobalSettingsPermissions(scopes(['ReadSettings', ...MARKET_WRITES]), 'SalesChannel')).toBe(
            false,
        );
        expect(hasGlobalSettingsPermissions(undefined, 'Market')).toBe(false);
    });
});
