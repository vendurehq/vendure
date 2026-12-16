import { describe, expect, it } from 'vitest';

import type { PriceStores, VariantPriceList } from '../../_price-lists/hooks/use-variant-price-lists.js';

import {
    canPriceProduct,
    comparePrices,
    inheritedPrice,
    isSharedDefault,
    marketReach,
    needsBasePrice,
    parsePrice,
    priceKey,
    priceTarget,
    readableList,
    type PriceAccess,
    type PriceRow,
} from './variant-prices.js';

const store = { kind: 'STORE', storeId: 'eu', sellerId: null } as const;
const global = { kind: 'GLOBAL', storeId: null, sellerId: null } as const;
const base: VariantPriceList = {
    id: 'eu-base',
    name: 'Regular',
    code: 'base-eur',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: store,
    isBase: true,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: true,
    targets: [{ type: 'public', targetId: null }],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const shared = { ...base, id: 'shared', owner: global, isBase: false, code: 'default-eur' };
const austria = { ...base, id: 'at', isBase: false, code: 'austria', marketIds: ['2'], priority: 1 };
const row: PriceRow = { list: shared, type: 'FIXED_PRICE', value: '100.00', minQuantity: 1 };

const stores: PriceStores = {
    totalItems: 2,
    items: [
        {
            status: 'LISTED',
            sellerListings: [{ sellerId: 's', status: 'APPROVED' }],
            store: {
                id: 'eu',
                code: 'europe',
                markets: {
                    totalItems: 3,
                    items: [
                        { id: '1', code: 'DE', currencyCode: 'EUR' },
                        { id: '2', code: 'AT', currencyCode: 'EUR' },
                        { id: '3', code: 'CH', currencyCode: 'CHF' },
                    ],
                },
            },
        },
        {
            status: 'LISTED',
            sellerListings: [{ sellerId: 's', status: 'PENDING' }],
            store: {
                id: 'other',
                code: 'other',
                markets: { totalItems: 1, items: [{ id: '4', code: 'FR', currencyCode: 'EUR' }] },
            },
        },
    ],
};

describe('variant price identity', () => {
    it('recognizes the global default by its reserved currency code and keeps it distinct from Store copies', () => {
        expect(isSharedDefault(shared)).toBe(true);
        expect(isSharedDefault({ ...shared, code: 'default-usd' })).toBe(false);
        expect(isSharedDefault({ ...shared, owner: store })).toBe(false);
        expect(isSharedDefault({ ...shared, isBase: true })).toBe(false);
        const publicList = { ...shared, id: 'sale', code: 'sale' };
        expect(isSharedDefault(publicList)).toBe(false);
        expect(inheritedPrice(base, [row])).toEqual(row);
        expect(inheritedPrice(base, [{ ...row, remove: true }])).toBeUndefined();
        expect(inheritedPrice(base, [{ ...row, list: publicList }])).toBeUndefined();
        expect(inheritedPrice(base, [{ ...row, list: publicList }, row])).toEqual(row);
        expect(inheritedPrice(austria, [row])).toBeUndefined();
        expect(priceKey(row)).not.toBe(priceKey({ ...row, list: base }));
        expect(priceKey(row)).not.toBe(priceKey({ ...row, minQuantity: 10 }));
        expect([austria, base, shared].sort(comparePrices)).toEqual([shared, base, austria]);
    });

    it('intersects the named Markets, owner, listing and currency without claiming full coverage of partial data', () => {
        expect(marketReach(base, stores, true)).toEqual({ names: ['DE', 'AT'], complete: true });
        expect(marketReach(austria, stores, true)).toEqual({ names: ['AT'], complete: true });
        expect(marketReach(shared, stores, true).names).toEqual(['europe · DE', 'europe · AT', 'other · FR']);
        expect(marketReach(shared, stores, true, [{ ...row, list: base }]).names).toEqual(['FR']);
        const seller = { ...base, owner: { kind: 'SELLER' as const, storeId: null, sellerId: 's' } };
        expect(marketReach(seller, stores, true).names).toEqual(['DE', 'AT']);
        expect(canPriceProduct(seller, store, stores)).toBe(true);
        expect(marketReach(shared, stores, false).complete).toBe(false);
        expect(marketReach(shared, { ...stores, totalItems: 100 }, true).complete).toBe(false);
        expect(
            marketReach(base, { totalItems: 1, items: [{ ...stores.items[0], status: 'PAUSED' }] }, true)
                .names,
        ).toEqual([]);
        expect(marketReach(austria, undefined, true)).toEqual({ names: [], complete: false });
    });

    it('requires a current Market before suggesting a missing base price, even with partial coverage', () => {
        const retired = { ...base, currencyCode: 'USD' as const };
        expect(needsBasePrice(base, stores)).toBe(true);
        expect(needsBasePrice(retired, stores)).toBe(false);
        expect(marketReach(retired, stores, true)).toEqual({ names: [], complete: true });
        const [item] = stores.items;
        const partial = {
            ...stores,
            items: [
                { ...item, store: { ...item.store, markets: { ...item.store.markets, totalItems: 40 } } },
            ],
        };
        expect(marketReach(retired, partial, true)).toEqual({ names: [], complete: false });
        expect(needsBasePrice(retired, partial)).toBe(false);
        expect(needsBasePrice(base, partial)).toBe(true);
    });

    it('limits local writes and links to the role, including for product-only editors', () => {
        const access: PriceAccess = {
            product: global,
            scope: { kind: 'STORE', storeId: 'eu' },
            updateProducts: true,
            globalProducts: false,
            updateLists: false,
            globalLists: false,
        };
        const other = { ...base, owner: { ...store, storeId: 'other' } };
        expect(priceTarget(base, 1, access)).toMatchObject({ kind: 'variant', scope: access.scope });
        expect(priceTarget(base, 10, access)).toBeUndefined();
        expect(priceTarget(shared, 1, access)).toBeUndefined();
        const globalEditor = { ...access, globalProducts: true };
        expect(priceTarget(shared, 1, globalEditor)).toMatchObject({
            kind: 'variant',
            scope: { kind: 'GLOBAL' },
        });
        expect(
            priceTarget(
                { ...base, owner: { kind: 'SELLER', sellerId: 'seller', storeId: null } },
                1,
                globalEditor,
            ),
        ).toBeUndefined();
        expect(priceTarget(austria, 1, access)).toBeUndefined();
        expect(priceTarget(austria, 10, { ...access, updateLists: true })).toEqual({
            kind: 'list',
            scope: access.scope,
        });
        expect(priceTarget(other, 1, { ...access, updateLists: true })).toBeUndefined();
        expect(priceTarget(other, 1, { ...access, globalLists: true })).toEqual({
            kind: 'list',
            scope: { kind: 'GLOBAL' },
        });
        expect(readableList(other, access.scope)).toBe(false);
        expect(readableList(shared, access.scope)).toBe(true);
        expect(canPriceProduct(shared, store)).toBe(false);
        expect(canPriceProduct(other, global)).toBe(true);
    });

    it('keeps zero, invalid input and a percentage separate, respecting server precision', () => {
        const parse = (value: string, type = row.type) =>
            parsePrice({ ...row, type, value }, 2, n => Math.round(n * 100));
        expect(parse('0')).toBe(0);
        expect(parse('12,50')).toBe(1250);
        for (const invalid of ['', '.', '1.2.3', '-1', '1.001', '5e2']) {
            expect(parse(invalid)).toBeUndefined();
        }
        expect(parse('20.5', 'PERCENTAGE_DISCOUNT')).toBe(20.5);
        expect(parse('0', 'PERCENTAGE_DISCOUNT')).toBeUndefined();
        expect(parse('101', 'PERCENTAGE_DISCOUNT')).toBeUndefined();
        expect(parse('100', 'PERCENTAGE_DISCOUNT')).toBe(100);
    });
});
