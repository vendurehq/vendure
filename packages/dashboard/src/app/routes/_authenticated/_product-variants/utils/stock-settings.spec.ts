import { describe, expect, it } from 'vitest';

import { getSaleableStock, resolveEffectiveStockSettings } from './stock-settings.js';

describe('resolveEffectiveStockSettings', () => {
    const loaded = { storeTrackInventory: true, storeOutOfStockThreshold: 5 };

    it('resolves INHERIT to the Store track-inventory value', () => {
        const result = resolveEffectiveStockSettings({
            trackInventory: 'INHERIT',
            useGlobalOutOfStockThreshold: false,
            outOfStockThreshold: 0,
            ...loaded,
        });
        expect(result.inheritedTrackInventory).toBe(true);
        expect(result.effectiveTrackInventory).toBe(true);
    });

    it('resolves INHERIT to the Store value when the Store does not track', () => {
        const result = resolveEffectiveStockSettings({
            trackInventory: 'INHERIT',
            useGlobalOutOfStockThreshold: false,
            outOfStockThreshold: 0,
            storeTrackInventory: false,
            storeOutOfStockThreshold: 5,
        });
        expect(result.effectiveTrackInventory).toBe(false);
    });

    it('uses the explicit TRUE/FALSE value regardless of the Store', () => {
        expect(
            resolveEffectiveStockSettings({
                trackInventory: 'TRUE',
                useGlobalOutOfStockThreshold: false,
                outOfStockThreshold: 0,
                storeTrackInventory: false,
                storeOutOfStockThreshold: 5,
            }).effectiveTrackInventory,
        ).toBe(true);
        expect(
            resolveEffectiveStockSettings({
                trackInventory: 'FALSE',
                useGlobalOutOfStockThreshold: false,
                outOfStockThreshold: 0,
                ...loaded,
            }).effectiveTrackInventory,
        ).toBe(false);
    });

    it('leaves the inherited value undefined until the Store loads', () => {
        const result = resolveEffectiveStockSettings({
            trackInventory: 'INHERIT',
            useGlobalOutOfStockThreshold: false,
            outOfStockThreshold: 3,
            storeTrackInventory: undefined,
            storeOutOfStockThreshold: undefined,
        });
        expect(result.inheritedTrackInventory).toBeUndefined();
        expect(result.effectiveTrackInventory).toBeUndefined();
    });

    it('displays the variant threshold and enables the input when not inheriting', () => {
        const result = resolveEffectiveStockSettings({
            trackInventory: 'INHERIT',
            useGlobalOutOfStockThreshold: false,
            outOfStockThreshold: 12,
            ...loaded,
        });
        expect(result.displayedThreshold).toBe(12);
        expect(result.thresholdDisabled).toBe(false);
    });

    it("displays the Store's threshold and disables the input when inheriting", () => {
        const result = resolveEffectiveStockSettings({
            trackInventory: 'INHERIT',
            useGlobalOutOfStockThreshold: true,
            // The variant's own value is preserved but not shown while inheriting.
            outOfStockThreshold: 12,
            ...loaded,
        });
        expect(result.displayedThreshold).toBe(5);
        expect(result.thresholdDisabled).toBe(true);
    });

    it('falls back to 0 for the displayed threshold when values are missing', () => {
        expect(
            resolveEffectiveStockSettings({
                trackInventory: 'INHERIT',
                useGlobalOutOfStockThreshold: false,
                outOfStockThreshold: null,
                ...loaded,
            }).displayedThreshold,
        ).toBe(0);
        expect(
            resolveEffectiveStockSettings({
                trackInventory: 'INHERIT',
                useGlobalOutOfStockThreshold: true,
                outOfStockThreshold: 12,
                storeTrackInventory: undefined,
                storeOutOfStockThreshold: undefined,
            }).displayedThreshold,
        ).toBe(0);
    });
});

// OSS-1610 — the Saleable column of the stock-by-location table
describe('effectiveThreshold', () => {
    const base = { trackInventory: 'INHERIT' as const, outOfStockThreshold: 7, storeTrackInventory: true };

    it("is the Store's threshold while inheriting", () => {
        expect(
            resolveEffectiveStockSettings({
                ...base,
                useGlobalOutOfStockThreshold: true,
                storeOutOfStockThreshold: 3,
            }).effectiveThreshold,
        ).toBe(3);
    });

    it("is unknown while the Store's threshold loads", () => {
        expect(
            resolveEffectiveStockSettings({
                ...base,
                useGlobalOutOfStockThreshold: true,
                storeOutOfStockThreshold: undefined,
            }).effectiveThreshold,
        ).toBeUndefined();
    });

    it("is the variant's own threshold otherwise, also while the Store loads", () => {
        expect(
            resolveEffectiveStockSettings({
                ...base,
                useGlobalOutOfStockThreshold: false,
                storeOutOfStockThreshold: undefined,
            }).effectiveThreshold,
        ).toBe(7);
    });

    it('is 0 while the own threshold input is empty', () => {
        for (const outOfStockThreshold of [null, Number.NaN]) {
            expect(
                resolveEffectiveStockSettings({
                    ...base,
                    outOfStockThreshold,
                    useGlobalOutOfStockThreshold: false,
                    storeOutOfStockThreshold: 3,
                }).effectiveThreshold,
            ).toBe(0);
        }
    });
});

describe('getSaleableStock', () => {
    it('subtracts allocated stock and the threshold from the stock on hand', () => {
        expect(getSaleableStock({ stockOnHand: 100, stockAllocated: 4, threshold: 5, tracked: true })).toBe(
            91,
        );
    });

    it('adds back a negative threshold (backorders)', () => {
        expect(getSaleableStock({ stockOnHand: 10, stockAllocated: 0, threshold: -5, tracked: true })).toBe(
            15,
        );
    });

    it('reads an empty stock-on-hand input as 0', () => {
        expect(getSaleableStock({ stockOnHand: null, stockAllocated: 2, threshold: 0, tracked: true })).toBe(
            -2,
        );
    });

    it('has no limit when the location does not track inventory', () => {
        expect(
            getSaleableStock({ stockOnHand: 10, stockAllocated: 0, threshold: undefined, tracked: false }),
        ).toBeNull();
    });

    it('is unknown while the tracking or the threshold loads', () => {
        expect(
            getSaleableStock({ stockOnHand: 10, stockAllocated: 0, threshold: 0, tracked: undefined }),
        ).toBeUndefined();
        expect(
            getSaleableStock({ stockOnHand: 10, stockAllocated: 0, threshold: undefined, tracked: true }),
        ).toBeUndefined();
    });
});
