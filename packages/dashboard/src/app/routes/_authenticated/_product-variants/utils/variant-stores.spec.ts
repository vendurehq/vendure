import type { ProductVariantStoreListingRow } from '@/vdb/hooks/use-store-listings.js';
import { describe, expect, it } from 'vitest';

import type { StoreAvailability } from '../components/use-variant-availability.js';
import type { AvailabilityOutcome } from '../components/variant-availability-model.js';

import {
    getFirstStoreIds,
    getMarketProblems,
    getVariantStoreRow,
    storesToShowFirst,
} from './variant-stores.js';

function listing(
    id: string,
    status: ProductVariantStoreListingRow['status'] = 'LISTED',
    pending = 0,
): ProductVariantStoreListingRow {
    return {
        productVariantId: 'v',
        storeId: id,
        storeCode: id,
        status,
        implicit: false,
        sellerListings: Array.from({ length: pending }, (_, index) => ({
            id: `${id}-${index}`,
            storeId: id,
            sellerId: 's',
            seller: { id: 's', name: 'Seller' },
            status: 'PENDING' as const,
        })),
    };
}

function checked(outcomes: Record<string, AvailabilityOutcome>, currencyCode = 'EUR') {
    const markets = Object.keys(outcomes).map(code => ({ id: code, code, currencyCode }));
    return {
        store: { markets: { items: markets, totalItems: markets.length } },
        rows: markets.map(market => ({
            key: market.id,
            market,
            channels: [],
            outcome: outcomes[market.code],
        })),
    } as unknown as StoreAvailability;
}

const purchasable: AvailabilityOutcome = { kind: 'purchasable' };

describe('getVariantStoreRow()', () => {
    it('counts the Markets a guest can buy in', () => {
        const row = getVariantStoreRow(listing('a'), [], checked({ de: purchasable, fr: purchasable }));
        expect(row.exceptions).toEqual([]);
        expect(row.reach).toEqual({ reached: 2, checked: 2, more: false });
    });

    it('says when the Store has more Markets than the check covers', () => {
        const availability = checked({ de: purchasable });
        availability.store!.markets.totalItems = 30;
        expect(getVariantStoreRow(listing('a'), [], availability).reach).toEqual({
            reached: 1,
            checked: 1,
            more: true,
        });
    });

    it('has no reach for a Store that is not checked or does not sell the variant', () => {
        expect(getVariantStoreRow(listing('a'), [], undefined).reach).toBeUndefined();
        const paused = getVariantStoreRow(listing('a', 'PAUSED'), ['EUR'], checked({ de: purchasable }));
        expect(paused.reach).toBeUndefined();
        expect(paused.exceptions).toEqual([{ kind: 'paused' }]);
    });

    it('names a missing price once', () => {
        const row = getVariantStoreRow(
            listing('a'),
            ['CHF'],
            checked({ ch: { kind: 'reason', reason: 'PRICE_MISSING' } }, 'CHF'),
        );
        expect(row.exceptions).toEqual([{ kind: 'missing-price', currencyCode: 'CHF' }]);
        const unlisted = getVariantStoreRow(
            listing('a'),
            ['CHF'],
            checked({ ch: { kind: 'reason', reason: 'NOT_LISTED' } }, 'CHF'),
        );
        expect(unlisted.exceptions).toEqual([{ kind: 'missing-price', currencyCode: 'CHF' }]);
    });

    it('does not warn about a Market that leaves the variant out, while another sells it', () => {
        const left: AvailabilityOutcome = { kind: 'reason', reason: 'NOT_IN_MARKET' };
        expect(getVariantStoreRow(listing('a'), [], checked({ de: purchasable, fr: left }))).toMatchObject({
            exceptions: [],
            reach: { reached: 1, checked: 2 },
        });
        expect(getVariantStoreRow(listing('a'), [], checked({ fr: left })).exceptions).toEqual([left]);
    });

    it('warns about stock in any Market, and counts the listings that wait for approval', () => {
        const outOfStock: AvailabilityOutcome = { kind: 'reason', reason: 'OUT_OF_STOCK' };
        const row = getVariantStoreRow(
            listing('a', 'LISTED', 2),
            [],
            checked({ de: purchasable, fr: outOfStock, it: outOfStock }),
        );
        expect(row.exceptions).toEqual([{ kind: 'pending', count: 2 }, outOfStock]);
    });
});

describe('getMarketProblems()', () => {
    it('has the Markets without stock or a price, and any other reason only when no Market sells', () => {
        const outOfStock: AvailabilityOutcome = { kind: 'reason', reason: 'OUT_OF_STOCK' };
        const left: AvailabilityOutcome = { kind: 'reason', reason: 'NOT_IN_MARKET' };
        const problems = (outcomes: Record<string, AvailabilityOutcome>) =>
            getMarketProblems(checked(outcomes).rows).map(({ market }) => market?.code);
        expect(problems({ de: purchasable, fr: left, us: outOfStock })).toEqual(['us']);
        expect(problems({ fr: left, us: { kind: 'no-sales-channel' } })).toEqual(['fr', 'us']);
        expect(problems({ de: { kind: 'paused' } })).toEqual([]);
    });
});

describe('storesToShowFirst()', () => {
    it('puts the Stores with an exception first, then those that sell the variant', () => {
        const listings = [
            listing('off', 'NOT_LISTED'),
            ...['a', 'b', 'c', 'd', 'e'].map(id => listing(id)),
            listing('paused', 'PAUSED'),
            listing('missing'),
        ];
        expect(storesToShowFirst(listings, new Map([['missing', ['CHF']]]))).toEqual([
            'paused',
            'missing',
            'a',
            'b',
            'c',
            'd',
        ]);
    });

    it('keeps every Store with an exception', () => {
        const paused = Array.from({ length: 8 }, (_, index) => listing(`p${index}`, 'PAUSED'));
        expect(storesToShowFirst([listing('a'), ...paused], new Map())).toHaveLength(8);
    });
});

describe('getFirstStoreIds()', () => {
    const loaded = (count: number) => ({
        isLoading: false,
        totalItems: count,
        items: Array.from({ length: count }, (_, index) => listing(`s${index}`)),
    });

    it('is not known until the listings and the prices have loaded', () => {
        expect(getFirstStoreIds({ isLoading: true, totalItems: 0, items: [] }, new Map(), true)).toBeNull();
        expect(getFirstStoreIds(loaded(8), new Map(), false)).toBeNull();
        expect(getFirstStoreIds(loaded(8), new Map([['s7', ['CHF']]]), true)).toEqual([
            's7',
            's0',
            's1',
            's2',
            's3',
            's4',
        ]);
    });

    it('does not wait for the prices when the page shows every Store', () => {
        expect(getFirstStoreIds(loaded(6), new Map(), false)).toEqual([]);
    });

    it('names no Store when the listings fail to load', () => {
        expect(getFirstStoreIds({ isLoading: false, totalItems: 0, items: [] }, new Map(), true)).toEqual([]);
    });
});
