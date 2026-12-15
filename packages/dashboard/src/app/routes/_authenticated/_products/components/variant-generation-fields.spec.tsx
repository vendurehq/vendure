import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, within } from '@testing-library/dom';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GenerateMissingVariantsDialog } from './generate-missing-variants-dialog.js';
import { GenerateVariantsPanel } from './generate-variants-panel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Base UI dispatches a pointer event when a checkbox is clicked. jsdom does not provide it.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const useScope = vi.hoisted(() => vi.fn());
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

// OSS-1963 — the table headings alone do not name the inputs when tabbing through a row.
describe('variant generation field names', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
        useScope.mockReturnValue({ market: { currencyCode: 'USD' }, isGlobal: false });
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        client.clear();
    });

    async function render(form: ReactNode) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>{form}</I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    it('keeps the simple product headings as names before and after entry', async () => {
        await render(<GenerateVariantsPanel {...product} optionGroups={[]} />);
        const price = () => screen.getByRole('textbox', { name: 'Price' });
        const stock = () => screen.getByRole('spinbutton', { name: 'Stock on Hand' });
        expect(price()).toHaveProperty('value', '0.00');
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
        useScope.mockReturnValue({ isGlobal: true });
        client.setQueryData(['variantPriceCurrencies'], {
            markets: { items: [{ id: '1', currencyCode: 'USD' }] },
        });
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
        expect(screen.getByRole('columnheader', { name: 'Select product variants' })).toBeTruthy();
        const red = expectNamedFields('Red / M');
        await act(async () => red.click());
        expect(screen.getByRole('button', { name: 'Create 0 variants' })).toHaveProperty('disabled', true);
        await act(async () => red.click());
        expect(screen.getByRole('button', { name: 'Create variant' })).toHaveProperty('disabled', false);
    });
});
