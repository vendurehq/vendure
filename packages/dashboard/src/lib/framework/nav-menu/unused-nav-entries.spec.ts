import { beforeAll, describe, expect, it } from 'vitest';

import { registerDefaults } from '../defaults.js';

import { getNavMenuConfig, type NavMenuItem, type NavMenuSection } from './nav-menu-extensions.js';
import {
    getUnusedNavEntryIds,
    type NavPermissions,
    SHOP_SIZE_NAV_ENTRY_IDS,
    type ShopSummary,
    withoutUnusedNavEntries,
} from './unused-nav-entries.js';

const ONE_STORE: ShopSummary = {
    storeCount: 1,
    marketCount: 1,
    salesChannelCount: 1,
    sellerCount: 1,
    priceListCount: 0,
};

const ALL = [...SHOP_SIZE_NAV_ENTRY_IDS].sort();

const superAdmin: NavPermissions = { hasPermissions: () => true, hasGlobalPermissions: () => true };

function unused(change: Partial<ShopSummary> = {}, permissions = superAdmin) {
    return getUnusedNavEntryIds({ ...ONE_STORE, ...change }, permissions).sort();
}

/** An administrator with a global role that grants everything but these permissions. */
function without(...missing: string[]): NavPermissions {
    const has = (permissions: string[]) => permissions.some(permission => !missing.includes(permission));
    return { hasPermissions: has, hasGlobalPermissions: has };
}

describe('getUnusedNavEntryIds', () => {
    it('has every entry in a shop with one of each', () => {
        expect(unused()).toEqual(ALL);
    });

    it.each<[string, Partial<ShopSummary>, string[]]>([
        ['a second Market', { marketCount: 2 }, ['customer-pools', 'listings', 'sellers']],
        [
            'a second Sales Channel',
            { salesChannelCount: 2 },
            ['customer-pools', 'listings', 'price-lists', 'sellers'],
        ],
        [
            'a price list',
            { priceListCount: 1 },
            ['customer-pools', 'listings', 'markets', 'sales-channels', 'sellers'],
        ],
        ['a Seller', { sellerCount: 2 }, ['markets', 'price-lists', 'sales-channels']],
        ['a second Store', { storeCount: 2 }, []],
    ])('shows the entries which %s needs', (_, change, expected) => {
        expect(unused(change)).toEqual(expected);
    });

    // 0 is also the number of records which the administrator may not count
    it('shows the entries of records whose count is 0', () => {
        expect(unused({ salesChannelCount: 0 })).toEqual([
            'customer-pools',
            'listings',
            'price-lists',
            'sellers',
        ]);
        expect(unused({ marketCount: 0 })).toEqual(['customer-pools', 'listings', 'sellers']);
        expect(unused({ sellerCount: 0 })).toEqual(['markets', 'price-lists', 'sales-channels']);
    });

    // The number of the Stores and Sellers they may read says nothing about the shop
    it('shows Listings, Customer pools and Sellers without a global role that reads the Sellers', () => {
        const staff = { hasPermissions: () => true, hasGlobalPermissions: () => false };
        expect(unused({}, staff)).toEqual(['markets', 'price-lists', 'sales-channels']);
    });

    it.each([
        [['ReadStore'], ['customer-pools', 'markets', 'sales-channels', 'sellers']],
        [['CreateStore'], ['customer-pools', 'sellers']],
        [['ReadProduct', 'ReadCatalog'], ['price-lists']],
        [['UpdatePriceList', 'UpdateProduct', 'UpdateCatalog'], ['price-lists']],
    ])('keeps the only way to create the first record without %s', (missing, kept) => {
        const expected = ALL.filter(id => !kept.includes(id));
        expect(unused({}, without(...missing))).toEqual(expected);
    });

    it('leaves out an entry whose records the administrator may not create', () => {
        const reader = without('ReadStore', 'CreateMarket', 'CreateSalesChannel', 'CreateSettings');
        expect(unused({}, reader)).toEqual(['listings', 'markets', 'price-lists', 'sales-channels']);
    });
});

describe('withoutUnusedNavEntries', () => {
    beforeAll(() => registerDefaults());

    const itemIds = (menu: Array<NavMenuSection | NavMenuItem>) =>
        menu.flatMap(section => ('items' in section ? (section.items ?? []).map(({ id }) => id) : []));

    // The rules name the id and the page of each entry
    it('leaves out each built-in entry of the rules', () => {
        const before = getNavMenuConfig().sections;
        const after = itemIds(withoutUnusedNavEntries(before, SHOP_SIZE_NAV_ENTRY_IDS));
        expect(
            itemIds(before)
                .filter(id => !after.includes(id))
                .sort(),
        ).toEqual(ALL);
    });

    it('keeps the entry of an extension with the id of a built-in one', () => {
        const own: NavMenuSection = {
            id: 'catalog',
            title: 'Products',
            items: [{ id: 'price-lists', title: 'Prices', url: '/erp-prices' }],
        };
        expect(withoutUnusedNavEntries([own], SHOP_SIZE_NAV_ENTRY_IDS)).toEqual([own]);
    });

    it('leaves out a section without entries', () => {
        const section: NavMenuSection = {
            id: 'catalog',
            title: 'Products',
            items: [{ id: 'listings', title: 'Listings', url: '/listings' }],
        };
        expect(withoutUnusedNavEntries([section], ['listings'])).toEqual([]);
    });
});
