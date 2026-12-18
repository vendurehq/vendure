import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { type ServerConfig, ServerConfigContext } from '@/vdb/providers/server-config.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, within } from '@testing-library/dom';
import { GraphQLRequestError } from 'awesome-graphql-client';
import { getOperationAST } from 'graphql';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FormProvider, useForm } from 'react-hook-form';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddProductVariantDialog } from './add-product-variant-dialog.js';
import { GenerateMissingVariantsDialog } from './generate-missing-variants-dialog.js';
import { GenerateVariantsPanel } from './generate-variants-panel.js';
import { useVariantPricing } from './use-variant-pricing.js';
import { VariantDraftReset, VariantPriceCurrencyPicker } from './variant-generation-fields.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Base UI dispatches a pointer event when a checkbox is clicked. jsdom does not provide it.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const { useScope, query, mutate, toast } = vi.hoisted(() => ({
    useScope: vi.fn(),
    query: vi.fn(),
    mutate: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('sonner', async importOriginal => ({ ...(await importOriginal<object>()), toast }));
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
vi.mock('@/vdb/hooks/use-content-languages.js', () => ({
    useContentLanguages: () => ({ contentLanguage: 'en', languages: [] }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

/** The error the GraphQL client throws, which prefixes the server's message with its own text. */
function apiError(message: string, code: string) {
    const extensions = { code };
    return new GraphQLRequestError({
        query: 'mutation CreateProductVariants { createProductVariants(input: []) { id } }',
        response: new Response(),
        message,
        extensions,
        fieldErrors: [{ message, locations: [], extensions }],
    });
}
const product = { productId: '1', productName: 'T-shirt' };
const stores = { items: [] };
const allStores = { scope: { kind: 'GLOBAL' }, isGlobal: true, stores };
const vienna = {
    scope: { kind: 'STORE', storeId: '2' },
    isGlobal: false,
    store: { id: '2', code: 'vienna' },
    stores,
};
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
    let serverConfig: ServerConfig | null;

    beforeEach(() => {
        serverConfig = null;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
        useScope.mockReturnValue({
            scope: { kind: 'GLOBAL' },
            isGlobal: true,
            store: { id: '1', code: 'default-store' },
            stores,
            market: { currencyCode: 'USD' },
        });
        mutate.mockReset().mockResolvedValue({ createProductVariants: [] });
        Object.values(toast).forEach(spy => spy.mockReset());
        query.mockReset().mockImplementation(async (document, _variables, headers) => {
            const inVienna = headers?.[uiConfig.api.storeHeaderKey] === '2';
            switch (getOperationAST(document)?.name?.value) {
                case 'VariantOwner':
                    return { product: { id: '1', owner: { kind: 'GLOBAL' } }, activeScope: useScope() };
                case 'VariantMarketCurrencies':
                    return { marketCurrencyCodes: [inVienna ? 'EUR' : 'USD'] };
                case 'ScopeStoreOptions':
                    return { stores: { items: [{ id: '2', code: 'vienna' }] } };
                case 'VariantStockLocations': {
                    const location = inVienna
                        ? { id: '8', name: 'Vienna depot' }
                        : { id: '7', name: 'Depot' };
                    return { stockLocations: { totalItems: 1, items: [location] } };
                }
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
                        <ServerConfigContext.Provider value={serverConfig}>
                            <PageContext.Provider value={{ pageId: 'product-detail' }}>
                                {form}
                            </PageContext.Provider>
                        </ServerConfigContext.Provider>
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

    it('does not relabel an entered shared amount when a Store has a different currency', async () => {
        useScope.mockReturnValue(allStores);
        let pricing!: ReturnType<typeof useVariantPricing>;
        const defaults = { price: '', stockOnHand: '' };
        let form!: ReturnType<typeof useForm<typeof defaults>>;
        function Picker() {
            form = useForm({ defaultValues: defaults });
            form.register('price');
            pricing = useVariantPricing(product.productId);
            return (
                <FormProvider {...form}>
                    <VariantPriceCurrencyPicker pricing={pricing} />
                    <VariantDraftReset pricing={pricing} />
                </FormProvider>
            );
        }
        await render(<Picker />);
        expect(pricing.currencyCode).toBe('USD');
        act(() => form.setValue('price', '3995'));
        act(() => pricing.setStore());
        expect(pricing.canCreate).toBe(false);
        expect(form.getValues('price')).toBe('3995');
        act(() => pricing.setStore('2'));
        await flush();
        expect(pricing).toMatchObject({ currencyCode: 'EUR', picksTarget: true });
        expect(form.getValues('price')).toBe('');
    });

    it('clears prices and quantities when the destination changes currency and warehouse', async () => {
        await render(<GenerateVariantsPanel {...product} optionGroups={optionGroups} />);
        expect(screen.getByText('Stock at Depot')).toBeTruthy();
        await act(async () => {
            screen
                .getAllByRole('textbox', { name: /^SKU/ })
                .forEach((input, i) => fireEvent.change(input, { target: { value: 'SHIRT-' + i } }));
            screen
                .getAllByRole('textbox', { name: /^Price/ })
                .forEach((input, i) => fireEvent.change(input, { target: { value: i ? '0' : '35.90' } }));
            screen
                .getAllByRole('spinbutton')
                .forEach(input => fireEvent.change(input, { target: { value: '4' } }));
        });
        useScope.mockReturnValue(vienna);
        await render(<GenerateVariantsPanel {...product} optionGroups={optionGroups} />);
        expect(screen.getByText('Stock at Vienna depot')).toBeTruthy();
        expect(screen.getAllByText('€')).toHaveLength(2);
        expect(toast.info).toHaveBeenCalledWith(
            'Prices cleared because the currency changed from USD to EUR.',
        );
        expect(toast.info).toHaveBeenCalledWith('Stock cleared because the stock location changed.');
        for (const price of screen.getAllByRole('textbox', { name: /^Price/ })) {
            expect(price).toHaveProperty('value', '');
        }
        for (const stock of screen.getAllByRole('spinbutton')) {
            expect(stock).toHaveProperty('value', '');
        }
        await act(async () => screen.getByRole('button', { name: 'Create 2 variants' }).click());
        await flush();
        const [, { input }, headers] = mutate.mock.calls[0];
        expect(headers).toEqual({ [uiConfig.api.storeHeaderKey]: '2' });
        expect(input).toMatchObject([{ sku: 'SHIRT-0' }, { sku: 'SHIRT-1' }]);
        for (const variant of input) {
            expect(variant).not.toHaveProperty('prices');
            expect(variant).not.toHaveProperty('stockLevels');
        }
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

    type Route = 'simple' | 'generated' | 'missing' | 'add';
    const routes: Route[] = ['simple', 'generated', 'missing', 'add'];

    async function openRoute(route: Route) {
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
                <GenerateVariantsPanel {...product} optionGroups={route === 'simple' ? [] : optionGroups} />,
            );
        }
        await flush();
    }

    async function fillAndCreate(route: Route) {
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
                .queryAllByRole('spinbutton', { name: /^Stock/ })
                .forEach(input => fireEvent.change(input, { target: { value: '4' } }));
        });
        await act(async () => screen.getByRole('button', { name: /^Create / }).click());
        await flush();
        expect(mutate).toHaveBeenCalledTimes(1);
        const [, { input }, headers] = mutate.mock.calls[0];
        expect(input).toHaveLength(route === 'generated' ? 2 : 1);
        return { input, headers };
    }

    // Each form must submit the price in the displayed currency, once.
    describe.each(routes)('%s form', route => {
        it.each(['shared', 'store'])(
            'writes the %s price without copying it to listed Stores',
            async target => {
                const shared = target === 'shared';
                useScope.mockReturnValue(shared ? allStores : vienna);
                await openRoute(route);
                if (shared) {
                    expect(screen.queryByRole('spinbutton')).toBeNull();
                    expect(screen.queryByRole('columnheader', { name: 'Stock on Hand' })).toBeNull();
                    if (route === 'missing') {
                        expect(screen.getByRole('columnheader', { name: 'Price' })).toHaveProperty(
                            'colSpan',
                            2,
                        );
                        expect(screen.getByTestId('variant-exists-label').closest('td')).toHaveProperty(
                            'colSpan',
                            3,
                        );
                    }
                } else {
                    expect(screen.getByText('Stock at Vienna depot')).toBeTruthy();
                }
                const { input, headers } = await fillAndCreate(route);
                expect(headers).toEqual(shared ? { global: '1' } : { [uiConfig.api.storeHeaderKey]: '2' });
                for (const variant of input) {
                    expect(variant.copyPricesToListedStores).toBe(false);
                    expect(variant.prices).toEqual([{ currencyCode: shared ? 'USD' : 'EUR', price: 1250 }]);
                    if (shared) {
                        expect(variant).not.toHaveProperty('stockLevels');
                    } else {
                        expect(variant.stockLevels).toEqual([{ stockLocationId: '8', stockOnHand: 4 }]);
                    }
                }
            },
        );
    });

    // The server records plain stock in the default location of the Store.
    it.each(routes)('sends stock for a Store with several locations in the %s form', async route => {
        const answer = query.getMockImplementation()!;
        query.mockImplementation((document, variables, headers) =>
            getOperationAST(document)?.name?.value === 'VariantStockLocations'
                ? Promise.resolve({
                      stockLocations: { totalItems: 2, items: [{ id: '8', name: 'Vienna depot' }] },
                  })
                : answer(document, variables, headers),
        );
        useScope.mockReturnValue(vienna);
        await openRoute(route);
        expect(screen.queryByText(/^Stock at/)).toBeNull();
        expect(screen.getAllByRole('spinbutton', { name: /^Stock/ })).toHaveLength(
            route === 'generated' ? 2 : 1,
        );
        const { input } = await fillAndCreate(route);
        for (const variant of input) {
            expect(variant).toMatchObject({ stockOnHand: 4, prices: [{ currencyCode: 'EUR', price: 1250 }] });
            expect(variant).not.toHaveProperty('stockLevels');
        }
    });

    it('retains the SKU and amount during a retry and omits the cleared amount on submit', async () => {
        await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        const price = () => screen.getByRole('textbox', { name: 'Price' });
        const sku = screen.getByRole('textbox', { name: 'SKU' });
        await act(async () => {
            fireEvent.change(sku, { target: { value: 'SHIRT' } });
            fireEvent.change(price(), { target: { value: '35.90' } });
            fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
        });
        query.mockRejectedValueOnce(new Error('Internal error: storeId'));
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['variantPriceCurrencies'] });
        });
        await flush();
        expect(screen.queryByText(/storeId/)).toBeNull();
        expect(price()).toHaveProperty('disabled', true);
        expect(screen.getByRole('button', { name: 'Create variant' })).toHaveProperty('disabled', true);
        await act(async () => screen.getByRole('button', { name: 'Retry' }).click());
        await flush();
        expect(sku).toHaveProperty('value', 'SHIRT');
        expect(price()).toHaveProperty('value', '35.90');
        expect(screen.getByRole('spinbutton')).toHaveProperty('value', '3');
        await act(async () => {
            fireEvent.change(price(), { target: { value: '' } });
            fireEvent.focusOut(price());
        });
        await act(async () => screen.getByRole('button', { name: 'Create variant' }).click());
        await flush();
        expect(mutate.mock.calls[0][1].input[0]).not.toHaveProperty('prices');
    });

    async function openForm(route: 'add' | 'generated') {
        if (route === 'add') {
            await render(<AddProductVariantDialog productId={product.productId} />);
            await act(async () => screen.getByRole('button', { name: 'Add variant' }).click());
        } else {
            await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        }
        await flush();
        await act(async () => {
            if (route === 'add') {
                fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
                    target: { value: 'T-shirt' },
                });
            }
            fireEvent.change(screen.getByRole('textbox', { name: 'SKU' }), { target: { value: 'TEE' } });
        });
    }

    const submit = async () => {
        await act(async () => screen.getByRole('button', { name: /^Create / }).click());
        await flush();
    };

    it.each(['add', 'generated'] as const)(
        'shows the API message in the %s form only for errors the user can act on',
        async route => {
            const title = route === 'add' ? 'Failed to create product variant' : 'Failed to create variants';
            const hint =
                route === 'add'
                    ? 'Check the SKU, price and stock, then try again.'
                    : 'Check the SKUs, prices and stock, then try again.';
            await openForm(route);
            mutate.mockRejectedValueOnce(apiError('The SKU "TEE" is already in use', 'USER_INPUT_ERROR'));
            await submit();
            expect(toast.error).toHaveBeenLastCalledWith(title, {
                description: 'The SKU "TEE" is already in use',
            });
            mutate.mockRejectedValueOnce(apiError('Internal error: storeId', 'INTERNAL_SERVER_ERROR'));
            await submit();
            expect(toast.error).toHaveBeenLastCalledWith(title, { description: hint });
        },
    );

    it.each(routes)(
        'saves the variants of the %s form in the first available language in All Stores',
        async route => {
            useScope.mockReturnValue(allStores);
            // The page's content language is English
            serverConfig = { availableLanguages: ['de', 'en'], moneyStrategyPrecision: 2 } as ServerConfig;
            await openRoute(route);
            const { input } = await fillAndCreate(route);
            for (const variant of input) {
                expect(variant.translations).toMatchObject([{ languageCode: 'de' }]);
            }
        },
    );

    it('rejects stock that is negative or not a whole number in the add dialog', async () => {
        useScope.mockReturnValue(vienna);
        await openForm('add');
        const stock = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Stock level' });
        for (const value of ['-3', '1.5']) {
            await act(async () => fireEvent.change(stock, { target: { value } }));
            // The input's min and step stop the Create button. Submitting the form reaches the schema.
            expect(stock.validity.valid).toBe(false);
            await submit();
            await act(async () => fireEvent.submit(stock.form!));
            await flush();
            expect(mutate).not.toHaveBeenCalled();
            expect(screen.getByText('Stock must be a non-negative integer')).toBeTruthy();
        }
        await act(async () => fireEvent.change(stock, { target: { value: '4' } }));
        await submit();
        expect(mutate.mock.calls[0][1].input[0].stockLevels).toEqual([
            { stockLocationId: '8', stockOnHand: 4 },
        ]);
    });
});
