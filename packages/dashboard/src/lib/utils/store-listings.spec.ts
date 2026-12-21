import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { describe, expect, it } from 'vitest';

import {
    filterRowsForActiveScope,
    labelMatches,
    storeSearchFilter,
    getStoreListingActions,
    getTargetStatusForAction,
} from './store-listings.js';

describe('store-listings helpers', () => {
    describe('getStoreListingActions', () => {
        it('returns list for NOT_LISTED regardless of implicit', () => {
            expect(getStoreListingActions('NOT_LISTED', false)).toEqual(['list']);
            expect(getStoreListingActions('NOT_LISTED', true)).toEqual(['list']);
        });

        it('returns pause and unlist for explicit LISTED, and pause only for implicit LISTED', () => {
            expect(getStoreListingActions('LISTED', false)).toEqual(['pause', 'unlist']);
            expect(getStoreListingActions('LISTED', true)).toEqual(['pause']);
        });

        it('returns resume and unlist for explicit PAUSED, and resume only for implicit PAUSED', () => {
            expect(getStoreListingActions('PAUSED', false)).toEqual(['resume', 'unlist']);
            expect(getStoreListingActions('PAUSED', true)).toEqual(['resume']);
        });
    });

    describe('getTargetStatusForAction', () => {
        it('maps actions to StoreListingStatus', () => {
            expect(getTargetStatusForAction('list')).toBe('LISTED');
            expect(getTargetStatusForAction('resume')).toBe('LISTED');
            expect(getTargetStatusForAction('pause')).toBe('PAUSED');
            expect(getTargetStatusForAction('unlist')).toBe('NOT_LISTED');
        });
    });

    describe('storeSearchFilter', () => {
        const label = (code: string) => (code === V3_DEFAULT_CHANNEL_CODE ? 'Default Store' : code);

        it('searches by code, and finds the default Store by its label', () => {
            expect(storeSearchFilter('', label)).toBeUndefined();
            expect(storeSearchFilter('shop', label)).toEqual({ code: { contains: 'shop' } });
            expect(storeSearchFilter(' Default ', label)).toEqual({
                _or: [{ code: { contains: 'Default' } }, { code: { eq: V3_DEFAULT_CHANNEL_CODE } }],
            });
        });

        it('matches labels ignoring case', () => {
            expect(labelMatches('Store 12', 'store 1')).toBe(true);
            expect(labelMatches('Store 12', 'seller')).toBe(false);
        });
    });

    describe('filterRowsForActiveScope', () => {
        const rows = [
            { storeId: '1', storeCode: V3_DEFAULT_CHANNEL_CODE },
            { storeId: '2', storeCode: 'e2e-second-store' },
        ];

        it('keeps all rows and server totalItems when not in a Store scope', () => {
            expect(filterRowsForActiveScope(rows, 25, undefined)).toEqual({
                items: rows,
                totalItems: 25,
            });
        });

        it('narrows to the active Store when in a Store scope', () => {
            expect(filterRowsForActiveScope(rows, 2, '2')).toEqual({
                items: [{ storeId: '2', storeCode: 'e2e-second-store' }],
                totalItems: 1,
            });
        });

        it('returns empty when active Store is not in rows', () => {
            expect(filterRowsForActiveScope(rows, 2, '99')).toEqual({
                items: [],
                totalItems: 0,
            });
        });
    });
});
