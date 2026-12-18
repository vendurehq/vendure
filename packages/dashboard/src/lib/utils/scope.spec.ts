import { afterEach, describe, expect, it } from 'vitest';

import {
    chooseDefaultScope,
    chooseLoginScope,
    getSavedScopes,
    getScopeCoverage,
    getScopeHeaders,
    getScopeKey,
    getScopeRefusal,
    getStoreListHeaders,
    isScopeCovered,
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
                severalStores: true,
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
                severalStores: true,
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
                severalStores: true,
            }),
        ).toEqual({ kind: 'SELLER', sellerId: '7' });
    });

    // On a single-Store install the server gives the global scope its Store, and what the admin
    // creates there stays global
    it('chooses the global scope for a global admin of a single Store, unless they saved another scope', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: undefined,
                severalStores: false,
            }),
        ).toEqual({ kind: 'GLOBAL' });
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '1' },
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: undefined,
                severalStores: false,
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('chooses the first Store for a Store admin of a single Store', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: storeAdmin,
                firstStoreId: '2',
                firstSellerId: undefined,
                severalStores: false,
            }),
        ).toEqual({ kind: 'STORE', storeId: '2' });
    });

    // A scope with a Store is never global on the server, also for the default Store
    it('chooses the first Store for a global admin of several Stores, the global scope without one, unless they saved another scope', () => {
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: '7',
                severalStores: true,
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
        expect(
            chooseDefaultScope({
                lastScope: undefined,
                coverage: globalAdmin,
                firstStoreId: undefined,
                firstSellerId: '7',
                severalStores: true,
            }),
        ).toEqual({ kind: 'GLOBAL' });
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '1' },
                coverage: globalAdmin,
                firstStoreId: '1',
                firstSellerId: undefined,
                severalStores: true,
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('chooses nothing without coverage', () => {
        expect(
            chooseDefaultScope({
                lastScope: { kind: 'STORE', storeId: '2' },
                coverage: { global: false, storeIds: [], sellerIds: [] },
                firstStoreId: undefined,
                firstSellerId: undefined,
                severalStores: true,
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

    // The ScopeProvider picks the first Store once the Stores are loaded
    it('chooses no scope for a global admin, or their saved Store', () => {
        expect(chooseLoginScope(scopes(['ReadProduct'], ['2']), [])).toBeUndefined();
        expect(chooseLoginScope(scopes(['ReadProduct'], []), [])).toBeUndefined();
        expect(chooseLoginScope(scopes(['ReadProduct'], []), [{ kind: 'STORE', storeId: '3' }])).toEqual({
            kind: 'STORE',
            storeId: '3',
        });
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

describe('getSavedScopes() with a single Store', () => {
    const globalAdminScopes = { global: ['ReadProduct'], stores: [] };
    const storeAdminScopes = { global: [], stores: [{ storeId: '1', permissions: ['ReadProduct'] }] };

    // The server gives a global context the only Store; a request which names it is not global
    it('reads the active Channel of a Dashboard before 4.0.0 as the global scope for a global admin', () => {
        expect(chooseLoginScope(globalAdminScopes, getSavedScopes({ activeChannelId: '1' }, '1'))).toEqual({
            kind: 'GLOBAL',
        });
    });

    it('keeps the active Channel as a Store scope when it is not the only Store, or there are several', () => {
        expect(chooseLoginScope(storeAdminScopes, getSavedScopes({ activeChannelId: '1' }, '2'))).toEqual({
            kind: 'STORE',
            storeId: '1',
        });
        expect(
            pickLastScope(getSavedScopes({ activeChannelId: '1' }), {
                global: true,
                storeIds: [],
                sellerIds: [],
            }),
        ).toEqual({ kind: 'STORE', storeId: '1' });
    });

    it('keeps the scope saved by this Dashboard', () => {
        const activeScope = { kind: 'STORE', storeId: '1' };
        expect(
            chooseLoginScope(globalAdminScopes, getSavedScopes({ activeScope, activeChannelId: '1' }, '1')),
        ).toEqual(activeScope);
    });

    it('leaves a Store admin in their Store, as they do not cover the global scope', () => {
        expect(chooseLoginScope(storeAdminScopes, getSavedScopes({ activeChannelId: '1' }, '1'))).toEqual({
            kind: 'STORE',
            storeId: '1',
        });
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
