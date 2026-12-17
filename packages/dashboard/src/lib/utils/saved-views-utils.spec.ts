import { describe, expect, it } from 'vitest';

import { SavedView } from '../types/saved-views.js';

import { getSavedViewColumnConfig, hasSavedViewChanges } from './saved-views-utils.js';

const view: SavedView = {
    id: 'v1',
    name: 'Open orders',
    scope: 'user',
    filters: [{ id: 'state', value: { eq: 'PaymentSettled' } }],
    searchTerm: 'acme',
    columnConfig: {
        columnOrder: ['code', 'customer', 'total'],
        columnVisibility: { id: false, code: true, createdAt: false },
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('hasSavedViewChanges', () => {
    it('returns false when the state matches the view', () => {
        expect(hasSavedViewChanges(view, view.filters, 'acme', view.columnConfig)).toBe(false);
    });

    it('returns true when the filters differ', () => {
        const filters = [{ id: 'state', value: { eq: 'Shipped' } }];
        expect(hasSavedViewChanges(view, filters, 'acme', view.columnConfig)).toBe(true);
    });

    it('returns true when the search term differs', () => {
        expect(hasSavedViewChanges(view, view.filters, 'other', view.columnConfig)).toBe(true);
    });

    it('treats a missing search term on the view as empty', () => {
        const withoutSearch = { ...view, searchTerm: undefined };
        expect(hasSavedViewChanges(withoutSearch, view.filters, '', view.columnConfig)).toBe(false);
    });

    it('returns true when the column order differs', () => {
        const columnConfig = { ...view.columnConfig, columnOrder: ['customer', 'code', 'total'] };
        expect(hasSavedViewChanges(view, view.filters, 'acme', columnConfig)).toBe(true);
    });

    it('returns true when a different column is hidden', () => {
        const columnConfig = { ...view.columnConfig, columnVisibility: { id: false, code: false } };
        expect(hasSavedViewChanges(view, view.filters, 'acme', columnConfig)).toBe(true);
    });

    it('ignores key order and visible entries in the column visibility', () => {
        const columnConfig = {
            ...view.columnConfig,
            columnVisibility: { createdAt: false, total: true, id: false },
        };
        expect(hasSavedViewChanges(view, view.filters, 'acme', columnConfig)).toBe(false);
    });

    // The table adds the default visibility of columns that a view does not store,
    // for example columns added after the view was saved.
    it('ignores the visibility of columns that the view does not store', () => {
        const columnConfig = {
            ...view.columnConfig,
            columnVisibility: { id: false, code: true, createdAt: false, customerEmailAddress: false },
        };
        expect(hasSavedViewChanges(view, view.filters, 'acme', columnConfig)).toBe(false);
    });

    it('treats a stored column that is missing from the current visibility as visible', () => {
        const columnConfig = { ...view.columnConfig, columnVisibility: { id: false, createdAt: false } };
        expect(hasSavedViewChanges(view, view.filters, 'acme', columnConfig)).toBe(false);
    });

    it('ignores columns when the view has no column config', () => {
        const withoutColumns = { ...view, columnConfig: undefined as any };
        const columnConfig = { columnOrder: ['total'], columnVisibility: { code: false } };
        expect(hasSavedViewChanges(withoutColumns, view.filters, 'acme', columnConfig)).toBe(false);
    });
});

describe('getSavedViewColumnConfig', () => {
    it('uses the table settings when present', () => {
        expect(getSavedViewColumnConfig({ columnOrder: ['code'], columnVisibility: { code: true } })).toEqual(
            { columnOrder: ['code'], columnVisibility: { code: true } },
        );
    });

    it('falls back to the default visibility and an empty order', () => {
        expect(getSavedViewColumnConfig(undefined)).toEqual({
            columnOrder: [],
            columnVisibility: {
                id: false,
                createdAt: false,
                updatedAt: false,
                type: false,
                currencyCode: false,
            },
        });
    });
});
