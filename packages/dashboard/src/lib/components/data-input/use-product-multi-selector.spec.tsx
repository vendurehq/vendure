import type { DashboardScope } from '@/vdb/utils/scope.js';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useScopeMock = vi.hoisted(() => vi.fn());
const apiQueryMock = vi.hoisted(() => vi.fn());
const localScopeMock = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: apiQueryMock }, WITHOUT_SCOPE_HEADERS: {} }));
// The page's LocalScopeProvider, whose request headers `useScopedApi()` sends
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: localScopeMock }));

import { searchProductsDocument } from './product-multi-selector.graphql.js';
import { useProductMultiSelector } from './use-product-multi-selector.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSearchItem(
    overrides: Partial<{
        productId: string;
        productName: string;
        productVariantId: string;
        productVariantName: string;
        storeIds: string[];
    }> = {},
) {
    return {
        enabled: true,
        productId: overrides.productId ?? 'p1',
        productName: overrides.productName ?? 'Laptop',
        slug: 'laptop',
        storeIds: overrides.storeIds ?? ['1'],
        productAsset: null,
        productVariantId: overrides.productVariantId ?? 'v1',
        productVariantName: overrides.productVariantName ?? 'Laptop 13"',
        productVariantAsset: null,
        sku: 'LP-13',
    };
}

const EMPTY_IDS: string[] = [];

function Harness({
    mode,
    open,
    initialSelectionIds,
    onResult,
}: Readonly<{
    mode: 'product' | 'variant';
    open: boolean;
    initialSelectionIds: string[];
    onResult: (value: ReturnType<typeof useProductMultiSelector>) => void;
}>) {
    onResult(
        useProductMultiSelector({
            mode,
            initialSelectionIds,
            onSelectionChange: () => undefined,
            open,
            onOpenChange: () => undefined,
        }),
    );
    return null;
}

describe('useProductMultiSelector()', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: ReturnType<typeof useProductMultiSelector> | undefined;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        queryClient = new QueryClient({
            defaultOptions: {
                queries: {
                    retry: false,
                    // Match AppProviders global default to verify cross-scope opt-out
                    placeholderData: keepPreviousData,
                },
            },
        });
        apiQueryMock.mockReset();
        useScopeMock.mockReset();
        localScopeMock.mockReset();
        result = undefined;
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function renderHook(
        scope: DashboardScope,
        options: {
            mode?: 'product' | 'variant';
            open?: boolean;
            initialSelectionIds?: string[];
        } = {},
    ) {
        useScopeMock.mockReturnValue({ scope });
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Harness
                        mode={options.mode ?? 'product'}
                        open={options.open ?? true}
                        initialSelectionIds={options.initialSelectionIds ?? EMPTY_IDS}
                        onResult={value => {
                            result = value;
                        }}
                    />
                </QueryClientProvider>,
            );
        });
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
        });
    }

    it('searches products in Global, Store, and Seller scopes and reads storeIds', async () => {
        const globalItem = makeSearchItem({
            productId: 'p-global',
            productName: 'Global Laptop',
            storeIds: ['1', '2'],
        });
        const storeItem = makeSearchItem({
            productId: 'p-store',
            productName: 'Store Laptop',
            storeIds: ['2'],
        });
        const sellerItem = makeSearchItem({
            productId: 'p-seller',
            productName: 'Seller Jacket',
            storeIds: [],
        });

        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [globalItem] } });
        await renderHook({ kind: 'GLOBAL' });
        await vi.waitFor(() => {
            expect(result?.items).toEqual([globalItem]);
        });
        expect(result?.items[0].storeIds).toEqual(['1', '2']);

        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [storeItem] } });
        await renderHook({ kind: 'STORE', storeId: '2' });
        await vi.waitFor(() => {
            expect(result?.items).toEqual([storeItem]);
        });

        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [sellerItem] } });
        await renderHook({ kind: 'SELLER', sellerId: '7' });
        await vi.waitFor(() => {
            expect(result?.items).toEqual([sellerItem]);
        });
        expect(result?.items[0].storeIds).toEqual([]);
        expect(apiQueryMock).toHaveBeenCalledTimes(3);
    });

    it("searches in the page's Store inside a LocalScopeProvider", async () => {
        const storeItem = makeSearchItem({ productId: 'p-store', storeIds: ['2'] });
        const requestHeaders = { 'vendure-store': '2' };
        localScopeMock.mockReturnValue({ requestHeaders });
        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [storeItem] } });
        await renderHook({ kind: 'STORE', storeId: '2' });
        await vi.waitFor(() => {
            expect(result?.items).toEqual([storeItem]);
        });
        expect(apiQueryMock).toHaveBeenCalledWith(
            searchProductsDocument,
            { input: { term: '', groupByProduct: true, take: 50, skip: 0 } },
            requestHeaders,
        );
    });

    it('does not flash previous scope results while switching to Seller scope', async () => {
        const globalItem = makeSearchItem({ productId: 'p-global', productName: 'Global Laptop' });
        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [globalItem] } });
        await renderHook({ kind: 'GLOBAL' });
        await vi.waitFor(() => {
            expect(result?.items).toHaveLength(1);
        });

        // Pending Seller search must NOT show Global items as placeholderData
        let resolveSeller!: (value: unknown) => void;
        apiQueryMock.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    resolveSeller = resolve;
                }),
        );
        await renderHook({ kind: 'SELLER', sellerId: '9' });
        expect(result?.items).toEqual([]);
        expect(result?.isLoading).toBe(true);

        const sellerItem = makeSearchItem({ productId: 'p-seller', productName: 'Seller Only' });
        await act(async () => {
            resolveSeller({ search: { totalItems: 1, items: [sellerItem] } });
        });
        await vi.waitFor(() => {
            expect(result?.items).toEqual([sellerItem]);
        });
    });

    it('supports variant mode (groupByProduct: false) and exposes variant identity', async () => {
        const variantItem = makeSearchItem({
            productId: 'p1',
            productVariantId: 'v-99',
            productVariantName: 'Seller Tee XL',
            storeIds: [],
        });
        apiQueryMock.mockResolvedValueOnce({ search: { totalItems: 1, items: [variantItem] } });
        await renderHook({ kind: 'SELLER', sellerId: '7' }, { mode: 'variant' });

        await vi.waitFor(() => {
            expect(apiQueryMock).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    input: expect.objectContaining({ groupByProduct: false }),
                }),
            );
        });
        expect(result?.getItemId(variantItem)).toBe('v-99');
        expect(result?.getItemName(variantItem)).toBe('Seller Tee XL');
    });

    it('surfaces search errors via isError instead of silently showing empty results', async () => {
        apiQueryMock.mockRejectedValueOnce(new Error('error.no-search-plugin-configured'));
        await renderHook({ kind: 'GLOBAL' });
        await vi.waitFor(() => {
            expect(result?.isError).toBe(true);
        });
        expect(result?.items).toEqual([]);
    });
});
