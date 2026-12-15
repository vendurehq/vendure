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
vi.mock('./order-line-custom-fields-form.js', () => ({ OrderLineCustomFieldsForm: () => null }));
vi.mock('./shipping-method-selector.js', () => ({ ShippingMethodSelector: () => null }));

const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/{en,ja}.po', { eager: true });

const order = {
    currencyCode: 'USD',
    lines: [
        {
            id: 'shoe',
            quantity: 1,
            productVariant: { name: 'Running shoe size 44', sku: 'RS0044' },
            customFields: { giftMessage: 'Happy birthday' },
        },
        {
            id: 'battery',
            quantity: 24,
            productVariant: { name: 'Battery', sku: 'BAT' },
            group: { id: 'kit' },
            groupQuantity: 2,
        },
    ],
    lineGroups: [{ id: 'kit', name: 'Camera kit', sku: 'KIT', quantity: 12, productVariant: { id: '3' } }],
} as unknown as OrderTableProps['order'];

function renderTable(locale: 'en' | 'ja' = 'en') {
    const { messages } = catalogs[`/src/i18n/locales/${locale}.po`];
    const i18n = setupI18n({ locale, messages: { [locale]: messages } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });
    const onAdjustLine = vi.fn();
    const onAdjustLineGroup = vi.fn();
    const onRemoveLine = vi.fn();
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <EditOrderTable
                    order={order}
                    eligibleShippingMethods={[]}
                    displayTotals={false}
                    onAdjustLine={onAdjustLine}
                    onAdjustLineGroup={onAdjustLineGroup}
                    onRemoveLine={onRemoveLine}
                    onAddItem={vi.fn()}
                    onSetShippingMethod={vi.fn()}
                    onApplyCouponCode={vi.fn()}
                    onRemoveCouponCode={vi.fn()}
                />
            </I18nProvider>,
        );
    });
    const inputs = getAllByRole<HTMLInputElement>(container, 'spinbutton');
    return { container, inputs, onAdjustLine, onAdjustLineGroup, onRemoveLine };
}

function changeQuantity(input: HTMLInputElement, value: string) {
    act(() => {
        input.focus();
        fireEvent.change(input, { target: { value } });
    });
}

function pressEnter(input: HTMLInputElement) {
    act(() => {
        fireEvent.keyDown(input, { key: 'Enter' });
    });
}

describe('EditOrderTable quantities', () => {
    it('applies min-w-20 to both editable quantity inputs', () => {
        const { inputs } = renderTable();
        expect(inputs.map(input => input.value)).toEqual(['1', '12']);
        for (const input of inputs) {
            expect(input.classList).toContain('min-w-20');
        }
    });

    it('names the product and kit quantities and leaves the kit component read-only', () => {
        const { container, inputs } = renderTable();
        expect(inputs).toHaveLength(2);
        expect(getByRole(container, 'spinbutton', { name: 'Quantity (Running shoe size 44)' })).toBe(
            inputs[0],
        );
        expect(getByRole(container, 'spinbutton', { name: 'Quantity (Camera kit)' })).toBe(inputs[1]);
    });

    it('puts the product and kit names first in Japanese quantity labels', () => {
        const { container, inputs } = renderTable('ja');
        expect(getByRole(container, 'spinbutton', { name: 'Running shoe size 44の数量' })).toBe(inputs[0]);
        expect(getByRole(container, 'spinbutton', { name: 'Camera kitの数量' })).toBe(inputs[1]);
    });

    it('commits a multi-digit line quantity with its custom fields on Enter', () => {
        const { inputs, onAdjustLine } = renderTable();
        changeQuantity(inputs[0], '23');
        expect(onAdjustLine).not.toHaveBeenCalled();
        pressEnter(inputs[0]);
        expect(onAdjustLine).toHaveBeenCalledExactlyOnceWith({
            lineId: 'shoe',
            quantity: 23,
            customFields: { giftMessage: 'Happy birthday' },
        });
    });

    it('commits the kit quantity on blur without editing its component', () => {
        const { inputs, onAdjustLine, onAdjustLineGroup } = renderTable();
        changeQuantity(inputs[1], '3');
        expect(onAdjustLineGroup).not.toHaveBeenCalled();
        act(() => inputs[1].blur());
        expect(onAdjustLineGroup).toHaveBeenCalledExactlyOnceWith({ groupId: 'kit', quantity: 3 });
        expect(onAdjustLine).not.toHaveBeenCalled();
    });

    it('reverts zero on blur and removes the line or kit on Enter', () => {
        const { inputs, onAdjustLine, onAdjustLineGroup, onRemoveLine } = renderTable();
        for (const input of inputs) {
            changeQuantity(input, '0');
            act(() => input.blur());
        }
        expect(inputs.map(input => input.value)).toEqual(['1', '12']);
        expect(onRemoveLine).not.toHaveBeenCalled();
        expect(onAdjustLineGroup).not.toHaveBeenCalled();
        for (const input of inputs) {
            changeQuantity(input, '0');
            pressEnter(input);
        }
        expect(onRemoveLine).toHaveBeenCalledExactlyOnceWith({ lineId: 'shoe' });
        expect(onAdjustLineGroup).toHaveBeenCalledExactlyOnceWith({ groupId: 'kit', quantity: 0 });
        expect(onAdjustLine).not.toHaveBeenCalled();
    });

    it('activates the product and kit remove buttons by accessible name', () => {
        const { container, onRemoveLine, onAdjustLineGroup } = renderTable();
        act(() => getByRole(container, 'button', { name: 'Remove Running shoe size 44' }).click());
        act(() => getByRole(container, 'button', { name: 'Remove Camera kit' }).click());
        expect(onRemoveLine).toHaveBeenCalledExactlyOnceWith({ lineId: 'shoe' });
        expect(onAdjustLineGroup).toHaveBeenCalledExactlyOnceWith({ groupId: 'kit', quantity: 0 });
    });
});
