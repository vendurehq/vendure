import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../../../_price-lists/hooks/use-variant-price-lists.js';

import type { MarketPriceTarget } from './dedicated-list.js';
import {
    allowsMarket,
    defaultChannel,
    expectation,
    isStaleFailure,
    marketConflicts,
    previewChanges,
    previewDestinations,
    saveChanges,
    type MarketPriceEntry,
    type PriceSalesChannel,
    type PriceMarket,
} from './market-price.js';

const target: MarketPriceTarget = {
    storeId: '7',
    marketId: '12',
    currencyCode: 'EUR',
    pricesIncludeTax: true,
};

function market(id: string, overrides: Partial<PriceMarket> = {}): PriceMarket {
    return {
        id,
        code: `m${id}`,
        isDefault: false,
        currencyCode: 'EUR',
        pricesIncludeTax: true,
        taxCountryCode: null,
        countries: [],
        ...overrides,
    } as PriceMarket;
}

function country(code: string, enabled = true) {
    return { id: code, code, name: code, enabled };
}

function channel(id: string, allowed: string[], isDefault = false): PriceSalesChannel {
    return {
        id,
        code: `c${id}`,
        isDefault,
        defaultMarket: null,
        allowedMarkets: allowed.map(marketId => ({ id: marketId })),
    } as PriceSalesChannel;
}

function list(id: string, overrides: Partial<VariantPriceList> = {}): VariantPriceList {
    return {
        id,
        name: `list ${id}`,
        code: `list-${id}`,
        owner: { kind: 'STORE', storeId: '7', sellerId: null },
        isBase: false,
        enabled: true,
        currencyCode: 'EUR',
        marketIds: [],
        pricesIncludeTax: true,
        priority: 1,
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
        targets: [{ type: 'public', targetId: null }],
        ...overrides,
    } as VariantPriceList;
}

function entry(overrides: Partial<MarketPriceEntry> = {}): MarketPriceEntry {
    return {
        id: '90',
        updatedAt: '2026-12-01T10:00:00.000Z',
        type: 'FIXED_PRICE',
        price: 10900,
        percentage: null,
        minQuantity: 1,
        ...overrides,
    } as MarketPriceEntry;
}

describe('defaultChannel', () => {
    it('prefers the default sales channel when it sells in the Market', () => {
        const channels = [channel('1', ['13']), channel('2', []), channel('3', ['12'], true)];
        expect(defaultChannel(channels, '12')?.id).toBe('3');
    });

    it('falls back to the first channel that sells in the Market', () => {
        const channels = [channel('1', ['13'], true), channel('2', ['12']), channel('3', [])];
        expect(defaultChannel(channels, '12')?.id).toBe('2');
        expect(defaultChannel([channel('1', ['13'])], '12')).toBeUndefined();
    });

    it('reads an empty list of allowed Markets as every Market', () => {
        expect(allowsMarket(channel('1', []), '12')).toBe(true);
        expect(allowsMarket(channel('1', ['13']), '12')).toBe(false);
    });
});

describe('previewDestinations', () => {
    const at = market('12', { countries: [country('AT')] });
    const de = market('13', { countries: [country('DE')] });
    const ch = market('14', { currencyCode: 'CHF' });

    it('estimates each enabled country of the Market, then the other Markets in its currency', () => {
        const shared = market('12', { countries: [country('DE'), country('AT'), country('LU', false)] });
        const { destinations, hidden } = previewDestinations(shared, [shared, de, ch], channel('1', []));
        expect(destinations).toEqual([
            { marketId: '12', countryCode: 'DE', label: 'DE', target: true },
            { marketId: '12', countryCode: 'AT', label: 'AT', target: true },
            { marketId: '13', label: 'm13', target: false },
        ]);
        expect(hidden).toBe(0);
    });

    it('uses the Market’s own tax setup when it has no countries', () => {
        const everywhere = market('12');
        expect(previewDestinations(everywhere, [everywhere], channel('1', [])).destinations).toEqual([
            { marketId: '12', label: 'm12', target: true },
        ]);
    });

    it('leaves out other Markets the sales channel does not sell in', () => {
        expect(previewDestinations(at, [at, de], channel('1', ['12'])).destinations).toHaveLength(1);
        expect(previewDestinations(at, [at, de], undefined).destinations).toHaveLength(1);
    });

    it('stops at the preview limit and counts the rest', () => {
        const many = Array.from({ length: 12 }, (_, index) => market(String(20 + index)));
        const { destinations, hidden } = previewDestinations(at, [at, ...many], channel('1', []));
        expect(destinations).toHaveLength(10);
        expect(destinations[0].target).toBe(true);
        expect(hidden).toBe(3);
    });
});

describe('previewChanges', () => {
    it('previews a first price as a new Market price, without a list', () => {
        expect(previewChanges({ kind: 'set', price: 10900 }, {}, target, '5')).toEqual({
            newMarketPrices: [
                { storeId: '7', marketId: '12', productVariantId: '5', price: 10900, pricesIncludeTax: true },
            ],
        });
    });

    it('previews an upsert into the dedicated list once it exists', () => {
        expect(
            previewChanges({ kind: 'set', price: 11000 }, { list: list('30'), entry: entry() }, target, '5'),
        ).toEqual({
            upserts: [
                {
                    priceListId: '30',
                    entry: { productVariantId: '5', type: 'FIXED_PRICE', price: 11000, minQuantity: 1 },
                },
            ],
        });
    });

    it('removes the entry of the other tax basis with it, so the two never compete', () => {
        const state = { list: list('30'), other: list('31'), otherEntry: entry({ id: '91' }) };
        expect(previewChanges({ kind: 'set', price: 11000 }, state, target, '5').removals).toEqual([
            { priceListId: '31', productVariantId: '5', minQuantity: 1 },
        ]);
        expect(
            previewChanges(
                { kind: 'set', price: 11000 },
                { other: list('31'), otherEntry: entry() },
                target,
                '5',
            ),
        ).toMatchObject({ newMarketPrices: [{ price: 11000 }], removals: [{ priceListId: '31' }] });
    });

    it('previews the fallback of a removal', () => {
        expect(previewChanges({ kind: 'remove' }, { list: list('30'), entry: entry() }, target, '5')).toEqual(
            {
                removals: [{ priceListId: '30', productVariantId: '5', minQuantity: 1 }],
            },
        );
        expect(previewChanges({ kind: 'remove' }, { list: list('30') }, target, '5')).toEqual({});
    });

    it('proposes nothing without a valid change', () => {
        expect(previewChanges(undefined, { list: list('30') }, target, '5')).toEqual({});
    });
});

describe('saveChanges', () => {
    it('expects no entry on a first save, so a concurrent first save fails instead of overwriting', () => {
        expect(saveChanges({ kind: 'set', price: 10900 }, {}, '30', '5')).toEqual({
            upserts: [
                {
                    priceListId: '30',
                    entry: { productVariantId: '5', type: 'FIXED_PRICE', price: 10900, minQuantity: 1 },
                    expected: { exists: false },
                },
            ],
        });
    });

    it('expects the entry the operator saw', () => {
        const seen = entry();
        expect(
            saveChanges({ kind: 'set', price: 11000 }, { list: list('30'), entry: seen }, '30', '5').upserts,
        ).toEqual([
            {
                priceListId: '30',
                entry: { productVariantId: '5', type: 'FIXED_PRICE', price: 11000, minQuantity: 1 },
                expected: {
                    exists: true,
                    id: '90',
                    updatedAt: '2026-12-01T10:00:00.000Z',
                    type: 'FIXED_PRICE',
                    price: 10900,
                },
            },
        ]);
    });

    it('expects no entry in a list that another save created after the operator looked', () => {
        const state = { list: list('29'), entry: entry() };
        expect(saveChanges({ kind: 'set', price: 11000 }, state, '30', '5').upserts?.[0].expected).toEqual({
            exists: false,
        });
    });

    it('removes the entry it saw, and the entry of the other tax basis on a set', () => {
        expect(saveChanges({ kind: 'remove' }, { list: list('30'), entry: entry() }, '30', '5')).toEqual({
            removals: [
                {
                    priceListId: '30',
                    productVariantId: '5',
                    minQuantity: 1,
                    expected: expectation(entry()),
                },
            ],
        });
        const state = { list: list('30'), other: list('31'), otherEntry: entry({ id: '91', price: 9000 }) };
        expect(saveChanges({ kind: 'set', price: 11000 }, state, '30', '5').removals).toEqual([
            {
                priceListId: '31',
                productVariantId: '5',
                minQuantity: 1,
                expected: expectation(entry({ id: '91', price: 9000 })),
            },
        ]);
    });
});

describe('expectation', () => {
    it('names the percentage of a percentage entry, not its price', () => {
        expect(expectation(entry({ type: 'PERCENTAGE', price: null, percentage: -10 }))).toEqual({
            exists: true,
            id: '90',
            updatedAt: '2026-12-01T10:00:00.000Z',
            type: 'PERCENTAGE',
            percentage: -10,
        });
    });
});

describe('isStaleFailure', () => {
    it.each(['ENTRY_EXISTS', 'ENTRY_CHANGED', 'ENTRY_MISSING', 'ENTRY_REPLACED'])(
        'treats %s as a retry',
        code => {
            expect(isStaleFailure({ code })).toBe(true);
        },
    );

    it.each(['INVALID_ENTRY', 'VARIANT_NOT_ALLOWED', 'DUPLICATE_CHANGE'])('treats %s as an error', code => {
        expect(isStaleFailure({ code })).toBe(false);
    });
});

describe('marketConflicts', () => {
    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const priced = new Set(['40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50']);
    const none = new Set<string>();

    it('shows a higher-priority list that prices the variant, and keeps its dates', () => {
        const wholesale = list('40', {
            name: 'Wholesale',
            priority: 10,
            targets: [{ type: 'customerGroup', targetId: '3' }],
        });
        const promotion = list('41', {
            name: 'Winter sale',
            priority: 5,
            validFrom: '2027-01-01T00:00:00.000Z',
            validUntil: '2027-01-31T00:00:00.000Z',
        });
        expect(marketConflicts([promotion, wholesale], target, priced, none, now)).toEqual([
            { list: wholesale, effect: 'wins', scheduled: false },
            { list: promotion, effect: 'wins', scheduled: true },
        ]);
    });

    it('shows a list at the same priority as competing on price', () => {
        expect(marketConflicts([list('42')], target, priced, none, now)).toEqual([
            { list: list('42'), effect: 'competes', scheduled: false },
        ]);
    });

    it('shows a list-wide adjustment without an entry for the variant', () => {
        const adjustment = list('60', { priority: 3, percentageAdjustment: -10 });
        expect(marketConflicts([adjustment], target, priced, none, now)).toHaveLength(1);
        expect(marketConflicts([list('60', { priority: 3 })], target, priced, none, now)).toEqual([]);
    });

    it.each([
        ['a base list', { isBase: true, priority: 0 }],
        ['a list below the Market price', { priority: 0 }],
        ['a global list', { owner: { kind: 'GLOBAL', storeId: null, sellerId: null } }],
        ['a list of another Store', { owner: { kind: 'STORE', storeId: '8', sellerId: null } }],
        ['a disabled list', { enabled: false }],
        ['a list in another currency', { currencyCode: 'CHF' }],
        ['a list for other Markets', { marketIds: ['13'] }],
        ['an expired list', { validUntil: '2026-12-01T00:00:00.000Z' }],
    ] as const)('leaves out %s', (_, overrides) => {
        expect(
            marketConflicts(
                [list('43', { priority: 5, ...overrides } as Partial<VariantPriceList>)],
                target,
                priced,
                none,
                now,
            ),
        ).toEqual([]);
    });

    it('leaves out the dedicated lists and reports each list once', () => {
        expect(marketConflicts([list('44'), list('44')], target, priced, none, now)).toHaveLength(1);
        expect(marketConflicts([list('44')], target, priced, new Set(['44']), now)).toEqual([]);
    });
});
