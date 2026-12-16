import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, getAllByRole, getByRole } from '@testing-library/dom';
import { FormatProvider } from '@vendure-io/ui/components/molecules/format-provider';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { Order } from '../utils/order-types.js';
import { computePendingOrder } from '../utils/order-utils.js';
import { type UseModifyOrderReturn, useModifyOrder } from '../utils/use-modify-order.js';

import { EditOrderTable } from './edit-order-table.js';
import type { OrderLineCustomFieldsForm } from './order-line-custom-fields-form.js';

type CustomFieldsUpdate = Parameters<typeof OrderLineCustomFieldsForm>[0]['onUpdate'];

const selector = vi.hoisted(() => ({ onProductVariantSelect: undefined as any }));
// The custom fields form of the one line with custom fields, so a test can submit new values
const customFieldsForm = vi.hoisted(() => ({ onUpdate: undefined as CustomFieldsUpdate | undefined }));

vi.mock('@/vdb/components/data-input/relation-input.js', () => ({ SingleRelationInput: () => null }));
vi.mock('@/vdb/components/shared/product-variant-selector.js', () => ({
    ProductVariantSelector: (props: { onProductVariantSelect: unknown }) => {
        selector.onProductVariantSelect = props.onProductVariantSelect;
        return null;
    },
}));
vi.mock('./order-line-custom-fields-form.js', () => ({
    OrderLineCustomFieldsForm: (props: { onUpdate: CustomFieldsUpdate }) => {
        customFieldsForm.onUpdate = props.onUpdate;
        return null;
    },
}));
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

/**
 * A saved order in the Modifying state: the same variant on two lines, an unaffected line and a kit
 * of two lines. With an engraving, shirt-b has custom fields.
 */
function savedOrder(
    quantities: Readonly<Partial<Record<string, number>>> = {},
    {
        engraving,
        id = 'order-1',
        state = 'Modifying',
    }: Readonly<{ engraving?: string; id?: string; state?: string }> = {},
): Order {
    const q = (id: string, quantity: number) => quantities[id] ?? quantity;
    return {
        id,
        state,
        currencyCode: 'USD',
        couponCodes: [],
        shippingLines: [],
        lines: [
            line('shirt-a', shirt, q('shirt-a', 1), 1000, {
                charges: [{ description: 'Eco fee', amount: 50, amountWithTax: 60 }],
            }),
            line('shirt-b', shirt, q('shirt-b', 1), 1000, engraving ? { customFields: { engraving } } : {}),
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
function ModifyHarness({
    saved,
    withSavedOrder,
    onCommit,
}: Readonly<{ saved: Order; withSavedOrder: boolean; onCommit: (modify: UseModifyOrderReturn) => void }>) {
    const modify = useModifyOrder(saved);
    useEffect(() => onCommit(modify));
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

function renderModify(locale: 'en' | 'ja', { withSavedOrder = true, initial = savedOrder() } = {}) {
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
        customFieldsForm.onUpdate = undefined;
        vi.unstubAllGlobals();
    });
    // The modification state of the last committed render, as the modify page submits it
    let committed: UseModifyOrderReturn | undefined;
    const onCommit = (modify: UseModifyOrderReturn) => {
        committed = modify;
    };
    const changes = () => {
        const { modifyOrderInput, hasModifications } = modify();
        const { adjustOrderLines, adjustOrderLineGroups } = modifyOrderInput;
        return { adjustOrderLines, adjustOrderLineGroups, hasModifications };
    };
    const modify = () => {
        if (!committed) {
            throw new Error('The modify harness has not rendered');
        }
        return committed;
    };
    const render = (saved: Order) =>
        act(() => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <FormatProvider locale="en-US">
                        <ModifyHarness saved={saved} withSavedOrder={withSavedOrder} onCommit={onCommit} />
                    </FormatProvider>
                </I18nProvider>,
            );
        });
    render(initial);
    // The quantity inputs: shirt-a, shirt-b, mug and the kit. A line of a kit has none.
    const [shirtA, shirtB, mug, kit] = getAllByRole<HTMLInputElement>(container, 'spinbutton');
    const switchTo = (next: 'en' | 'ja') => act(() => i18n.activate(next));
    return { container, render, switchTo, changes, modify, inputs: { shirtA, shirtB, mug, kit } };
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

const none = { adjustOrderLines: [], adjustOrderLineGroups: [], hasModifications: false };
const mugChange = { orderLineId: 'mug', quantity: 7, customFields: undefined };

/** The rows whose total is pending, in table order */
function pendingRowsOf(container: HTMLElement) {
    return Object.entries(totals(container))
        .filter(([, text]) => text === pendingText.en)
        .map(([id]) => id);
}

/** The same input nodes, so no row or cell was mounted again */
function expectSameInputs({ container, inputs }: ReturnType<typeof renderModify>) {
    const current = getAllByRole<HTMLInputElement>(container, 'spinbutton');
    expect(current).toHaveLength(4);
    expect(current[0]).toBe(inputs.shirtA);
    expect(current[1]).toBe(inputs.shirtB);
    expect(current[2]).toBe(inputs.mug);
    expect(current[3]).toBe(inputs.kit);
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

// OSS-2017 — after a refresh of the same order, a quantity was compared with the quantity saved before
describe.each([
    {
        target: 'line',
        input: 'shirtB',
        refreshed: { 'shirt-b': 5 },
        refreshedValue: '5',
        pendingRows: ['shirt-b'],
        // The stored total of the refreshed quantity: 5 x $12.00 and 5 x $10.00
        refreshedTotal: { row: 'shirt-b', gross: '$60.00', net: '$50.00' },
        changeTo: (quantity: number) => ({
            adjustOrderLines: [{ orderLineId: 'shirt-b', quantity, customFields: undefined }],
            adjustOrderLineGroups: [],
        }),
    },
    {
        target: 'kit',
        input: 'kit',
        refreshed: { G1: 2 },
        refreshedValue: '2',
        pendingRows: ['kit G1', 'lens', 'strap'],
        // The stored total of the refreshed kit: 2 x $51.60 and 2 x $43.00
        refreshedTotal: { row: 'kit G1', gross: '$103.20', net: '$86.00' },
        changeTo: (quantity: number) => ({
            adjustOrderLines: [],
            adjustOrderLineGroups: [{ orderLineGroupId: 'G1', quantity }],
        }),
    },
] as const)('EditOrderTable $target quantity after a refresh of the saved order', target => {
    /** The changes with the target at this quantity, and the mug at 7 when it was changed */
    function changesAt(quantity: number, changeMug: boolean) {
        const change = target.changeTo(quantity);
        return {
            adjustOrderLines: [...(changeMug ? [mugChange] : []), ...change.adjustOrderLines],
            adjustOrderLineGroups: change.adjustOrderLineGroups,
            hasModifications: true,
        };
    }

    /**
     * Renders the saved quantity 1, optionally changes the mug to 7, and refreshes the order with the
     * new saved quantity, as a refetch of the same order does.
     */
    function renderRefreshed(changeMug: boolean) {
        const view = renderModify('en');
        if (changeMug) {
            enterQuantity(view.inputs.mug, '7');
        }
        const mugOnly = changeMug
            ? { adjustOrderLines: [mugChange], adjustOrderLineGroups: [], hasModifications: true }
            : none;
        expect(view.changes()).toEqual(mugOnly);
        view.render(savedOrder(target.refreshed));
        expect(view.changes()).toEqual(mugOnly);
        const input = view.inputs[target.input];
        expect(input.value).toBe(target.refreshedValue);
        return { ...view, input, mugOnly, refreshedTotals: totals(view.container) };
    }

    /** The same input nodes, so no row or cell was mounted again, and the mug keeps its value */
    function expectSameCells(view: ReturnType<typeof renderModify>, changeMug: boolean) {
        expectSameInputs(view);
        expect(view.inputs.mug.value).toBe(changeMug ? '7' : '2');
    }

    function expectPendingTarget(container: HTMLElement, changeMug: boolean) {
        const expected = new Set<string>([...target.pendingRows, ...(changeMug ? ['mug'] : [])]);
        expect(pendingRowsOf(container)).toEqual(rowIds.filter(id => expected.has(id)));
    }

    /** The totals of the refreshed order again, with the stored total of the target */
    function expectRefreshedTotals(view: ReturnType<typeof renderRefreshed>, changeMug: boolean) {
        const { container, refreshedTotals } = view;
        expect(totals(container)).toEqual(refreshedTotals);
        expect(pendingRowsOf(container)).toEqual(changeMug ? ['mug'] : []);
        const { row, gross, net } = target.refreshedTotal;
        expectTotal(totalCells(container)[row], 'en', gross, net);
    }

    it.each([false, true])(
        'keeps the change back to the quantity saved before (mug changed: %s)',
        changeMug => {
            const view = renderRefreshed(changeMug);
            const { container, input, changes } = view;

            enterQuantity(input, '1');

            expect(changes()).toEqual(changesAt(1, changeMug));
            expect(input.value).toBe('1');
            expect(document.activeElement).toBe(input);
            expectPendingTarget(container, changeMug);
            expectSameCells(view, changeMug);
        },
    );

    it.each([false, true])('drops a change back to the refreshed quantity (mug changed: %s)', changeMug => {
        const view = renderRefreshed(changeMug);
        const { container, input, changes, mugOnly } = view;

        enterQuantity(input, '3');
        expect(changes()).toEqual(changesAt(3, changeMug));
        expectPendingTarget(container, changeMug);
        enterQuantity(input, target.refreshedValue);

        expect(changes()).toEqual(mugOnly);
        expect(input.value).toBe(target.refreshedValue);
        expectRefreshedTotals(view, changeMug);
        expectSameCells(view, changeMug);
    });

    it.each([false, true])('removes and restores at the refreshed quantity (mug changed: %s)', changeMug => {
        const view = renderRefreshed(changeMug);
        const { container, input, changes, mugOnly } = view;

        // The remove button next to the quantity input
        act(() => fireEvent.click(getByRole(input.parentElement as HTMLElement, 'button')));

        expect(changes()).toEqual(changesAt(0, changeMug));
        expect(input.value).toBe('0');
        expectPendingTarget(container, changeMug);

        enterQuantity(input, target.refreshedValue);

        expect(changes()).toEqual(mugOnly);
        expect(input.value).toBe(target.refreshedValue);
        expectRefreshedTotals(view, changeMug);
        expectSameCells(view, changeMug);
    });

    it('records no change for the refreshed quantity entered directly', () => {
        const { input, changes } = renderRefreshed(false);

        enterQuantity(input, target.refreshedValue);

        expect(changes()).toEqual(none);
    });

    it('records changes without a refresh: none, the saved quantity, and a change undone', () => {
        const { inputs, changes } = renderModify('en');
        const input = inputs[target.input];
        expect(changes()).toEqual(none);

        enterQuantity(input, '1');
        expect(changes()).toEqual(none);

        enterQuantity(input, '3');
        expect(changes()).toEqual(changesAt(3, false));
        enterQuantity(input, '1');
        expect(changes()).toEqual(none);
    });
});

// OSS-2023 — a refresh of the same order which saved a change kept that change as a modification
describe.each([
    {
        target: 'line',
        input: 'shirtB',
        edited: '12',
        saved: { 'shirt-b': 12 },
        other: { 'shirt-b': 5 },
        pendingRows: ['shirt-b'],
        change: {
            adjustOrderLines: [{ orderLineId: 'shirt-b', quantity: 12, customFields: undefined }],
            adjustOrderLineGroups: [],
            hasModifications: true,
        },
    },
    {
        target: 'kit',
        input: 'kit',
        edited: '3',
        saved: { G1: 3 },
        other: { G1: 2 },
        pendingRows: ['kit G1', 'lens', 'strap'],
        change: {
            adjustOrderLines: [],
            adjustOrderLineGroups: [{ orderLineGroupId: 'G1', quantity: 3 }],
            hasModifications: true,
        },
    },
] as const)('EditOrderTable $target change which a refresh of the same order saved', target => {
    /** Commits the edit of the target, and the mug at 7 when asked */
    function renderEdited(changeMug = false) {
        const view = renderModify('en');
        const input = view.inputs[target.input];
        enterQuantity(input, target.edited);
        if (changeMug) {
            enterQuantity(view.inputs.mug, '7');
        }
        expect(view.changes()).toEqual(
            changeMug
                ? { ...target.change, adjustOrderLines: [...target.change.adjustOrderLines, mugChange] }
                : target.change,
        );
        return { ...view, input };
    }

    it('drops the change, with no further input', () => {
        const view = renderEdited();
        expect(pendingRowsOf(view.container)).toEqual(target.pendingRows);

        view.render(savedOrder(target.saved));

        expect(view.changes()).toEqual(none);
        expect(view.input.value).toBe(target.edited);
        expect(pendingRowsOf(view.container)).toEqual([]);
        expectSameInputs(view);
    });

    it('keeps a change of another line', () => {
        const view = renderEdited(true);

        view.render(savedOrder(target.saved));

        expect(view.changes()).toEqual({
            adjustOrderLines: [mugChange],
            adjustOrderLineGroups: [],
            hasModifications: true,
        });
        expect(view.inputs.mug.value).toBe('7');
        expect(pendingRowsOf(view.container)).toEqual(['mug']);
        expectSameInputs(view);
    });

    it('keeps the change when the refreshed order saved another quantity', () => {
        const view = renderEdited();

        view.render(savedOrder(target.other));

        expect(view.changes()).toEqual(target.change);
        expect(pendingRowsOf(view.container)).toEqual(target.pendingRows);
    });

    it('does not bring back a dropped change on a later refresh', () => {
        const view = renderEdited();
        view.render(savedOrder(target.saved));
        expect(view.changes()).toEqual(none);

        view.render(savedOrder());

        expect(view.changes()).toEqual(none);
        expect(view.input.value).toBe('1');
        expect(pendingRowsOf(view.container)).toEqual([]);
    });

    it('keeps the change for another order', () => {
        const view = renderEdited();

        view.render(savedOrder(target.saved, { id: 'order-2' }));

        expect(view.changes()).toEqual(target.change);
    });

    // A confirmed modification is refetched while its preview is open: the preview must not run again
    it('keeps the same input when the refreshed order is no longer being modified', () => {
        const view = renderEdited();
        const input = view.modify().modifyOrderInput;

        view.render(savedOrder(target.saved, { state: 'ArrangingAdditionalPayment' }));

        expect(view.modify().modifyOrderInput).toBe(input);
    });

    it('keeps the other modifications of the order', () => {
        const view = renderEdited();
        const others = {
            couponCodes: ['SAVE10'],
            shippingMethods: [{ shippingMethodId: 'sm-1' }],
            surcharges: [{ description: 'Handling', sku: 'H', price: 100, priceIncludesTax: false }],
            note: 'Customer called',
            options: { recalculateShipping: true, recalculateTax: true },
        };
        act(() => {
            const modify = view.modify();
            modify.applyCouponCode({ couponCode: 'SAVE10' });
            modify.setShippingMethod({ shippingMethodId: 'sm-1' });
            modify.addSurcharge(others.surcharges[0]);
            modify.setNote(others.note);
            modify.setRecalculateTax(true);
        });
        expect(view.modify().modifyOrderInput).toMatchObject(others);

        view.render(savedOrder(target.saved));

        const after = view.modify();
        expect(after.modifyOrderInput).toMatchObject({
            ...others,
            adjustOrderLines: [],
            adjustOrderLineGroups: [],
        });
        expect(after.hasModifications).toBe(true);
    });
});

// OSS-2023 — a refresh drops a change of a line with custom fields only when it saved all of it
describe('EditOrderTable change of a line with custom fields after a refresh of the same order', () => {
    const shirtB = (quantity: number, engraving: string) => ({
        adjustOrderLines: [{ orderLineId: 'shirt-b', quantity, customFields: { engraving } }],
        adjustOrderLineGroups: [],
        hasModifications: true,
    });

    function renderEngraved() {
        return renderModify('en', { initial: savedOrder({}, { engraving: 'A' }) });
    }

    function engrave(engraving: string) {
        const onUpdate = customFieldsForm.onUpdate;
        if (!onUpdate) {
            throw new Error('No line has a custom fields form');
        }
        act(() => onUpdate({ engraving }));
    }

    it('drops a quantity change which the refreshed order saved, with the same custom fields', () => {
        const view = renderEngraved();
        enterQuantity(view.inputs.shirtB, '12');
        expect(view.changes()).toEqual(shirtB(12, 'A'));

        view.render(savedOrder({ 'shirt-b': 12 }, { engraving: 'A' }));

        expect(view.changes()).toEqual(none);
    });

    it('drops a custom field change which the refreshed order saved', () => {
        const view = renderEngraved();
        engrave('B');
        expect(view.changes()).toEqual(shirtB(1, 'B'));

        view.render(savedOrder({}, { engraving: 'B' }));

        expect(view.changes()).toEqual(none);
    });

    it('keeps a custom field change when the refresh saved another line', () => {
        const view = renderEngraved();
        engrave('B');

        view.render(savedOrder({ mug: 3 }, { engraving: 'A' }));

        expect(view.changes()).toEqual(shirtB(1, 'B'));
    });

    it('keeps a change whose custom fields differ, although the refreshed quantity matches', () => {
        const view = renderEngraved();
        engrave('B');
        enterQuantity(view.inputs.shirtB, '12');
        expect(view.changes()).toEqual(shirtB(12, 'B'));

        view.render(savedOrder({ 'shirt-b': 12 }, { engraving: 'A' }));

        expect(view.changes()).toEqual(shirtB(12, 'B'));
    });

    it('drops a change of quantity and custom fields which the refreshed order saved', () => {
        const view = renderEngraved();
        engrave('B');
        enterQuantity(view.inputs.shirtB, '12');

        view.render(savedOrder({ 'shirt-b': 12 }, { engraving: 'B' }));

        expect(view.changes()).toEqual(none);
    });
});
