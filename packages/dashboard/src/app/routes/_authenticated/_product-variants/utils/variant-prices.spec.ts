import { describe, expect, it } from 'vitest';

import type { PriceStores, VariantPriceList } from '../../_price-lists/hooks/use-variant-price-lists.js';

import {
    allowsPercentage,
    canPriceProduct,
    comparePrices,
    estimateMarket,
    inheritedPrice,
    isSharedDefault,
    marketReach,
    MAX_QUANTITY,
    needsBasePrice,
    parsePrice,
    priceKey,
    priceTarget,
    readableList,
    rebaseDraft,
    taxBasis,
    validQuantity,
    variantPriceFields,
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
                        { id: '1', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: true },
                        { id: '2', code: 'AT', currencyCode: 'EUR', pricesIncludeTax: true },
                        { id: '3', code: 'CH', currencyCode: 'CHF', pricesIncludeTax: true },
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
                markets: {
                    totalItems: 1,
                    items: [{ id: '4', code: 'FR', currencyCode: 'EUR', pricesIncludeTax: false }],
                },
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
        expect(marketReach(base, stores, true)).toMatchObject({ names: ['DE', 'AT'], complete: true });
        expect(marketReach(austria, stores, true)).toMatchObject({ names: ['AT'], complete: true });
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
        expect(marketReach(austria, undefined, true)).toEqual({ markets: [], names: [], complete: false });
    });

    it('requires a current Market before suggesting a missing base price, even with partial coverage', () => {
        const retired = { ...base, currencyCode: 'USD' as const };
        expect(needsBasePrice(base, stores)).toBe(true);
        expect(needsBasePrice(retired, stores)).toBe(false);
        expect(marketReach(retired, stores, true)).toEqual({ markets: [], names: [], complete: true });
        const [item] = stores.items;
        const partial = {
            ...stores,
            items: [
                { ...item, store: { ...item.store, markets: { ...item.store.markets, totalItems: 40 } } },
            ],
        };
        expect(marketReach(retired, partial, true)).toEqual({ markets: [], names: [], complete: false });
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

    it('names a tax basis only when the list sets one or every reached Market agrees', () => {
        const inherit = { ...base, pricesIncludeTax: null };
        const [de, at, , fr] = [
            ...stores.items[0].store.markets.items,
            ...stores.items[1].store.markets.items,
        ];
        expect(taxBasis(base, marketReach(base, stores, true))).toBe(true);
        expect(
            taxBasis({ ...base, pricesIncludeTax: false }, { markets: [de], names: [], complete: true }),
        ).toBe(false);
        // A list without its own setting follows its only Market, or Markets that agree.
        expect(taxBasis(inherit, { markets: [de], names: ['DE'], complete: true })).toBe(true);
        expect(taxBasis(inherit, { markets: [de, at], names: [], complete: true })).toBe(true);
        expect(taxBasis(inherit, { markets: [de, fr], names: [], complete: true })).toBeUndefined();
        expect(taxBasis(inherit, { markets: [de], names: [], complete: false })).toBeUndefined();
        expect(taxBasis(inherit, { markets: [], names: [], complete: true })).toBeUndefined();
    });

    it('estimates gross prices only for the active Market when it is the price’s only, fully known Market', () => {
        const [de, at] = stores.items[0].store.markets.items;
        const active = { ...de, defaultTaxZone: { id: 'de' } };
        const one = { markets: [de], names: ['DE'], complete: true };
        const price = { list: base, id: 'eu-1', type: 'FIXED_PRICE' as const, value: '49', minQuantity: 1 };
        expect(estimateMarket(price, one, active)).toBe(active);
        // Another Market of the same Store, also in euros.
        expect(estimateMarket(price, one, { ...at, defaultTaxZone: null })).toBeUndefined();
        expect(estimateMarket(price, one, undefined)).toBeUndefined();
        // Shared by DE and AT, or with coverage that a short page leaves unknown.
        expect(
            estimateMarket(price, { markets: [de, at], names: [], complete: true }, active),
        ).toBeUndefined();
        expect(estimateMarket(price, { ...one, complete: false }, active)).toBeUndefined();
        for (const other of [
            { ...price, minQuantity: 5 },
            { ...price, type: 'PERCENTAGE_DISCOUNT' as const },
            { ...price, remove: true },
            { ...price, list: { ...base, enabled: false } },
            { ...price, list: austria },
            { ...price, list: shared },
            { ...price, list: { ...base, currencyCode: 'USD' as const } },
        ]) {
            expect(estimateMarket(other, one, active)).toBeUndefined();
        }
    });

    it('maps the legacy price field only to the one stored quantity-one base price per currency', () => {
        const usd = { ...base, id: 'eu-usd', currencyCode: 'USD' as const, code: 'base-usd' };
        const sharedUsd = { ...shared, id: 'shared-usd', currencyCode: 'USD' as const, code: 'default-usd' };
        const stored = (list: VariantPriceList, minQuantity = 1, type: PriceRow['type'] = 'FIXED_PRICE') => ({
            list,
            id: `${list.id}-${minQuantity}`,
            minQuantity,
            type,
            value: '1',
        });
        // The rows in editor order, the prices in the order ProductVariant.prices returns them.
        const rows = [
            stored(austria),
            stored(base, 10),
            stored({ ...austria, id: 'sale' }, 1, 'PERCENTAGE_DISCOUNT'),
            stored(base),
            stored(shared),
            stored(sharedUsd),
            // Not stored yet: ProductVariant.prices cannot hold it.
            { ...stored({ ...base, id: 'eu-gbp', currencyCode: 'GBP' as const }), id: undefined },
            stored(usd),
        ];
        const prices = [{ currencyCode: 'USD' }, { currencyCode: 'EUR' }, { currencyCode: 'GBP' }];
        expect(variantPriceFields(rows, prices, store)).toEqual(
            new Map([
                [priceKey(stored(usd)), 'prices.0.price'],
                [priceKey(stored(base)), 'prices.1.price'],
            ]),
        );
        // A global product in a global context: the global default lists.
        expect(variantPriceFields(rows, prices, global)).toEqual(
            new Map([
                [priceKey(stored(sharedUsd)), 'prices.0.price'],
                [priceKey(stored(shared)), 'prices.1.price'],
            ]),
        );
        expect(variantPriceFields(rows, prices, { kind: 'STORE', storeId: 'other' }).size).toBe(0);
        expect(
            variantPriceFields(rows, [...prices, { currencyCode: 'EUR' }], store).has(priceKey(stored(base))),
        ).toBe(false);
        const second = { ...base, id: 'second' };
        expect(variantPriceFields([...rows, stored(second)], prices, store).has(priceKey(stored(base)))).toBe(
            false,
        );
        expect(variantPriceFields(rows, undefined, store).size).toBe(0);
        expect(variantPriceFields(rows, prices, undefined).size).toBe(0);
    });

    it('accepts whole quantities within the integer column and percentages on lists that adjust a base price', () => {
        for (const valid of [1, 10, MAX_QUANTITY]) expect(validQuantity(valid)).toBe(true);
        for (const invalid of [0, -1, 1.5, Number.NaN, MAX_QUANTITY + 1])
            expect(validQuantity(invalid)).toBe(false);
        expect(allowsPercentage(austria)).toBe(true);
        expect(allowsPercentage(base)).toBe(false);
        expect(allowsPercentage(shared)).toBe(false);
        expect(allowsPercentage({ ...austria, owner: global })).toBe(false);
    });

    it('puts only the custom fields which the operator changed over the price that is stored now', () => {
        const read = { ...row, customFields: { note: 'old', terms: '30 days' } };
        const stored = { ...row, id: 'now', value: '90.00', customFields: { note: 'old', terms: '60 days' } };
        const draft = { ...read, value: '120.00', customFields: { ...read.customFields, note: 'new' } };
        expect(rebaseDraft(draft, read, stored)).toMatchObject({
            id: 'now',
            value: '120.00',
            customFields: { note: 'new', terms: '60 days' },
        });
        expect(rebaseDraft({ ...read, value: '120.00' }, read, stored)?.customFields).toEqual(
            stored.customFields,
        );
        // The stored price is gone, so the draft creates it again with all its custom fields
        expect(rebaseDraft(draft, read, undefined)?.customFields).toEqual(draft.customFields);
    });
});
