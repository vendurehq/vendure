import { describe, expect, it } from 'vitest';

import {
    validateSettingsPageSearch,
    getLocationStoreSearch,
    getStoreSearch,
    getStoreSearchScope,
    validateStoreListSearch,
    validateStoreSearch,
} from './store-search.js';

// OSS-2005 — a page of an order or a customer reads its record in the Store of its link
describe('validateStoreSearch', () => {
    it('keeps a Store ID', () => {
        expect(validateStoreSearch({ store: '2' })).toEqual({ store: '2' });
        expect(validateStoreSearch({ store: 'a1b2' })).toEqual({ store: 'a1b2' });
    });

    it('keeps a numeric Store ID, which the router parses to a number', () => {
        expect(validateStoreSearch({ store: 2 })).toEqual({ store: '2' });
    });

    it('drops an empty or malformed Store', () => {
        expect(validateStoreSearch({ store: '' })).toEqual({});
        expect(validateStoreSearch({ store: { id: '2' } })).toEqual({});
        expect(validateStoreSearch({})).toEqual({});
    });

    // The language select of a page's translated fields writes `lang`, which the page must keep
    it('keeps the language of the page, with or without a Store', () => {
        expect(validateStoreSearch({ store: '2', lang: 'de' })).toEqual({ store: '2', lang: 'de' });
        expect(validateStoreSearch({ lang: 'de' })).toEqual({ lang: 'de' });
        expect(validateStoreSearch({ store: '2', lang: '' })).toEqual({ store: '2' });
        expect(validateStoreSearch({ lang: ['de'] })).toEqual({});
    });
});

describe('getStoreSearchScope', () => {
    it('is the Store of the search param', () => {
        expect(getStoreSearchScope('2')).toEqual({ kind: 'STORE', storeId: '2' });
    });

    it('is the global scope for "all"', () => {
        expect(getStoreSearchScope('all')).toEqual({ kind: 'GLOBAL' });
    });

    it('is undefined without a Store, so the page uses the Dashboard scope', () => {
        expect(getStoreSearchScope(undefined)).toBeUndefined();
    });
});

describe('getStoreSearch', () => {
    it('is the Store of a Store scope, and "all" for the global scope', () => {
        expect(getStoreSearch({ kind: 'STORE', storeId: '2', marketCode: 'eu' })).toBe('2');
        expect(getStoreSearch({ kind: 'GLOBAL' })).toBe('all');
    });

    it('is undefined for a Seller scope', () => {
        expect(getStoreSearch({ kind: 'SELLER', sellerId: '4' })).toBeUndefined();
    });
});

// OSS-2005 — a breadcrumb to another page of the same records keeps the Store of the page
describe('getLocationStoreSearch', () => {
    it('is undefined without a Store', () => {
        expect(getLocationStoreSearch({ search: {} })).toBeUndefined();
        expect(getLocationStoreSearch({ search: { lang: 'de' } })).toBeUndefined();
    });

    it('is the Store only, as a string', () => {
        expect(getLocationStoreSearch({ search: { store: 2, lang: 'de' } })).toEqual({ store: '2' });
    });

    it('keeps "all", so the linked page stays in All Stores', () => {
        expect(getLocationStoreSearch({ search: { store: 'all' } })).toEqual({ store: 'all' });
    });
});

// OSS-2005 — the Store picker of a list, such as Listings, sets its `store` search param
describe('validateStoreListSearch', () => {
    it("keeps the Store and the list's own params", () => {
        expect(validateStoreListSearch({ store: 2, page: 3, sort: 'code' })).toEqual({
            store: '2',
            page: 3,
            sort: 'code',
        });
    });

    it('drops an empty Store', () => {
        expect(validateStoreListSearch({ store: '', page: 3 })).toEqual({ page: 3 });
    });
});

describe('validateSettingsPageSearch', () => {
    it('reads the Store id as a string and keeps the other parameters', () => {
        expect(validateSettingsPageSearch({ store: 2, page: 3 })).toEqual({ store: '2', page: 3 });
        expect(validateSettingsPageSearch({ sort: 'code' })).toEqual({ sort: 'code', store: undefined });
    });

    it('refuses the All Stores value', () => {
        expect(validateSettingsPageSearch({ store: 'all', page: 1 })).toEqual({
            store: undefined,
            page: 1,
        });
    });
});
