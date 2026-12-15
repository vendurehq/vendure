import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, getAllByRole, getByRole } from '@testing-library/dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { EditOrderTable, type OrderTableProps } from './edit-order-table.js';

vi.mock('@/vdb/components/data-input/relation-input.js', () => ({ SingleRelationInput: () => null }));
vi.mock('@/vdb/components/shared/product-variant-selector.js', () => ({
    ProductVariantSelector: () => null,
}));
vi.mock('./shipping-method-selector.js', () => ({ ShippingMethodSelector: () => null }));

// The real catalogs, so the test reads the translations that users see
const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/{nl,ar}.po', { eager: true });

const order = {
    currencyCode: 'EUR',
    lines: [
        { id: 'laptop', quantity: 1, productVariant: { name: 'Laptop', sku: 'L-1' } },
        { id: 'mouse', quantity: 2, productVariant: { name: 'Mouse', sku: 'M-1' } },
    ],
    lineGroups: [],
} as unknown as OrderTableProps['order'];

function renderTable() {
    const i18n = setupI18n({
        locale: 'nl',
        messages: {
            nl: catalogs['/src/i18n/locales/nl.po'].messages,
            ar: catalogs['/src/i18n/locales/ar.po'].messages,
        },
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });
    const onAdjustLine = vi.fn();
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <EditOrderTable
                    order={order}
                    eligibleShippingMethods={[]}
                    displayTotals={false}
                    onAdjustLine={onAdjustLine}
                    onAdjustLineGroup={vi.fn()}
                    onRemoveLine={vi.fn()}
                    onAddItem={vi.fn()}
                    onSetShippingMethod={vi.fn()}
                    onApplyCouponCode={vi.fn()}
                    onRemoveCouponCode={vi.fn()}
                />
            </I18nProvider>,
        );
    });
    const switchTo = (locale: 'nl' | 'ar') => act(() => i18n.activate(locale));
    return { container, switchTo, onAdjustLine };
}

function headers(container: HTMLElement) {
    return getAllByRole(container, 'columnheader').map(header => header.textContent);
}

describe('EditOrderTable headers', () => {
    // OSS-1988 — a language change left Product and Quantity in the previous language until a reload
    it('translates every header when the language changes, and keeps an unsaved quantity', () => {
        const { container, switchTo, onAdjustLine } = renderTable();
        expect(headers(container)).toEqual(['', 'Product', 'SKU', 'Stukprijs', 'Aantal', 'Totaal']);

        const laptop = getByRole<HTMLInputElement>(container, 'spinbutton', { name: 'Aantal (Laptop)' });
        const mouse = getByRole<HTMLInputElement>(container, 'spinbutton', { name: 'Aantal (Mouse)' });
        act(() => {
            laptop.focus();
            fireEvent.change(laptop, { target: { value: '5' } });
        });

        switchTo('ar');
        expect(headers(container)).toEqual(['', 'المنتج', 'SKU', 'سعر الوحدة', 'الكمية', 'الإجمالي']);
        // The same input, so the row was not mounted again
        expect(getByRole(container, 'spinbutton', { name: 'الكمية (Laptop)' })).toBe(laptop);
        expect(laptop.value).toBe('5');
        expect(document.activeElement).toBe(laptop);
        expect(getByRole(container, 'spinbutton', { name: 'الكمية (Mouse)' })).toBe(mouse);
        expect(mouse.value).toBe('2');
        // The rows keep their order
        expect(getAllByRole(container, 'spinbutton')).toEqual([laptop, mouse]);

        switchTo('nl');
        expect(headers(container)).toEqual(['', 'Product', 'SKU', 'Stukprijs', 'Aantal', 'Totaal']);
        expect(getByRole(container, 'spinbutton', { name: 'Aantal (Laptop)' })).toBe(laptop);
        expect(laptop.value).toBe('5');
        expect(onAdjustLine).not.toHaveBeenCalled();
    });
});
