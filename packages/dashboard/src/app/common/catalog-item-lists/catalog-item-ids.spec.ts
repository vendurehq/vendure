import { describe, expect, it, vi } from 'vitest';

import { fetchInChunks, toCatalogItemsInput } from './catalog-item-ids.js';

describe('toCatalogItemsInput', () => {
    it('puts product ids and variant ids in their own lists', () => {
        expect(toCatalogItemsInput('product', ['1'])).toEqual({ productIds: ['1'] });
        expect(toCatalogItemsInput('variant', ['2', '3'])).toEqual({ productVariantIds: ['2', '3'] });
    });
});

describe('fetchInChunks', () => {
    it('fetches no chunk for no ids', async () => {
        const fetchChunk = vi.fn(async (chunk: string[]) => chunk);
        expect(await fetchInChunks([], 1000, fetchChunk)).toEqual([]);
        expect(fetchChunk).not.toHaveBeenCalled();
    });

    it('fetches more ids than the list limit in chunks of at most the chunk size', async () => {
        const ids = Array.from({ length: 2500 }, (_, i) => String(i + 1));
        const fetchChunk = vi.fn(async (chunk: string[]) => chunk.map(id => ({ id })));
        const result = await fetchInChunks(ids, 1000, fetchChunk);
        expect(fetchChunk.mock.calls.map(([chunk]) => chunk.length)).toEqual([1000, 1000, 500]);
        expect(result.map(item => item.id)).toEqual(ids);
    });
});
