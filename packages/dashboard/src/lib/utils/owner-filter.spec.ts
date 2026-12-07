import { describe, expect, it } from 'vitest';

import {
    GLOBAL_OWNER_VALUE,
    OWNER_FILTER_ID,
    ownerFilterCondition,
    SELLER_OWNER_VALUE,
    storeOwnerValue,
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

    it('returns variables without the Owner filter unchanged', () => {
        const variables = { options: { filter: { _and: [{ name: { contains: 'a' } }] } } };
        expect(transformOwnerFilter(variables)).toBe(variables);
        const noFilter = { options: { take: 5 } };
        expect(transformOwnerFilter(noFilter)).toBe(noFilter);
    });
});
