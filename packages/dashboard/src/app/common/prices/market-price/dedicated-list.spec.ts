import { describe, expect, it } from 'vitest';

import {
    findMarketPriceLists,
    MARKET_PRICE_PRIORITY,
    marketPriceListCode,
    marketPriceListCodes,
    marketPriceListInput,
    marketPriceListMismatches,
    type MarketPriceTarget,
} from './dedicated-list.js';

const target: MarketPriceTarget = {
    storeId: '7',
    marketId: '12',
    currencyCode: 'EUR',
    pricesIncludeTax: true,
};

function created(overrides: Record<string, unknown> = {}) {
    const input = marketPriceListInput(target, 'at');
    return {
        id: '30',
        code: input.code,
        owner: { kind: 'STORE' as const, storeId: '7', sellerId: null },
        isBase: false,
        currencyCode: 'EUR',
        marketIds: ['12'],
        pricesIncludeTax: true,
        targets: [{ type: 'public', targetId: null }],
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
        priority: input.priority,
        enabled: true,
        ...overrides,
    } as Parameters<typeof marketPriceListMismatches>[0] & { id: string };
}

describe('marketPriceListCode', () => {
    it('names the Market, the currency and the tax basis', () => {
        expect(marketPriceListCode(target)).toBe('market-price-12-eur-incl-tax');
        expect(marketPriceListCode({ ...target, pricesIncludeTax: false })).toBe(
            'market-price-12-eur-excl-tax',
        );
        expect(marketPriceListCodes(target)).toEqual([
            'market-price-12-eur-incl-tax',
            'market-price-12-eur-excl-tax',
        ]);
    });

    it('keeps a new currency of the Market apart from the old one', () => {
        expect(marketPriceListCode({ ...target, currencyCode: 'CHF' })).not.toBe(marketPriceListCode(target));
    });
});

describe('marketPriceListInput', () => {
    it('creates a public, undated Store list for one Market, one step above the base', () => {
        expect(marketPriceListInput(target, 'at')).toEqual({
            owner: { kind: 'STORE', storeId: '7' },
            name: 'Market price · at · EUR incl. tax',
            code: 'market-price-12-eur-incl-tax',
            currencyCode: 'EUR',
            marketIds: ['12'],
            pricesIncludeTax: true,
            priority: 1,
            enabled: true,
            targets: [{ type: 'public' }],
        });
        expect(MARKET_PRICE_PRIORITY).toBe(1);
    });

    // Every administrator sees the saved name, whatever language their Dashboard uses.
    it('names the list from codes only, in one fixed format', () => {
        expect(marketPriceListInput({ ...target, pricesIncludeTax: false }, 'ch').name).toBe(
            'Market price · ch · EUR excl. tax',
        );
    });
});

describe('marketPriceListMismatches', () => {
    it('accepts the list the flow creates', () => {
        expect(marketPriceListMismatches(created(), target)).toEqual([]);
    });

    it('ignores a new name', () => {
        expect(marketPriceListMismatches(created({ name: 'Austria' }), target)).toEqual([]);
    });

    it.each([
        ['base', { isBase: true }],
        ['currency', { currencyCode: 'CHF' }],
        ['markets', { marketIds: [] }],
        ['markets', { marketIds: ['12', '13'] }],
        ['taxBasis', { pricesIncludeTax: null }],
        ['taxBasis', { pricesIncludeTax: false }],
        ['audience', { targets: [{ type: 'customerGroup', targetId: '3' }] }],
        [
            'audience',
            {
                targets: [
                    { type: 'public', targetId: null },
                    { type: 'customer', targetId: '4' },
                ],
            },
        ],
        ['dates', { validFrom: '2027-01-01T00:00:00.000Z' }],
        ['dates', { validUntil: '2027-01-31T00:00:00.000Z' }],
        ['adjustment', { percentageAdjustment: 10 }],
        ['priority', { priority: 5 }],
        ['priority', { priority: 0 }],
        ['disabled', { enabled: false }],
    ])('names a changed %s', (mismatch, overrides) => {
        expect(marketPriceListMismatches(created(overrides), target)).toEqual([mismatch]);
    });

    it('treats a list someone else set up with the code as foreign', () => {
        // For example a sale that a merchant gave the code by hand: dated, higher priority.
        expect(
            marketPriceListMismatches(
                created({ validFrom: '2027-01-01T00:00:00.000Z', priority: 5, marketIds: [] }),
                target,
            ),
        ).toEqual(['markets', 'dates', 'priority']);
    });
});

describe('findMarketPriceLists', () => {
    const excl = { ...target, pricesIncludeTax: false };
    const other = created({ id: '31', code: marketPriceListCode(excl), pricesIncludeTax: false });

    it('finds the list of the basis and an unchanged list of the other basis', () => {
        const found = findMarketPriceLists([other, created()], target);
        expect(found.list?.id).toBe('30');
        expect(found.mismatches).toEqual([]);
        expect(found.other?.id).toBe('31');
    });

    it('reports a changed list and leaves a changed list of the other basis alone', () => {
        const found = findMarketPriceLists(
            [created({ priority: 3 }), { ...other, validUntil: '2027-01-01T00:00:00.000Z' }],
            target,
        );
        expect(found.mismatches).toEqual(['priority']);
        expect(found.other).toBeUndefined();
    });

    it('ignores the codes on lists of other owners', () => {
        const global = created({ owner: { kind: 'GLOBAL', storeId: null, sellerId: null } });
        const otherStore = created({ owner: { kind: 'STORE', storeId: '8', sellerId: null } });
        expect(findMarketPriceLists([global, otherStore], target)).toEqual({
            list: undefined,
            mismatches: [],
            other: undefined,
        });
    });
});
