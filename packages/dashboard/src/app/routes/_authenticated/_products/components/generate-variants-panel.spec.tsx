import { ProductStoreListingsBlock } from '@/vdb/components/shared/store-listings-block.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/dom';
import { getOperationAST } from 'graphql';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OptionGroup } from '../../../../common/variants/variant-combinations.js';

import { GenerateVariantsPanel } from './generate-variants-panel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, createVariants } = vi.hoisted(() => ({ query: vi.fn(), createVariants: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: (document, variables, headers) => {
            if (getOperationAST(document)?.name?.value === 'VariantOwner') {
                return Promise.resolve({
                    product: { id: '42', owner: { kind: 'STORE', storeId: '1' } },
                    activeScope: { isGlobal: false, store: { id: '1' }, market: { currencyCode: 'USD' } },
                });
            }
            if (getOperationAST(document)?.name?.value === 'ScopeStoreOptions') {
                return Promise.resolve({ stores: { items: [{ id: '1', code: 'default-store' }] } });
            }
            if (getOperationAST(document)?.name?.value === 'VariantMarketCurrencies') {
                return Promise.resolve({ marketCurrencyCodes: ['USD'] });
            }
            return query(document, variables, headers);
        },
        mutate: (_document, variables) => createVariants(variables),
    },
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({ scopes: { global: ['UpdateProduct'], stores: [] } }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'STORE', storeId: '1' },
        store: { id: '1', code: 'default-store' },
        stores: { items: [] },
        market: { currencyCode: 'USD' },
        isGlobal: false,
    }),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'en' } }),
}));
vi.mock('@/vdb/hooks/use-content-languages.js', () => ({
    useContentLanguages: () => ({ contentLanguage: 'en', languages: [] }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const productId = '42';
const globalPage = ['productStoreListings', productId, 'GLOBAL:::', 1, 10, 'shop'];
const otherProduct = ['productStoreListings', '43', 'STORE:1::', 0, 10, 'default-store'];
const colors = {
    id: 'color',
    code: 'color',
    name: 'Color',
    options: [
        { id: 'blue', code: 'blue', name: 'Blue' },
        { id: 'red', code: 'red', name: 'Red' },
    ],
};

function listings(listed: number) {
    const row = {
        productId,
        storeId: '1',
        storeCode: 'default-store',
        status: 'PAUSED',
        implicit: true,
        variants: { listed, paused: 0, notListed: 0 },
        pendingSellerListings: 0,
    };
    return { productStoreListings: { items: [row], totalItems: 1 } };
}

// OSS-1961 — Stores stays mounted while the product refreshes after variant creation.
describe('GenerateVariantsPanel store counts', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;
    const onSuccess = vi.fn();

    beforeEach(() => {
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
        client.setQueryData(globalPage, { items: [], totalItems: 0 });
        client.setQueryData(otherProduct, { items: [], totalItems: 0 });
        query.mockReset().mockResolvedValue(listings(0));
        createVariants.mockReset().mockImplementation(async ({ input }) => {
            query.mockResolvedValue(listings(input.length));
            return { createProductVariants: input };
        });
        onSuccess.mockClear();
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        client.clear();
    });

    // React Query schedules observer notifications on the next tick.
    const flushQueries = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

    async function submit(optionGroups: OptionGroup[]) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <GenerateVariantsPanel
                            productId={productId}
                            productName="T-shirt"
                            optionGroups={optionGroups}
                            onSuccess={onSuccess}
                        />
                        <ProductStoreListingsBlock productId={productId} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await flushQueries();
        await flushQueries();
        expect(screen.getByText('0 listed, 0 paused, 0 not listed')).toBeTruthy();

        await act(async () => {
            screen.getAllByTestId('variant-sku-input').forEach((field, index) => {
                fireEvent.change(field, { target: { value: `SKU-${index}` } });
            });
        });
        await act(async () => screen.getByRole('button', { name: /^Create / }).click());
        await flushQueries();
        expect(createVariants).toHaveBeenCalledTimes(1);
        for (const input of createVariants.mock.calls[0][0].input) {
            expect(input.copyPricesToListedStores).toBe(false);
            expect(input).not.toHaveProperty('prices');
            expect(input).not.toHaveProperty('stockLevels');
        }
    }

    it.each([
        { name: 'one variant', count: 1, optionGroups: [] },
        { name: 'two variants', count: 2, optionGroups: [colors] },
    ])('refreshes only this product after creating $name', async ({ count, optionGroups }) => {
        await submit(optionGroups);
        expect(onSuccess).toHaveBeenCalledTimes(1);
        expect(screen.getByText(`${count} listed, 0 paused, 0 not listed`)).toBeTruthy();
        expect(screen.getByText('Paused')).toBeTruthy();
        expect(query).toHaveBeenCalledTimes(2);
        expect(client.getQueryState(globalPage)?.isInvalidated).toBe(true);
        expect(client.getQueryState(otherProduct)?.isInvalidated).toBe(false);
    });

    it('leaves store counts alone when creation fails', async () => {
        createVariants.mockRejectedValueOnce(new Error('Duplicate SKU'));
        await submit([]);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(query).toHaveBeenCalledTimes(1);
        expect(client.getQueryState(globalPage)?.isInvalidated).toBe(false);
        expect(screen.getByText('0 listed, 0 paused, 0 not listed')).toBeTruthy();
    });
});
