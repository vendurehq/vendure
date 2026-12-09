import { describe, expect, it, vi } from 'vitest';

import { fetchAllPages } from './fetch-all-pages.js';

function list(total: number) {
    const all = Array.from({ length: total }, (_, i) => i);
    return vi.fn(async (skip: number, take: number) => ({
        items: all.slice(skip, skip + take),
        totalItems: total,
    }));
}

describe('fetchAllPages', () => {
    it('reads every page', async () => {
        const fetchPage = list(5);
        const result = await fetchAllPages(fetchPage, 2, 100);
        expect(result).toEqual({ items: [0, 1, 2, 3, 4], complete: true });
        expect(fetchPage.mock.calls).toEqual([
            [0, 2],
            [2, 2],
            [4, 2],
        ]);
    });

    it('stops at the limit and says the list is incomplete', async () => {
        const result = await fetchAllPages(list(10), 4, 6);
        expect(result).toEqual({ items: [0, 1, 2, 3, 4, 5], complete: false });
    });

    it('reads an empty list once', async () => {
        const fetchPage = list(0);
        expect(await fetchAllPages(fetchPage, 10, 100)).toEqual({ items: [], complete: true });
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it('stops when a page is empty although the total says more', async () => {
        const fetchPage = vi.fn(async () => ({ items: [], totalItems: 3 }));
        expect(await fetchAllPages(fetchPage, 10, 100)).toEqual({ items: [], complete: false });
    });
});
