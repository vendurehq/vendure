import { describe, expect, it } from 'vitest';

import {
    applyPurchasableVariantIds,
    extractSearchVariantIds,
    getPurchasableFilterSelection,
    isNoSearchPluginError,
    PURCHASABLE_FALSE_VALUE,
    PURCHASABLE_FILTER_ID,
    PURCHASABLE_TRUE_VALUE,
    removePurchasableColumnFilter,
    stripPurchasableFilter,
} from './purchasable-filter.js';

describe('purchasable-filter helpers', () => {
    describe('extractSearchVariantIds', () => {
        it('filters out synthetic "0" and empty variant IDs', () => {
            expect(
                extractSearchVariantIds([
                    { productVariantId: '1' },
                    { productVariantId: '0' },
                    { productVariantId: '' },
                    { productVariantId: '42' },
                ]),
            ).toEqual(['1', '42']);
        });
    });

    describe('isNoSearchPluginError', () => {
        it('detects no-search-plugin-configured errors', () => {
            expect(isNoSearchPluginError(new Error('error.no-search-plugin-configured'))).toBe(true);
            expect(isNoSearchPluginError(new Error('Network timeout'))).toBe(false);
            expect(isNoSearchPluginError(null)).toBe(false);
        });
    });

    describe('removePurchasableColumnFilter', () => {
        it('removes only purchasableFilter entries from columnFilters', () => {
            expect(
                removePurchasableColumnFilter([
                    { id: PURCHASABLE_FILTER_ID, value: [PURCHASABLE_FALSE_VALUE] },
                    { id: 'enabled', value: [true] },
                ]),
            ).toEqual([{ id: 'enabled', value: [true] }]);
            expect(removePurchasableColumnFilter(undefined)).toEqual([]);
        });
    });

    describe('getPurchasableFilterSelection', () => {
        it('returns undefined when filter is absent or empty', () => {
            expect(getPurchasableFilterSelection(undefined)).toBeUndefined();
            expect(getPurchasableFilterSelection([])).toBeUndefined();
            expect(getPurchasableFilterSelection([{ id: 'enabled', value: [true] }])).toBeUndefined();
            expect(getPurchasableFilterSelection([{ id: PURCHASABLE_FILTER_ID, value: [] }])).toBeUndefined();
        });

        it('returns true when only Purchasable is selected', () => {
            expect(
                getPurchasableFilterSelection([
                    { id: PURCHASABLE_FILTER_ID, value: [PURCHASABLE_TRUE_VALUE] },
                ]),
            ).toBe(true);
            expect(getPurchasableFilterSelection([{ id: PURCHASABLE_FILTER_ID, value: [true] }])).toBe(true);
        });

        it('returns false when only Not purchasable is selected', () => {
            expect(
                getPurchasableFilterSelection([
                    { id: PURCHASABLE_FILTER_ID, value: [PURCHASABLE_FALSE_VALUE] },
                ]),
            ).toBe(false);
            expect(getPurchasableFilterSelection([{ id: PURCHASABLE_FILTER_ID, value: [false] }])).toBe(
                false,
            );
        });

        it('returns undefined when both values are selected', () => {
            expect(
                getPurchasableFilterSelection([
                    {
                        id: PURCHASABLE_FILTER_ID,
                        value: [PURCHASABLE_TRUE_VALUE, PURCHASABLE_FALSE_VALUE],
                    },
                ]),
            ).toBeUndefined();
        });
    });

    describe('stripPurchasableFilter', () => {
        it('returns variables unchanged when no purchasableFilter is present', () => {
            const vars = { options: { filter: { _and: [{ enabled: { eq: true } }] } } };
            expect(stripPurchasableFilter(vars)).toBe(vars);
        });

        it('removes purchasableFilter and clears empty filter', () => {
            const vars = {
                options: {
                    take: 10,
                    filter: {
                        _and: [{ [PURCHASABLE_FILTER_ID]: { in: [PURCHASABLE_TRUE_VALUE] } }],
                    },
                },
            };
            expect(stripPurchasableFilter(vars)).toEqual({
                options: {
                    take: 10,
                    filter: undefined,
                },
            });
        });

        it('preserves other _and conditions and top-level search _or filters', () => {
            const vars = {
                options: {
                    filter: {
                        _or: [{ name: { contains: 'Laptop' } }],
                        _and: [
                            { [PURCHASABLE_FILTER_ID]: { in: [PURCHASABLE_FALSE_VALUE] } },
                            { facetValueId: { in: ['1'] } },
                        ],
                    },
                },
            };
            expect(stripPurchasableFilter(vars)).toEqual({
                options: {
                    filter: {
                        _or: [{ name: { contains: 'Laptop' } }],
                        _and: [{ facetValueId: { in: ['1'] } }],
                    },
                },
            });
        });
    });

    describe('applyPurchasableVariantIds', () => {
        it('only strips purchasableFilter when variantIds is undefined', () => {
            const vars = {
                options: {
                    filter: {
                        _and: [{ [PURCHASABLE_FILTER_ID]: { in: [PURCHASABLE_TRUE_VALUE] } }],
                    },
                },
            };
            expect(applyPurchasableVariantIds(vars, undefined)).toEqual({
                options: { filter: undefined },
            });
        });

        it('replaces purchasableFilter with id.in filter and preserves other conditions', () => {
            const vars = {
                options: {
                    take: 25,
                    filter: {
                        _or: [{ sku: { contains: 'LAP' } }],
                        _and: [
                            { [PURCHASABLE_FILTER_ID]: { in: [PURCHASABLE_TRUE_VALUE] } },
                            { enabled: { eq: true } },
                        ],
                    },
                },
            };
            expect(applyPurchasableVariantIds(vars, ['1', '2'])).toEqual({
                options: {
                    take: 25,
                    filter: {
                        _or: [{ sku: { contains: 'LAP' } }],
                        _and: [{ enabled: { eq: true } }, { id: { in: ['1', '2'] } }],
                    },
                },
            });
        });

        it('passes empty id.in array when no variants match', () => {
            const vars = {
                options: {
                    filter: {
                        _and: [{ [PURCHASABLE_FILTER_ID]: { in: [PURCHASABLE_FALSE_VALUE] } }],
                    },
                },
            };
            expect(applyPurchasableVariantIds(vars, [])).toEqual({
                options: {
                    filter: {
                        _and: [{ id: { in: [] } }],
                    },
                },
            });
        });
    });
});
