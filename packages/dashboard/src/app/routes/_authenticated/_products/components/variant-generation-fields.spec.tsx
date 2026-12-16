import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, within } from '@testing-library/dom';
import { getOperationAST } from 'graphql';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddProductVariantDialog } from './add-product-variant-dialog.js';
import { GenerateMissingVariantsDialog } from './generate-missing-variants-dialog.js';
import { GenerateVariantsPanel } from './generate-variants-panel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Base UI dispatches a pointer event when a checkbox is clicked. jsdom does not provide it.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const { useScope, query, mutate } = vi.hoisted(() => ({
    useScope: vi.fn(),
    query: vi.fn(),
    mutate: vi.fn(),
}));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query,
        mutate: (document, variables, headers) => (variables ? mutate(document, variables, headers) : mutate),
    },
    WITHOUT_SCOPE_HEADERS: { global: '1' },
}));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({
        scopes: {
            global: ['ReadCatalog', 'UpdateProduct', 'CreateProduct', 'UpdateStockLocation'],
            stores: [],
        },
    }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'en' } }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const product = { productId: '1', productName: 'T-shirt' };
const optionGroups = [
    {
        id: '1',
        code: 'color',
        name: 'Color',
        options: [
            { id: '10', code: 'blue', name: 'Blue' },
            { id: '11', code: 'red', name: 'Red' },
        ],
    },
    { id: '2', code: 'size', name: 'Size', options: [{ id: '20', code: 'm', name: 'M' }] },
];

// Table headings do not name the inputs when a user tabs through a row.
describe('variant generation field names', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
        useScope.mockReturnValue({
            scope: { kind: 'GLOBAL' },
            isGlobal: true,
            store: { id: '1' },
            market: { currencyCode: 'USD' },
        });
        mutate.mockReset().mockResolvedValue({ createProductVariants: [] });
        query.mockReset().mockImplementation(async document => {
            switch (getOperationAST(document)?.name?.value) {
                case 'VariantOwner':
                    return { product: { id: '1', owner: { kind: 'GLOBAL' } }, activeScope: useScope() };
                case 'VariantPriceCurrencies':
                    return {
                        priceLists: {
                            totalItems: 1,
                            items: [{ id: '1', owner: { kind: 'STORE', storeId: '1' }, currencyCode: 'USD' }],
                        },
                    };
                case 'VariantStockLocations':
                    return { stockLocations: { totalItems: 1, items: [{ id: '7', name: 'Depot' }] } };
                case 'GetProductOptionGroups':
                    return { product: { id: '1', name: 'T-shirt', optionGroups: [], variants: [] } };
                default:
                    throw new Error('Unexpected request');
            }
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        client.clear();
    });

    async function flush() {
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));
    }

    async function render(form: ReactNode) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <PageContext.Provider value={{ pageId: 'product-detail' }}>
                            {form}
                        </PageContext.Provider>
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await flush();
    }

    it('keeps the simple product headings as names before and after entry', async () => {
        await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        const price = () => screen.getByRole('textbox', { name: 'Price' });
        const stock = () => screen.getByRole('spinbutton', { name: 'Stock on Hand' });
        expect(price()).toHaveProperty('value', '');
        expect(stock()).toHaveProperty('value', '');
        expect(screen.getByRole('textbox', { name: 'SKU' })).toBeTruthy();

        await act(async () => {
            fireEvent.change(screen.getByRole('textbox', { name: 'SKU' }), { target: { value: 'TEE' } });
            fireEvent.change(price(), { target: { value: '12.50' } });
            fireEvent.change(stock(), { target: { value: '4' } });
        });
        expect(screen.getByRole('textbox', { name: 'SKU' })).toHaveProperty('value', 'TEE');
        expect(price()).toHaveProperty('value', '12.50');
        expect(stock()).toHaveProperty('value', '4');
    });

    it('names the disabled stock input when there is no default stock location', async () => {
        useScope.mockReturnValue({ scope: { kind: 'GLOBAL' }, isGlobal: true });
        await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        expect(screen.getByRole('spinbutton', { name: 'Stock on Hand' })).toHaveProperty('disabled', true);
    });

    function expectNamedFields(variant: string) {
        const row = within(screen.getByText(variant).closest('tr')!);
        expect(row.getByRole('textbox', { name: `SKU (${variant})` })).toBeTruthy();
        expect(row.getByRole('textbox', { name: `Price (${variant})` })).toBeTruthy();
        expect(row.getByRole('spinbutton', { name: `Stock on Hand (${variant})` })).toBeTruthy();
        return row.getByRole('checkbox', { name: variant });
    }

    it('distinguishes generated rows by their visible options before any SKU is entered', async () => {
        await render(<GenerateVariantsPanel {...product} optionGroups={optionGroups} />);
        const blue = expectNamedFields('Blue / M');
        const red = expectNamedFields('Red / M');
        await act(async () => blue.click());
        expect(blue.getAttribute('aria-checked')).toBe('false');
        expect(red.getAttribute('aria-checked')).toBe('true');
        expect(screen.getByRole('button', { name: 'Create variant' })).toBeTruthy();
    });

    it('names the editable row in the missing variants dialog', async () => {
        await render(
            <GenerateMissingVariantsDialog
                {...product}
                optionGroups={optionGroups}
                existingVariants={[{ optionIds: ['10', '20'] }]}
            />,
        );
        await act(async () => screen.getByRole('button', { name: 'Generate variants' }).click());
        await flush();
        expect(screen.getByRole('columnheader', { name: 'Select product variants' })).toBeTruthy();
        const red = expectNamedFields('Red / M');
        await act(async () => red.click());
        expect(screen.getByRole('button', { name: 'Create 0 variants' })).toHaveProperty('disabled', true);
        await act(async () => red.click());
        expect(screen.getByRole('button', { name: 'Create variant' })).toHaveProperty('disabled', false);
    });

    // OSS-1996 — each form must submit the price in the displayed currency, once.
    it.each(['simple', 'generated', 'missing', 'add'])(
        'submits explicit prices and location from the %s form',
        async route => {
            if (route === 'missing') {
                await render(
                    <GenerateMissingVariantsDialog
                        {...product}
                        optionGroups={optionGroups}
                        existingVariants={[{ optionIds: ['10', '20'] }]}
                    />,
                );
                await act(async () => screen.getByRole('button', { name: 'Generate variants' }).click());
            } else if (route === 'add') {
                await render(<AddProductVariantDialog productId={product.productId} />);
                await act(async () => screen.getByRole('button', { name: 'Add variant' }).click());
            } else {
                await render(
                    <GenerateVariantsPanel
                        {...product}
                        optionGroups={route === 'simple' ? [] : optionGroups}
                    />,
                );
            }
            await flush();
            await act(async () => {
                if (route === 'add')
                    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
                        target: { value: 'T-shirt' },
                    });
                screen
                    .getAllByRole('textbox', { name: /^SKU/ })
                    .forEach((input, i) => fireEvent.change(input, { target: { value: 'TEE-' + i } }));
                screen
                    .getAllByRole('textbox', { name: /^Price/ })
                    .forEach(input => fireEvent.change(input, { target: { value: '12.50' } }));
                screen
                    .getAllByRole('spinbutton', { name: /^Stock/ })
                    .forEach(input => fireEvent.change(input, { target: { value: '4' } }));
            });
            await act(async () => screen.getByRole('button', { name: /^Create / }).click());
            await flush();
            expect(mutate).toHaveBeenCalledTimes(1);
            const [, { input }, headers] = mutate.mock.calls[0];
            expect(headers).toEqual({ global: '1' });
            expect(input).toHaveLength(route === 'generated' ? 2 : 1);
            for (const variant of input) {
                expect(variant.prices).toEqual([{ currencyCode: 'USD', price: 1250 }]);
                expect(variant.stockLevels).toEqual([{ stockLocationId: '7', stockOnHand: 4 }]);
            }
        },
    );

    it('retains the SKU and amount during a retry and omits the cleared amount on submit', async () => {
        query.mockRejectedValueOnce(new Error('Internal error: storeId'));
        await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        expect(screen.queryByText(/storeId/)).toBeNull();
        const price = screen.getByRole('textbox', { name: 'Price' });
        const sku = screen.getByRole('textbox', { name: 'SKU' });
        await act(async () => {
            fireEvent.change(sku, { target: { value: 'SHIRT' } });
            fireEvent.change(price, { target: { value: '35.90' } });
        });
        expect(screen.getByRole('button', { name: 'Create variant' })).toHaveProperty('disabled', true);
        await act(async () => screen.getByRole('button', { name: 'Retry' }).click());
        await flush();
        expect(sku).toHaveProperty('value', 'SHIRT');
        expect(price).toHaveProperty('value', '35.90');
        await act(async () => {
            fireEvent.change(price, { target: { value: '' } });
            fireEvent.focusOut(price);
        });
        await act(async () => screen.getByRole('button', { name: 'Create variant' }).click());
        await flush();
        expect(mutate.mock.calls[0][1].input[0]).not.toHaveProperty('prices');
    });
});
