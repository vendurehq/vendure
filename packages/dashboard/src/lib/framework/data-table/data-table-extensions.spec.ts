import { describe, expect, it } from 'vitest';

import { addViewOptionDefaults, getViewOptionDefaults } from './data-table-extensions.js';

describe('addViewOptionDefaults', () => {
    it('stores a defaultSort for the list-table block by default', () => {
        addViewOptionDefaults('test-default-sort', undefined, {
            defaultSort: [{ id: 'createdAt', desc: true }],
        });

        expect(getViewOptionDefaults('test-default-sort')).toEqual({
            columnOrder: [],
            columnVisibility: {},
            defaultSort: [{ id: 'createdAt', desc: true }],
        });
    });

    it('lets the last registered defaultSort win', () => {
        addViewOptionDefaults('test-default-sort-last-wins', undefined, {
            defaultSort: [{ id: 'createdAt', desc: true }],
        });
        addViewOptionDefaults('test-default-sort-last-wins', undefined, {
            defaultSort: [{ id: 'name', desc: false }],
        });

        expect(getViewOptionDefaults('test-default-sort-last-wins').defaultSort).toEqual([
            { id: 'name', desc: false },
        ]);
    });

    it('keeps an existing defaultSort when a later registration omits it', () => {
        addViewOptionDefaults('test-default-sort-preserve', undefined, {
            defaultSort: [{ id: 'createdAt', desc: true }],
        });
        addViewOptionDefaults('test-default-sort-preserve', undefined, {
            columnVisibility: { name: false },
        });

        expect(getViewOptionDefaults('test-default-sort-preserve').defaultSort).toEqual([
            { id: 'createdAt', desc: true },
        ]);
    });

    it('scopes defaultSort to the given blockId', () => {
        addViewOptionDefaults('test-default-sort-block', 'other-table', {
            defaultSort: [{ id: 'createdAt', desc: true }],
        });

        expect(getViewOptionDefaults('test-default-sort-block', 'other-table').defaultSort).toEqual([
            { id: 'createdAt', desc: true },
        ]);
        expect(getViewOptionDefaults('test-default-sort-block').defaultSort).toBeUndefined();
    });

    it('lets an empty array clear a previously registered sort', () => {
        addViewOptionDefaults('test-default-sort-empty', undefined, {
            defaultSort: [{ id: 'createdAt', desc: true }],
        });
        addViewOptionDefaults('test-default-sort-empty', undefined, { defaultSort: [] });
        expect(getViewOptionDefaults('test-default-sort-empty').defaultSort).toEqual([]);
    });
});
