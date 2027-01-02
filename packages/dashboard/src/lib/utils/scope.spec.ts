import { afterEach, describe, expect, it } from 'vitest';

import {
    canPickScopeStore,
    canSwitchScope,
    chooseDefaultScope,
    chooseLoginScope,
    getSavedScopes,
    getScopeCoverage,
    getScopeHeaders,
    getScopeKey,
    getScopeRefusal,
    getStoreListHeaders,
    isScopeCovered,
    isStoreRequiredError,
    isWithoutListStore,
    isWithoutStore,
    pickLastScope,
    readPageStore,
    readStoredScope,
    ScopeCoverage,
    writePageStore,
    writeStoredScope,
} from './scope.js';

const keys = {
    storeHeaderKey: 'vendure-store',
    sellerHeaderKey: 'vendure-seller',
    marketCodeKey: 'vendure-market',
};
const storeAdmin: ScopeCoverage = { global: false, storeIds: ['2', '3'], sellerIds: [] };
const sellerAdmin: ScopeCoverage = { global: false, storeIds: [], sellerIds: ['7'] };
const globalAdmin: ScopeCoverage = { global: true, storeIds: [], sellerIds: [] };

describe('getScopeCoverage()', () => {
    it('ignores assignments without permissions', () => {
        expect(
            getScopeCoverage({
                global: [],
                stores: [
                    { storeId: '2', permissions: ['ReadProduct'] },
                    { storeId: '3', permissions: [] },
                ],
                sellers: [{ sellerId: '7', permissions: ['ReadOrder'] }],
            }),
        ).toEqual({ global: false, storeIds: ['2'], sellerIds: ['7'] });
        expect(getScopeCoverage(undefined)).toEqual({ global: false, storeIds: [], sellerIds: [] });
    });

    it('tells whether a Store or Seller assignment grants more than the global ones', () => {
        const extendsGlobal = (
            global: string[],
            storePermissions: string[],
            sellerPermissions: string[] = [],
        ) =>
            getScopeCoverage({
                global,
                stores: [{ storeId: '2', permissions: storePermissions }],
                sellers: [{ sellerId: '7', permissions: sellerPermissions }],
            }).extendsGlobal;
        expect(extendsGlobal(['ReadProduct'], ['ReadProduct', 'ReadOrder'])).toBe(true);
        expect(extendsGlobal(['ReadProduct'], [], ['UpdateProduct'])).toBe(true);
        expect(extendsGlobal(['ReadProduct', 'ReadOrder'], ['ReadProduct'])).toBeUndefined();
        expect(extendsGlobal(['SuperAdmin'], ['ReadOrder'])).toBeUndefined();
        expect(extendsGlobal([], ['ReadOrder'])).toBeUndefined();
    });
});

describe('isScopeCovered()', () => {
    it('covers the global scope only with a global assignment', () => {
        expect(isScopeCovered({ kind: 'GLOBAL' }, globalAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'GLOBAL' }, storeAdmin)).toBe(false);
    });

    it('covers every Store and Seller with a global assignment', () => {
        expect(isScopeCovered({ kind: 'STORE', storeId: '9' }, globalAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '9' }, globalAdmin)).toBe(true);
    });

    it("covers a Seller in a Store through the Seller's assignment", () => {
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '7', storeId: '2' }, sellerAdmin)).toBe(true);
        expect(isScopeCovered({ kind: 'SELLER', sellerId: '8' }, sellerAdmin)).toBe(false);
    });
});

describe('chooseDefaultScope()', () => {
    it('keeps the last scope while it is covered', () => {
        const lastScope = { kind: 'STORE' as const, storeId: '3', marketCode: 'ch' };
        expect(
            chooseDefaultScope({
                lastScope,
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
            }),
        ).toBe(lastScope);
    });

    it('falls back to the first Store when the assignment of the last scope is lost', () => {
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '5' },
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
            }),
        ).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('chooses the first Seller of an admin with no Store', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: sellerAdmin,
                firstStoreId: undefined,
                firstSellerId: '7',
            }),
        ).toEqual({ kind: 'SELLER', sellerId: '7' });
    });

    // Each page picks the Store it needs, so a Store saved by an earlier version is not used again
    it('always chooses the global scope for a global admin', () => {
        const input = { coverage: globalAdmin, firstStoreId: '1', firstSellerId: '7' };
        expect(chooseDefaultScope({ ...input, lastScope: undefined })).toEqual({ kind: 'GLOBAL' });
        expect(chooseDefaultScope({ ...input, lastScope: { kind: 'STORE', storeId: '1' } })).toEqual({
            kind: 'GLOBAL',
        });
    });

    // The global scope checks only the global assignments, so they need a way into their Store
    it('keeps the last scope of a global admin who may do more in a Store', () => {
        const input = {
            coverage: { ...storeAdmin, global: true, extendsGlobal: true },
            firstStoreId: '1',
            firstSellerId: '7',
        };
        expect(chooseDefaultScope({ ...input, lastScope: undefined })).toEqual({ kind: 'GLOBAL' });
        expect(chooseDefaultScope({ ...input, lastScope: { kind: 'STORE', storeId: '2' } })).toEqual({
            kind: 'STORE',
            storeId: '2',
        });
    });

    it('chooses the first Store for a Store admin with no saved scope', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
            }),
        ).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('chooses nothing without coverage', () => {
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '2' },
                coverage: { global: false, storeIds: [], sellerIds: [] },
                firstStoreId: undefined,
                firstSellerId: undefined,
            }),
        ).toBeUndefined();
    });
});

describe('getScopeHeaders()', () => {
    it('sends no header in a global scope', () => {
        expect(getScopeHeaders({ kind: 'GLOBAL' }, keys)).toEqual({});
        expect(getScopeHeaders(undefined, keys)).toEqual({});
    });

    it('sends the Store and its Market', () => {
        expect(getScopeHeaders({ kind: 'STORE', storeId: '2', marketCode: 'ch' }, keys)).toEqual({
            'vendure-store': '2',
            'vendure-market': 'ch',
        });
    });

    it('sends both ids for a Seller in a Store, and no Market without a Store', () => {
        expect(getScopeHeaders({ kind: 'SELLER', sellerId: '7', storeId: '2' }, keys)).toEqual({
            'vendure-seller': '7',
            'vendure-store': '2',
        });
        expect(getScopeHeaders({ kind: 'SELLER', sellerId: '7', marketCode: 'ch' }, keys)).toEqual({
            'vendure-seller': '7',
        });
    });
});

describe('getScopeKey()', () => {
    it('is equal for equal scopes and differs with the Market', () => {
        expect(getScopeKey({ kind: 'STORE', storeId: '2' })).toBe(
            getScopeKey({ kind: 'STORE', storeId: '2' }),
        );
        expect(getScopeKey({ kind: 'STORE', storeId: '2' })).not.toBe(
            getScopeKey({ kind: 'STORE', storeId: '2', marketCode: 'ch' }),
        );
    });
});

describe('isWithoutStore()', () => {
    const store = { id: '1' };

    it('is true in All Stores and in a Seller scope which names no Store', () => {
        expect(isWithoutStore({ scope: { kind: 'GLOBAL' }, store: undefined })).toBe(true);
        expect(isWithoutStore({ scope: { kind: 'SELLER', sellerId: '3' }, store: undefined })).toBe(true);
    });

    it('is false in a Store, also while the Store is still loading', () => {
        expect(isWithoutStore({ scope: { kind: 'STORE', storeId: '1' }, store })).toBe(false);
        expect(isWithoutStore({ scope: { kind: 'STORE', storeId: '1' }, store: undefined })).toBe(false);
        expect(
            isWithoutStore({ scope: { kind: 'SELLER', sellerId: '3', storeId: '1' }, store: undefined }),
        ).toBe(false);
    });

    it('is false in All Stores with a single Store, which the server then uses', () => {
        expect(isWithoutStore({ scope: { kind: 'GLOBAL' }, store })).toBe(false);
    });
});

describe('isWithoutListStore()', () => {
    const store = { id: '1' };

    it('is true in All Stores, also with a single Store', () => {
        expect(isWithoutListStore({ scope: { kind: 'GLOBAL' }, store: undefined })).toBe(true);
        expect(isWithoutListStore({ scope: { kind: 'GLOBAL' }, store })).toBe(true);
    });

    it('is false in a Store, also while the Store is still loading', () => {
        const scope = { kind: 'STORE', storeId: '1' } as const;
        expect(isWithoutListStore({ scope, store })).toBe(false);
        expect(isWithoutListStore({ scope, store: undefined })).toBe(false);
    });

    it('follows the Store of the server in a Seller scope which names no Store', () => {
        const scope = { kind: 'SELLER', sellerId: '3' } as const;
        expect(isWithoutListStore({ scope, store })).toBe(false);
        expect(isWithoutListStore({ scope, store: undefined })).toBe(true);
    });
});

describe('stored scope', () => {
    afterEach(() => localStorage.clear());

    it('round-trips and ignores a malformed value', () => {
        writeStoredScope({ kind: 'SELLER', sellerId: '7', storeId: '2' });
        expect(readStoredScope()).toEqual({ kind: 'SELLER', sellerId: '7', storeId: '2' });
        localStorage.setItem('vendure-active-scope', '{"kind":"CHANNEL"}');
        expect(readStoredScope()).toBeUndefined();
        writeStoredScope(undefined);
        expect(readStoredScope()).toBeUndefined();
    });

    it('keeps the id and code of the last page Store until there is no active scope, as at logout', () => {
        expect(readPageStore()).toBeUndefined();
        const berlin = { id: '30', code: 'berlin', trackInventory: true };
        writePageStore(berlin);
        writeStoredScope({ kind: 'GLOBAL' });
        expect(readPageStore()).toEqual({ id: '30', code: 'berlin' });
        writeStoredScope(undefined);
        expect(readPageStore()).toBeUndefined();
    });

    it.each(['not json', 'null', '{"id":30,"code":"berlin"}', '{"id":"30"}'])(
        'reads no page Store from %s',
        value => {
            localStorage.setItem('vendure-page-store', value);
            expect(readPageStore()).toBeUndefined();
        },
    );
});

describe('pickLastScope()', () => {
    it('prefers the first candidate which is covered and not refused', () => {
        const settingsScope = { kind: 'STORE' as const, storeId: '3' };
        const storedScope = { kind: 'STORE' as const, storeId: '2' };
        expect(pickLastScope([settingsScope, storedScope], storeAdmin)).toBe(settingsScope);
        expect(pickLastScope([{ kind: 'STORE', storeId: '9' }, storedScope], storeAdmin)).toBe(storedScope);
        expect(pickLastScope([settingsScope, storedScope], storeAdmin, new Set(['STORE:3::']))).toBe(
            storedScope,
        );
        expect(pickLastScope([undefined, undefined], storeAdmin)).toBeUndefined();
    });
});

describe('chooseLoginScope()', () => {
    const scopes = (global: string[], storeIds: string[], sellerIds: string[] = []) => ({
        global,
        stores: storeIds.map(storeId => ({ storeId, permissions: ['ReadProduct'] })),
        sellers: sellerIds.map(sellerId => ({ sellerId, permissions: ['ReadOrder'] })),
    });

    it("chooses a Store admin's first Store, or their saved Store", () => {
        expect(chooseLoginScope(scopes([], ['2', '3']), [])).toEqual({ kind: 'STORE', storeId: '2' });
        expect(chooseLoginScope(scopes([], ['2', '3']), [{ kind: 'STORE', storeId: '3' }])).toEqual({
            kind: 'STORE',
            storeId: '3',
        });
    });

    it("chooses a Seller admin's Seller", () => {
        expect(chooseLoginScope(scopes([], [], ['7']), [])).toEqual({ kind: 'SELLER', sellerId: '7' });
    });

    it('chooses the global scope for a global admin, also with a saved Store', () => {
        expect(chooseLoginScope(scopes(['ReadProduct'], ['2']), [])).toEqual({ kind: 'GLOBAL' });
        expect(chooseLoginScope(scopes(['ReadProduct'], []), [{ kind: 'STORE', storeId: '3' }])).toEqual({
            kind: 'GLOBAL',
        });
    });
});

describe('isStoreRequiredError()', () => {
    const extensions = { vendureCode: 'core.request-context-global-without-store' };
    const other = { extensions: { vendureCode: 'core.internal' } };

    it('finds the error in the request and in any of its fields', () => {
        expect(isStoreRequiredError({ extensions })).toBe(true);
        expect(isStoreRequiredError({ ...other, fieldErrors: [other, { extensions }] })).toBe(true);
    });

    it('is false for any other error', () => {
        expect(isStoreRequiredError({ ...other, fieldErrors: [other] })).toBe(false);
        expect(isStoreRequiredError(new TypeError('Failed to fetch'))).toBe(false);
        expect(isStoreRequiredError(undefined)).toBe(false);
    });
});

describe('getScopeRefusal()', () => {
    const error = (code: string, vendureCode?: string) => ({ extensions: { code, vendureCode } });
    const withMarket = { kind: 'STORE' as const, storeId: '2', marketCode: 'xx' };

    it('tells a refused Store or Seller from a refused Market and from other errors', () => {
        expect(getScopeRefusal(error('FORBIDDEN'), { kind: 'STORE', storeId: '2' })).toBe('scope');
        expect(getScopeRefusal(error('ENTITY_NOT_FOUND'), { kind: 'STORE', storeId: '2' })).toBe('scope');
        expect(getScopeRefusal(error('USER_INPUT_ERROR', 'core.market-code-not-found'), withMarket)).toBe(
            'market',
        );
        // Another server error is not a Market refusal, even with a Market set
        expect(getScopeRefusal(error('INTERNAL_SERVER_ERROR', 'core.internal'), withMarket)).toBeUndefined();
        expect(getScopeRefusal(error('USER_INPUT_ERROR', 'core.other'), withMarket)).toBeUndefined();
        expect(getScopeRefusal(new TypeError('Failed to fetch'), withMarket)).toBeUndefined();
    });

    it('does not take an error in a field of the active scope for a refused Store', () => {
        const fieldError = (path: string[]) => ({
            extensions: { code: 'FORBIDDEN' },
            fieldErrors: [{ path, extensions: { code: 'FORBIDDEN' } }],
        });
        const store = { kind: 'STORE' as const, storeId: '2' };
        expect(getScopeRefusal(fieldError(['activeScope']), store)).toBe('scope');
        expect(getScopeRefusal(fieldError([]), store)).toBe('scope');
        expect(getScopeRefusal(fieldError(['activeScope', 'store', 'pool']), store)).toBeUndefined();
        // A refusal after an error in a field is still a refusal
        const both = {
            extensions: { code: 'FORBIDDEN' },
            fieldErrors: [
                { path: ['activeScope', 'store', 'pool'], extensions: { code: 'FORBIDDEN' } },
                { path: ['activeScope'], extensions: { code: 'ENTITY_NOT_FOUND' } },
            ],
        };
        expect(getScopeRefusal(both, store)).toBe('scope');
    });
});

describe('chooseLoginScope() with a Dashboard before 4.0.0', () => {
    it("reads a Store admin's saved activeChannelId", () => {
        expect(
            chooseLoginScope(
                {
                    global: [],
                    stores: [
                        { storeId: '2', permissions: ['ReadProduct'] },
                        { storeId: '3', permissions: ['ReadProduct'] },
                    ],
                },
                getSavedScopes({ activeChannelId: '3' }),
            ),
        ).toEqual({ kind: 'STORE', storeId: '3' });
    });
});

describe('getStoreListHeaders()', () => {
    it('reads the Stores of a Store admin in their first Store', () => {
        expect(getStoreListHeaders(storeAdmin, 'vendure-store')).toEqual({ 'vendure-store': '2' });
    });

    it('reads the Stores of a global admin in no scope, also when they cover a Store', () => {
        expect(
            getStoreListHeaders({ global: true, storeIds: ['2'], sellerIds: [] }, 'vendure-store'),
        ).toBeUndefined();
    });

    it('reads the Stores of an admin of no Store in no scope', () => {
        expect(getStoreListHeaders(sellerAdmin, 'vendure-store')).toBeUndefined();
        expect(
            getStoreListHeaders({ global: false, storeIds: [], sellerIds: [] }, 'vendure-store'),
        ).toBeUndefined();
    });
});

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

describe('canSwitchScope', () => {
    it('is true for several Stores or Sellers', () => {
        expect(canSwitchScope(storeAdmin)).toBe(true);
        expect(canSwitchScope({ global: false, storeIds: ['2'], sellerIds: ['7'] })).toBe(true);
    });

    it('is true for a global role assignment next to one which grants more', () => {
        expect(canSwitchScope({ ...sellerAdmin, global: true, extendsGlobal: true })).toBe(true);
    });

    it('is false for a single Store or Seller, and with a global role assignment', () => {
        expect(canSwitchScope(sellerAdmin)).toBe(false);
        expect(canSwitchScope(globalAdmin)).toBe(false);
        expect(canSwitchScope({ ...storeAdmin, global: true })).toBe(false);
    });
});
