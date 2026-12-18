import { describe, expect, it } from 'vitest';

import {
    GLOBAL_OWNER_VALUE,
    OWNER_FILTER_ID,
    ownerFilterCondition,
    SELLER_OWNER_VALUE,
    storeIdOfOwnerValue,
    storeOwnerValue,
    stripOwnerFilter,
    transformOwnerFilter,
} from './owner-filter.js';

describe('ownerFilterCondition()', () => {
    it('matches global rows by both owner columns being null', () => {
        expect(ownerFilterCondition(GLOBAL_OWNER_VALUE)).toEqual({
            _and: [{ ownerStoreId: { isNull: true } }, { ownerSellerId: { isNull: true } }],
        });
    });

    it('matches the rows of any Seller', () => {
        expect(ownerFilterCondition(SELLER_OWNER_VALUE)).toEqual({ ownerSellerId: { isNull: false } });
    });

    it('matches the rows of one Store', () => {
        expect(ownerFilterCondition(storeOwnerValue('2'))).toEqual({ ownerStoreId: { eq: '2' } });
    });

    it('ignores a value it does not know', () => {
        expect(ownerFilterCondition('store:')).toBeUndefined();
        expect(ownerFilterCondition('other')).toBeUndefined();
    });
});

describe('storeIdOfOwnerValue()', () => {
    it('is the Store of a value for one Store', () => {
        expect(storeIdOfOwnerValue(storeOwnerValue('2'))).toBe('2');
    });

    it.each([[GLOBAL_OWNER_VALUE], [SELLER_OWNER_VALUE], ['store:'], [2], [undefined]])(
        'is undefined for %o',
        value => {
            expect(storeIdOfOwnerValue(value)).toBeUndefined();
        },
    );
});

describe('transformOwnerFilter()', () => {
    it('replaces the Owner filter with an OR of the picked owners, keeping the other conditions', () => {
        const variables = {
            options: {
                take: 10,
                filter: {
                    _and: [
                        { name: { contains: 'a' } },
                        { [OWNER_FILTER_ID]: { in: [GLOBAL_OWNER_VALUE, storeOwnerValue('3'), 'junk'] } },
                    ],
                },
            },
        };
        expect(transformOwnerFilter(variables)).toEqual({
            options: {
                take: 10,
                filter: {
                    _and: [
                        { name: { contains: 'a' } },
                        {
                            _or: [
                                {
                                    _and: [
                                        { ownerStoreId: { isNull: true } },
                                        { ownerSellerId: { isNull: true } },
                                    ],
                                },
                                { ownerStoreId: { eq: '3' } },
                            ],
                        },
                    ],
                },
            },
        });
    });

    it('drops the Owner filter condition when all values are unknown or empty', () => {
        const onlyOwner = {
            options: {
                take: 10,
                filter: { _and: [{ [OWNER_FILTER_ID]: { in: ['junk'] } }] },
            },
        };
        expect(transformOwnerFilter(onlyOwner)).toEqual({
            options: { take: 10, filter: undefined },
        });
        const withOther = {
            options: {
                filter: { _and: [{ name: { contains: 'a' } }, { [OWNER_FILTER_ID]: { in: [] } }] },
            },
        };
        expect(transformOwnerFilter(withOther)).toEqual({
            options: { filter: { _and: [{ name: { contains: 'a' } }] } },
        });
    });

    it('returns variables without the Owner filter unchanged', () => {
        const variables = { options: { filter: { _and: [{ name: { contains: 'a' } }] } } };
        expect(transformOwnerFilter(variables)).toBe(variables);
        const noFilter = { options: { take: 5 } };
        expect(transformOwnerFilter(noFilter)).toBe(noFilter);
    });
});

describe('stripOwnerFilter()', () => {
    it('strips OWNER_FILTER_ID while keeping other _and conditions', () => {
        const variables = {
            options: {
                take: 10,
                filter: {
                    _and: [
                        { name: { contains: 'a' } },
                        { [OWNER_FILTER_ID]: { in: [storeOwnerValue('2')] } },
                    ],
                },
            },
        };
        expect(stripOwnerFilter(variables)).toEqual({
            options: {
                take: 10,
                filter: { _and: [{ name: { contains: 'a' } }] },
            },
        });
    });

    it('clears filter when OWNER_FILTER_ID was the only condition', () => {
        const variables = {
            options: {
                take: 10,
                filter: { _and: [{ [OWNER_FILTER_ID]: { in: [storeOwnerValue('2')] } }] },
            },
        };
        expect(stripOwnerFilter(variables)).toEqual({
            options: { take: 10, filter: undefined },
        });
    });

    it('returns variables without OWNER_FILTER_ID unchanged', () => {
        const variables = { options: { filter: { _and: [{ name: { contains: 'a' } }] } } };
        expect(stripOwnerFilter(variables)).toBe(variables);
    });
});
