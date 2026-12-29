import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ storeCount: 1, sellerCount: 1, isGlobal: true }));

vi.mock('@lingui/react', () => ({
    useLingui: () => ({ _: ({ message }: { message?: string }) => message ?? '' }),
}));
vi.mock('@/vdb/components/shared/owner-label.js', () => ({ OwnerLabel: () => null }));
vi.mock('@/vdb/components/shared/store-code-label.js', () => ({ useStoreCodeLabel: () => String }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        isGlobal: true,
        coverage: { global: mocks.isGlobal, storeIds: [], sellerIds: [] },
        stores: { items: [], totalItems: mocks.storeCount, isLoading: false },
        sellers: { items: [], totalItems: mocks.sellerCount },
    }),
}));

import { useCatalogOwnerColumn } from './use-catalog-owner-column.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const variantOptions = { getOwner: () => null, dependencies: ['product'] };

async function getColumns() {
    const result = {} as Record<'products' | 'variants', ReturnType<typeof useCatalogOwnerColumn>>;
    function Lists() {
        result.products = useCatalogOwnerColumn();
        result.variants = useCatalogOwnerColumn(variantOptions);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Lists />));
    act(() => root.unmount());
    return {
        products: !result.products.customizeColumns.owner.meta?.disabled,
        variants: 'owner' in result.variants.additionalColumns,
        filters: Object.keys(result.variants.additionalColumns).filter(id => id !== 'owner'),
    };
}

describe('useCatalogOwnerColumn', () => {
    beforeEach(() => {
        Object.assign(mocks, { storeCount: 1, sellerCount: 1, isGlobal: true });
        localStorage.clear();
    });

    it('has no column in a shop with one Store and no Sellers', async () => {
        expect(await getColumns()).toEqual({ products: false, variants: false, filters: ['ownerFilter'] });
    });

    it.each([{ storeCount: 2 }, { sellerCount: 2 }, { sellerCount: 0 }, { isGlobal: false }])(
        'has a column when there are other owners, or when it cannot know: %o',
        async state => {
            Object.assign(mocks, state);
            expect(await getColumns()).toMatchObject({ products: true, variants: true });
        },
    );

    it('stays as it was on the last visit until the Sellers load', async () => {
        await getColumns();
        mocks.sellerCount = 0;
        expect(await getColumns()).toMatchObject({ products: false, variants: false });
    });
});
