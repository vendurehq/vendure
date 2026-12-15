import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, getAllByRole, getByRole } from '@testing-library/dom';
import { FormatProvider } from '@vendure-io/ui/components/molecules/format-provider';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { Order } from '../utils/order-types.js';
import { computePendingOrder } from '../utils/order-utils.js';
import { useModifyOrder } from '../utils/use-modify-order.js';

import { EditOrderTable } from './edit-order-table.js';

const selector = vi.hoisted(() => ({ onProductVariantSelect: undefined as any }));

vi.mock('@/vdb/components/data-input/relation-input.js', () => ({ SingleRelationInput: () => null }));
vi.mock('@/vdb/components/shared/product-variant-selector.js', () => ({
    ProductVariantSelector: (props: { onProductVariantSelect: unknown }) => {
        selector.onProductVariantSelect = props.onProductVariantSelect;
        return null;
    },
}));
vi.mock('./order-line-custom-fields-form.js', () => ({ OrderLineCustomFieldsForm: () => null }));
vi.mock('./shipping-method-selector.js', () => ({ ShippingMethodSelector: () => null }));

const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/{en,ja}.po', { eager: true });

const pendingText = { en: 'Pending preview', ja: 'プレビュー待ち' };
const taxLabels = { en: { gross: 'Inc. Tax', net: 'Ex. Tax' }, ja: { gross: '税込', net: '税抜' } };

const variant = (id: string, name: string) => ({ id, name, sku: id.toUpperCase() });
const line = (
    id: string,
    productVariant: ReturnType<typeof variant>,
    quantity: number,
    unitPrice: number,
    extra: object = {},
) => ({
    id,
    productVariant,
    featuredAsset: null,
    quantity,
    unitPrice,
    unitPriceWithTax: unitPrice * 1.2,
    linePrice: unitPrice * quantity,
    linePriceWithTax: unitPrice * 1.2 * quantity,
    charges: [],
    group: null,
    groupQuantity: null,
    ...extra,
});

const shirt = variant('v-shirt', 'Shirt');
const kitGroup = { id: 'G1' };

/** A saved order: the same variant on two lines, an unaffected line and a kit of two lines */
function savedOrder(quantities: Record<string, number> = {}): Order {
    const q = (id: string, quantity: number) => quantities[id] ?? quantity;
    return {
        id: 'order-1',
        currencyCode: 'USD',
        couponCodes: [],
        shippingLines: [],
        lines: [
            line('shirt-a', shirt, q('shirt-a', 1), 1000, {
                charges: [{ description: 'Eco fee', amount: 50, amountWithTax: 60 }],
            }),
            line('shirt-b', shirt, q('shirt-b', 1), 1000),
            line('mug', variant('v-mug', 'Mug'), q('mug', 2), 500),
            line('lens', variant('v-lens', 'Lens'), q('G1', 1) * 2, 2000, {
                group: kitGroup,
                groupQuantity: 2,
            }),
            line('strap', variant('v-strap', 'Strap'), q('G1', 1), 300, {
                group: kitGroup,
                groupQuantity: 1,
            }),
        ],
        lineGroups: [
            {
                id: 'G1',
                name: 'Camera kit',
                sku: 'KIT',
                quantity: q('G1', 1),
                featuredAsset: null,
                productVariant: { id: 'v-kit' },
                unitPrice: 4300,
                unitPriceWithTax: 5160,
                linePrice: 4300 * q('G1', 1),
                linePriceWithTax: 5160 * q('G1', 1),
                discountedLinePrice: 4300 * q('G1', 1),
                discountedLinePriceWithTax: 5160 * q('G1', 1),
            },
        ],
    } as unknown as Order;
}

// The rows of the table, in order
const rowIds = ['shirt-a', 'shirt-b', 'mug', 'kit G1', 'lens', 'strap'];

/** The modify page: the real pending order calculation, from the real modification state */
function ModifyHarness({ saved, withSavedOrder }: Readonly<{ saved: Order; withSavedOrder: boolean }>) {
    const modify = useModifyOrder(saved);
    const pendingOrder = computePendingOrder(saved, modify.modifyOrderInput, modify.addedVariants);
    return (
        <EditOrderTable
            order={pendingOrder}
            savedOrder={withSavedOrder ? saved : undefined}
            eligibleShippingMethods={[]}
            displayTotals={false}
            onAddItem={modify.addItem}
            onAdjustLine={modify.adjustLine}
            onRemoveLine={modify.removeLine}
            onAdjustLineGroup={modify.adjustLineGroup}
            onSetShippingMethod={vi.fn()}
            onApplyCouponCode={vi.fn()}
            onRemoveCouponCode={vi.fn()}
        />
    );
}

function renderModify(locale: 'en' | 'ja', { withSavedOrder = true } = {}) {
    const i18n = setupI18n({
        locale,
        messages: {
            en: catalogs['/src/i18n/locales/en.po'].messages,
            ja: catalogs['/src/i18n/locales/ja.po'].messages,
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
    const render = (saved: Order) =>
        act(() => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <FormatProvider locale="en-US">
                        <ModifyHarness saved={saved} withSavedOrder={withSavedOrder} />
                    </FormatProvider>
                </I18nProvider>,
            );
        });
    render(savedOrder());
    // The quantity inputs: shirt-a, shirt-b, mug and the kit. A line of a kit has none.
    const [shirtA, shirtB, mug, kit] = getAllByRole<HTMLInputElement>(container, 'spinbutton');
    const switchTo = (next: 'en' | 'ja') => act(() => i18n.activate(next));
    return { container, render, switchTo, inputs: { shirtA, shirtB, mug, kit } };
}

/** The Total cell of each row, by row. A line added during the modification comes after them. */
function totalCells(container: HTMLElement, ids = rowIds) {
    const rows = Array.from(container.querySelectorAll('tbody tr')).slice(0, ids.length);
    return Object.fromEntries(rows.map((row, i) => [ids[i], row.lastElementChild as HTMLElement]));
}

function totals(container: HTMLElement, ids = rowIds) {
    return Object.fromEntries(
        Object.entries(totalCells(container, ids)).map(([id, cell]) => [id, cell?.textContent ?? '']),
    );
}

/**
 * Expects the Total cell of a row to be named by exactly these gross and net amounts. The Unit price
 * cell of the same row can have the same name, so the match must be the Total cell itself.
 */
function expectTotal(cell: HTMLElement, locale: 'en' | 'ja', gross: string, net: string) {
    const name = `${taxLabels[locale].gross} ${gross} ${taxLabels[locale].net} ${net}`;
    expect(getAllByRole(cell.parentElement as HTMLElement, 'cell', { name })).toContain(cell);
}

function enterQuantity(input: HTMLInputElement, value: string) {
    act(() => {
        input.focus();
        fireEvent.change(input, { target: { value } });
    });
    act(() => {
        fireEvent.keyDown(input, { key: 'Enter' });
    });
}

describe.each(['en', 'ja'] as const)('EditOrderTable pending totals (%s)', locale => {
    const pending = pendingText[locale];

    // OSS-1989 — a saved line kept the total of its old quantity next to the new quantity
    it('shows the total of a changed line as pending, and leaves the line with the same variant', () => {
        const { container, inputs } = renderModify(locale);
        const before = totals(container);
        expect(Object.values(before)).not.toContain(pending);

        enterQuantity(inputs.shirtB, '12');

        expect(inputs.shirtB.value).toBe('12');
        expect(totals(container)).toEqual({ ...before, 'shirt-b': pending });
    });

    // OSS-1989 — a kit kept the totals of its old quantity on the kit and on its lines
    it('shows the totals of a changed kit and of each of its lines as pending', () => {
        const { container, inputs } = renderModify(locale);
        const before = totals(container);

        enterQuantity(inputs.kit, '12');

        expect(totals(container)).toEqual({
            ...before,
            'kit G1': pending,
            lens: pending,
            strap: pending,
        });
    });

    it('shows the saved totals, with their charges, again after changing back', () => {
        const { container, inputs } = renderModify(locale);
        const before = totals(container);
        expect(before['shirt-a']).toContain('Eco fee');

        enterQuantity(inputs.shirtA, '12');
        enterQuantity(inputs.kit, '3');
        expect(totals(container)['shirt-a']).toBe(pending);

        enterQuantity(inputs.shirtA, '1');
        enterQuantity(inputs.kit, '1');
        expect(totals(container)).toEqual(before);
    });

    it('keeps a removed saved line or kit as a row of quantity 0, with its total pending', () => {
        const { container, inputs } = renderModify(locale);
        const before = totals(container);
        // The remove button next to each quantity input
        const removeButtons = [inputs.mug, inputs.kit].map(input =>
            getByRole(input.parentElement as HTMLElement, 'button'),
        );

        act(() => removeButtons.forEach(button => fireEvent.click(button)));

        // The rows stay, so the removal can be undone before the preview
        expect(inputs.mug.value).toBe('0');
        expect(inputs.kit.value).toBe('0');
        expect(totals(container)).toEqual({
            ...before,
            mug: pending,
            'kit G1': pending,
            lens: pending,
            strap: pending,
        });

        enterQuantity(inputs.mug, '2');
        enterQuantity(inputs.kit, '1');
        expect(totals(container)).toEqual(before);
    });

    it('follows a new saved order, and keeps an unsaved quantity and its focus', () => {
        const { container, render, inputs } = renderModify(locale);
        enterQuantity(inputs.shirtB, '12');
        act(() => {
            inputs.mug.focus();
            fireEvent.change(inputs.mug, { target: { value: '7' } });
        });

        // A refetch which returns the order with the new quantity of shirt-b
        render(savedOrder({ 'shirt-b': 12 }));

        // The total of the refreshed saved quantity, 12 x $10.00, not the total of the old quantity 1
        expectTotal(totalCells(container)['shirt-b'], locale, '$144.00', '$120.00');
        expect(Object.values(totals(container))).not.toContain(pending);
        // The same inputs, so no row was mounted again
        expect(getAllByRole(container, 'spinbutton')).toEqual([
            inputs.shirtA,
            inputs.shirtB,
            inputs.mug,
            inputs.kit,
        ]);
        expect(inputs.mug.value).toBe('7');
        expect(document.activeElement).toBe(inputs.mug);
    });

    it('shows the total of a line added during the modification', () => {
        const { container } = renderModify(locale);
        act(() =>
            selector.onProductVariantSelect({
                productVariantId: 'v-cap',
                productVariantName: 'Cap',
                sku: 'CAP',
                productAsset: null,
                price: 800,
                priceWithTax: 960,
            }),
        );

        const ids = [...rowIds, 'added-v-cap'];
        expectTotal(totalCells(container, ids)['added-v-cap'], locale, '$9.60', '$8.00');
        expect(Object.values(totals(container, ids))).not.toContain(pending);
    });

    it('shows the stored totals without a saved order, as on a draft order', () => {
        const { container, inputs } = renderModify(locale, { withSavedOrder: false });
        const before = totals(container);

        enterQuantity(inputs.shirtB, '12');

        expect(Object.values(totals(container))).not.toContain(pending);
        expect(totals(container)['shirt-b']).toBe(before['shirt-b']);
    });
});

// OSS-1989 — the pending total and the unsaved quantity follow a language change
it('keeps a pending total and its quantity when the language changes', () => {
    const { container, switchTo, inputs } = renderModify('en');
    enterQuantity(inputs.shirtB, '12');
    expect(totals(container)['shirt-b']).toBe(pendingText.en);

    switchTo('ja');

    expect(totals(container)['shirt-b']).toBe(pendingText.ja);
    expect(getAllByRole(container, 'spinbutton')[1]).toBe(inputs.shirtB);
    expect(inputs.shirtB.value).toBe('12');
});
