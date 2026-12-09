import { describe, expect, it, vi } from 'vitest';

import { CHANNEL_COLORS_STORE_LIMIT, loadAllStoreOptions } from './channel-colors-dialog.js';

describe('loadAllStoreOptions', () => {
    it('omits take on the first page and paginates using the server page size', async () => {
        const all = Array.from({ length: 5 }, (_, index) => ({
            id: String(index + 1),
            code: `store-${index + 1}`,
        }));
        const fetchPage = vi.fn(async (skip: number, take: number | undefined) => {
            const size = take ?? 2;
            return { items: all.slice(skip, skip + size), totalItems: all.length };
        });

        const result = await loadAllStoreOptions(fetchPage);

        expect(result).toEqual(all);
        expect(fetchPage).toHaveBeenNthCalledWith(1, 0, undefined);
        expect(fetchPage).toHaveBeenNthCalledWith(2, 2, 2);
        expect(fetchPage).toHaveBeenNthCalledWith(3, 4, 1);
    });

    it('caps loaded options at CHANNEL_COLORS_STORE_LIMIT', async () => {
        const pageSize = 400;
        const totalItems = 1500;
        const fetchPage = vi.fn(async (skip: number, take: number | undefined) => {
            const size = take ?? pageSize;
            const items = Array.from({ length: size }, (_, i) => ({
                id: String(skip + i + 1),
                code: `store-${skip + i + 1}`,
            }));
            return { items, totalItems };
        });

        const result = await loadAllStoreOptions(fetchPage);

        expect(result).toHaveLength(CHANNEL_COLORS_STORE_LIMIT);
        expect(fetchPage).toHaveBeenNthCalledWith(1, 0, undefined);
        expect(fetchPage).toHaveBeenNthCalledWith(2, 400, 400);
        expect(fetchPage).toHaveBeenNthCalledWith(3, 800, 200);
    });
});
