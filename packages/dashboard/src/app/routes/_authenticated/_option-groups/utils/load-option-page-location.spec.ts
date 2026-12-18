import { QueryClient } from '@tanstack/react-query';
import type { ParsedLocation } from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    loadLocalScope: vi.fn(),
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({ loadLocalScope: mocks.loadLocalScope }));

import { loadOptionPageLocation } from './load-option-page-location.js';

const STORE_REQUEST = { queryKey: ['STORE', '2'], requestHeaders: { 'vendure-store': '2' } };

function load(search: Record<string, unknown>) {
    const context = { queryClient: new QueryClient(), auth: { isAuthenticated: true } };
    return loadOptionPageLocation(context, { search } as ParsedLocation, 'option-group-detail');
}

describe('loadOptionPageLocation', () => {
    beforeEach(() => {
        mocks.query.mockReset().mockResolvedValue({ product: { id: '5', name: 'Laptop' } });
        mocks.loadLocalScope
            .mockReset()
            .mockImplementation(async (_, scope) => (scope ? STORE_REQUEST : undefined));
    });

    it("uses the Dashboard's scope without a Store in the link", async () => {
        expect(await load({})).toEqual({
            scopeRequest: undefined,
            storeSearch: undefined,
            product: undefined,
        });
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it('reads the product which links to the page in the Store of the link', async () => {
        expect(await load({ store: 2, from: 'product', productId: '5' })).toEqual({
            scopeRequest: STORE_REQUEST,
            storeSearch: { store: '2' },
            product: { name: 'Laptop', link: { path: '/products/5', search: { store: '2' } } },
        });
        expect(mocks.loadLocalScope.mock.calls[0][1]).toEqual({ kind: 'STORE', storeId: '2' });
        expect(mocks.query).toHaveBeenCalledWith(
            expect.anything(),
            { id: '5' },
            STORE_REQUEST.requestHeaders,
        );
    });

    it('has no product when the product is not found', async () => {
        mocks.query.mockResolvedValue({ product: null });
        const { product } = await load({ from: 'product', productId: '5' });
        expect(product).toBeFalsy();
        expect(mocks.query).toHaveBeenCalledOnce();
    });
});
