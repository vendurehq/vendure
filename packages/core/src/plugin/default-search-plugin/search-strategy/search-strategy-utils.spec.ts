import { SearchResultSortParameter, SortOrder } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';

import { hasSortParameter, toSearchPurchasableStatus } from './search-strategy-utils';

describe('hasSortParameter()', () => {
    it('returns false when no sort parameter was given', () => {
        expect(hasSortParameter(undefined)).toBe(false);
        expect(hasSortParameter(null)).toBe(false);
    });

    it('returns false for an empty sort object', () => {
        expect(hasSortParameter({})).toBe(false);
    });

    it('returns false when all sort fields are null or undefined', () => {
        // GraphQL can deliver an explicit null at runtime, which the generated input type does not model
        expect(
            hasSortParameter({ name: null, price: undefined } as unknown as SearchResultSortParameter),
        ).toBe(false);
    });

    it('returns true when at least one sort field is set', () => {
        expect(hasSortParameter({ name: SortOrder.ASC })).toBe(true);
        expect(hasSortParameter({ price: SortOrder.DESC })).toBe(true);
        // GraphQL can deliver an explicit null at runtime, which the generated input type does not model
        expect(
            hasSortParameter({ name: null, price: SortOrder.ASC } as unknown as SearchResultSortParameter),
        ).toBe(true);
    });
});

describe('toSearchPurchasableStatus()', () => {
    const admin = { apiType: 'admin' } as RequestContext;
    const shop = { apiType: 'shop' } as RequestContext;

    it('can be bought when one of the variants can', () => {
        expect(toSearchPurchasableStatus(admin, ['NOT_LISTED', null])).toEqual({
            isPurchasable: true,
            reason: null,
        });
    });

    it('gives the reason closest to being purchasable', () => {
        expect(toSearchPurchasableStatus(admin, ['NOT_LISTED', 'PRICE_MISSING'])).toEqual({
            isPurchasable: false,
            reason: 'PRICE_MISSING',
        });
    });

    it('is not listed without any variant', () => {
        expect(toSearchPurchasableStatus(admin, [])).toEqual({ isPurchasable: false, reason: 'NOT_LISTED' });
    });

    it('does not tell the Shop API why a variant is unavailable', () => {
        expect(toSearchPurchasableStatus(shop, ['PRICE_MISSING']).reason).toBe('UNAVAILABLE');
        expect(toSearchPurchasableStatus(shop, ['NOT_LISTED']).reason).toBe('UNAVAILABLE');
        expect(toSearchPurchasableStatus(shop, ['OUT_OF_STOCK']).reason).toBe('OUT_OF_STOCK');
    });

    it('is not listed for a cause which an index does not record', () => {
        expect(toSearchPurchasableStatus(admin, ['NOT_IN_SALES_CHANNEL']).reason).toBe('NOT_LISTED');
    });
});
