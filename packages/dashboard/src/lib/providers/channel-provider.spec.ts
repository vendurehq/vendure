import { describe, expect, it, vi } from 'vitest';

import { CHANNEL_ADAPTER_STORE_LIMIT, loadAllStores } from './channel-provider.js';

function fakeServer(totalItems: number, listLimit: number) {
    const stores = Array.from({ length: totalItems }, (_, i) => ({ id: String(i + 1) }) as any);
    return vi.fn(async (skip: number, take: number | undefined) => {
        if (take !== undefined && take > listLimit) {
            throw new Error('Cannot take more than the list limit');
        }
        return { items: stores.slice(skip, skip + (take ?? listLimit)), totalItems };
    });
}

describe('loadAllStores()', () => {
    it('loads the next pages in the size of the first, which the server limits', async () => {
        const fetchPage = fakeServer(95, 40);
        const stores = await loadAllStores(fetchPage);
        expect(stores.map(s => s.id)).toEqual(Array.from({ length: 95 }, (_, i) => String(i + 1)));
        expect(fetchPage.mock.calls).toEqual([
            [0, undefined],
            [40, 40],
            [80, 15],
        ]);
    });

    it(`stops at ${CHANNEL_ADAPTER_STORE_LIMIT} Stores`, async () => {
        const fetchPage = fakeServer(2500, 1000);
        const stores = await loadAllStores(fetchPage);
        expect(stores.length).toBe(CHANNEL_ADAPTER_STORE_LIMIT);
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it('loads nothing more when there are no Stores', async () => {
        const fetchPage = fakeServer(0, 100);
        expect(await loadAllStores(fetchPage)).toEqual([]);
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });
});
