import { getColumnVisibility } from '@/vdb/components/data-table/data-table-utils.js';
import { describe, expect, it } from 'vitest';

import { Order } from './order-types.js';
import {
    canAddFulfillment,
    canCancelOrderWithoutRefund,
    canRefundOrder,
    compareModificationDiscounts,
    computePendingOrder,
    couponCodesChanged,
    getDraftCompletionBlocker,
    getMaxRefundableQuantity,
    getPricingProblemTarget,
    getRefundableQuantity,
    getSeller,
    getShippingLineLabel,
    lineCanBeRefunded,
    toAddressCustomFieldsInput,
    toCustomFieldsInput,
    toModifyOrderInput,
    transformOrderListVariables,
    getDefaultOrderTableColumns,
    withoutLinesRefundedBySellers,
    withoutSellerLines,
} from './order-utils.js';

// #4728 — refund dialog must reflect quantities/items changed during order modification.
// Lines added or increased while the order is in `Modifying` keep `orderPlacedQuantity` at
// its placement value (0 for new lines), so the effective refundable quantity is
// Math.max(orderPlacedQuantity, quantity), matching how core distributes discounts/prices.

function orderWithRefunds(refunds: Array<{ orderLineId: string; quantity: number; state?: string }>): Order {
    return {
        payments: [
            {
                state: 'Settled',
                refunds: refunds.map(r => ({
                    state: r.state ?? 'Settled',
                    lines: [{ orderLineId: r.orderLineId, quantity: r.quantity }],
                })),
            },
        ],
    } as any;
}

function line(opts: { id?: string; orderPlacedQuantity: number; quantity: number }) {
    return {
        id: opts.id ?? 'L1',
        orderPlacedQuantity: opts.orderPlacedQuantity,
        quantity: opts.quantity,
    } as Order['lines'][number];
}

describe('getRefundableQuantity', () => {
    it('uses orderPlacedQuantity when it is the greater value', () => {
        expect(getRefundableQuantity(line({ orderPlacedQuantity: 3, quantity: 1 }))).toBe(3);
    });

    it('uses the current quantity when a line was increased or added after placement', () => {
        expect(getRefundableQuantity(line({ orderPlacedQuantity: 1, quantity: 2 }))).toBe(2);
        expect(getRefundableQuantity(line({ orderPlacedQuantity: 0, quantity: 1 }))).toBe(1);
    });
});

describe('lineCanBeRefunded', () => {
    it('allows refunding a line added after the order was placed (orderPlacedQuantity 0)', () => {
        const order = orderWithRefunds([]);
        expect(lineCanBeRefunded(order, line({ orderPlacedQuantity: 0, quantity: 1 }))).toBe(true);
    });

    it('allows refunding units added by increasing a line during modification', () => {
        const order = orderWithRefunds([]);
        expect(lineCanBeRefunded(order, line({ orderPlacedQuantity: 1, quantity: 2 }))).toBe(true);
    });

    it('still allows refunding remaining units after a partial cancel+refund (#2608)', () => {
        // Placed qty 3, then 2 cancelled+refunded → quantity reduced to 1, refundedCount 2.
        const order = orderWithRefunds([{ orderLineId: 'L1', quantity: 2 }]);
        expect(lineCanBeRefunded(order, line({ orderPlacedQuantity: 3, quantity: 1 }))).toBe(true);
    });

    it('does not allow refunding a fully refunded line', () => {
        const order = orderWithRefunds([{ orderLineId: 'L1', quantity: 2 }]);
        expect(lineCanBeRefunded(order, line({ orderPlacedQuantity: 2, quantity: 0 }))).toBe(false);
    });
});

describe('an aggregate order with items of a seller and of the shop', () => {
    const own = { id: 'own', quantity: 1, sellerId: null };
    const sellers = { id: 'sellers', quantity: 1, sellerId: 'S1' };
    const aggregateOrder = (lines: unknown[], payments = [{ state: 'Settled' }]): Order =>
        ({
            type: 'Aggregate',
            state: 'PaymentSettled',
            nextStates: ['PartiallyShipped'],
            totalWithTax: 100,
            payments: [{ state: 'Settled', amount: 100, refunds: [] }],
            modifications: [],
            lines,
            shippingLines: [{ shippingMethod: { id: 'M0' } }, { shippingMethod: { id: 'M1' } }],
            sellerOrders: [
                { seller: { id: 'S1' }, shippingLines: [{ shippingMethod: { id: 'M1' } }], payments },
            ],
        }) as any;

    it('leaves out the lines and the shipping of the seller', () => {
        const order = withoutSellerLines(aggregateOrder([own, sellers]));
        expect(order.lines).toEqual([own]);
        expect(order.shippingLines).toEqual([{ shippingMethod: { id: 'M0' } }]);
    });

    it('keeps the shipping of the shop when a seller ships with the same method', () => {
        const [shops, sellersCopy] = [390, 490].map(discountedPriceWithTax => ({
            discountedPriceWithTax,
            shippingMethod: { id: 'M1' },
        }));
        const order = {
            ...aggregateOrder([own, sellers]),
            shippingLines: [shops, sellersCopy],
            sellerOrders: [{ seller: { id: sellers.sellerId }, shippingLines: [sellersCopy], payments: [] }],
        } as any;
        expect(withoutSellerLines(order).shippingLines).toEqual([shops]);
    });

    it('can be fulfilled and refunded only when the shop has items in it', () => {
        expect(canAddFulfillment(aggregateOrder([own, sellers]))).toBe(true);
        expect(canRefundOrder(aggregateOrder([own, sellers]))).toBe(true);
        expect(canAddFulfillment(aggregateOrder([sellers]))).toBe(false);
        expect(canRefundOrder(aggregateOrder([sellers]))).toBe(false);
    });

    it('refunds the items of a seller whose order has no payment', () => {
        const order = aggregateOrder([own, sellers], []);
        expect(withoutLinesRefundedBySellers(order).lines).toEqual([own, sellers]);
        expect(canRefundOrder(aggregateOrder([sellers], []))).toBe(true);
        expect(canAddFulfillment(aggregateOrder([sellers], []))).toBe(false);
    });
});

describe('getDefaultOrderTableColumns', () => {
    const columns = [{ id: 'productVariant' }, { id: 'sellerId' }, { id: 'linePrice' }] as any;

    it.each([
        ['Regular', false],
        ['Aggregate', true],
    ])('of a %s order leave out the other columns, and show the Seller: %s', (type, sellerId) => {
        expect(getColumnVisibility(columns, getDefaultOrderTableColumns({ type }))).toMatchObject({
            productVariant: true,
            linePrice: false,
            sellerId,
        });
    });
});

describe('canCancelOrderWithoutRefund', () => {
    function placedOrder(overrides: Record<string, unknown> = {}): Order {
        return {
            type: 'Regular',
            active: false,
            state: 'PaymentAuthorized',
            nextStates: ['PaymentSettled', 'Cancelled', 'Modifying', 'ArrangingAdditionalPayment'],
            payments: [{ state: 'Authorized' }],
            ...overrides,
        } as any;
    }

    it('allows cancelling a placed order whose only payment is authorized', () => {
        expect(canCancelOrderWithoutRefund(placedOrder())).toBe(true);
    });

    it('allows cancelling an order awaiting an additional payment with only an authorized payment', () => {
        const order = placedOrder({
            state: 'ArrangingAdditionalPayment',
            nextStates: ['PaymentAuthorized', 'PaymentSettled', 'Cancelled'],
        });
        expect(canCancelOrderWithoutRefund(order)).toBe(true);
    });

    it('ignores payments which never settled', () => {
        const order = placedOrder({
            payments: [{ state: 'Declined' }, { state: 'Cancelled' }, { state: 'Authorized' }],
        });
        expect(canCancelOrderWithoutRefund(order)).toBe(true);
    });

    it('does not allow it when a payment is settled, because the order can be refunded', () => {
        expect(canCancelOrderWithoutRefund(placedOrder({ payments: [{ state: 'Settled' }] }))).toBe(false);
        expect(
            canCancelOrderWithoutRefund(
                placedOrder({ payments: [{ state: 'Authorized' }, { state: 'Settled' }] }),
            ),
        ).toBe(false);
    });

    it('does not allow it when the order cannot move to Cancelled', () => {
        expect(canCancelOrderWithoutRefund(placedOrder({ state: 'Cancelled', nextStates: [] }))).toBe(false);
        expect(
            canCancelOrderWithoutRefund(
                placedOrder({ state: 'Modifying', nextStates: ['PaymentAuthorized'] }),
            ),
        ).toBe(false);
    });

    it('does not allow it for active orders', () => {
        expect(canCancelOrderWithoutRefund(placedOrder({ active: true, state: 'ArrangingPayment' }))).toBe(
            false,
        );
    });

    it('allows cancelling an aggregate order, but not a seller order', () => {
        expect(canCancelOrderWithoutRefund(placedOrder({ type: 'Seller', payments: [] }))).toBe(false);
        expect(
            canCancelOrderWithoutRefund(placedOrder({ type: 'Aggregate', payments: [{ state: 'Settled' }] })),
        ).toBe(true);
    });
});

describe('getMaxRefundableQuantity', () => {
    it('returns the current quantity for a line added after placement', () => {
        const order = orderWithRefunds([]);
        expect(getMaxRefundableQuantity(order, line({ orderPlacedQuantity: 0, quantity: 1 }))).toBe(1);
    });

    it('returns the increased quantity for a line modified during Modifying', () => {
        const order = orderWithRefunds([]);
        expect(getMaxRefundableQuantity(order, line({ orderPlacedQuantity: 1, quantity: 2 }))).toBe(2);
    });

    it('subtracts already-refunded units from the effective quantity (#2608)', () => {
        const order = orderWithRefunds([{ orderLineId: 'L1', quantity: 2 }]);
        expect(getMaxRefundableQuantity(order, line({ orderPlacedQuantity: 3, quantity: 1 }))).toBe(1);
    });

    it('never returns a negative quantity', () => {
        const order = orderWithRefunds([{ orderLineId: 'L1', quantity: 2 }]);
        expect(getMaxRefundableQuantity(order, line({ orderPlacedQuantity: 2, quantity: 0 }))).toBe(0);
    });
});

describe('toCustomFieldsInput', () => {
    const giftFrom = { name: 'giftFrom', type: 'relation' };
    const giftTags = { name: 'giftTags', type: 'relation', list: true };
    const note = { name: 'note', type: 'string' };

    it('replaces a single relation with its id', () => {
        expect(toCustomFieldsInput({ giftFrom: { id: '3', name: 'x' } }, [giftFrom])).toEqual({
            giftFromId: '3',
        });
    });

    it('converts a null relation to a null id', () => {
        expect(toCustomFieldsInput({ giftFrom: null }, [giftFrom])).toEqual({ giftFromId: null });
    });

    it('replaces a list relation with its ids', () => {
        expect(toCustomFieldsInput({ giftTags: [{ id: '1' }, { id: '2' }] }, [giftTags])).toEqual({
            giftTagsIds: ['1', '2'],
        });
        expect(toCustomFieldsInput({ giftTags: null }, [giftTags])).toEqual({ giftTagsIds: null });
    });

    it('leaves non-relation fields unchanged', () => {
        expect(toCustomFieldsInput({ note: 'hi', giftFrom: null }, [note, giftFrom])).toEqual({
            note: 'hi',
            giftFromId: null,
        });
    });

    it('keeps a value already set under the input name', () => {
        expect(toCustomFieldsInput({ giftFrom: { id: '3' }, giftFromId: '7' }, [giftFrom])).toEqual({
            giftFromId: '7',
        });
    });

    it('returns undefined for undefined custom fields', () => {
        expect(toCustomFieldsInput(undefined, [giftFrom])).toBeUndefined();
    });
});

// #3439 — the custom fields of an Address must be kept when it is set on a draft order
describe('toAddressCustomFieldsInput', () => {
    const deliveryNote = { name: 'deliveryNote', type: 'string' };
    const verifiedAt = { name: 'verifiedAt', type: 'datetime', readonly: true };
    const depot = { name: 'depot', type: 'relation' };

    it('keeps writable fields', () => {
        expect(toAddressCustomFieldsInput({ deliveryNote: 'Side door' }, [deliveryNote])).toEqual({
            deliveryNote: 'Side door',
        });
    });

    it('leaves out readonly fields, which are not part of the input', () => {
        expect(
            toAddressCustomFieldsInput({ deliveryNote: 'Side door', verifiedAt: '2026-01-01' }, [
                deliveryNote,
                verifiedAt,
            ]),
        ).toEqual({ deliveryNote: 'Side door' });
    });

    it('replaces a relation with its id', () => {
        expect(toAddressCustomFieldsInput({ depot: { id: '4' } }, [depot])).toEqual({ depotId: '4' });
    });

    it('leaves out keys that are not configured custom fields', () => {
        expect(
            toAddressCustomFieldsInput({ deliveryNote: 'Side door', __typename: 'AddressCustomFields' }, [
                deliveryNote,
            ]),
        ).toEqual({ deliveryNote: 'Side door' });
    });

    it('returns undefined when there are no custom fields', () => {
        expect(toAddressCustomFieldsInput(undefined, [deliveryNote])).toBeUndefined();
        expect(toAddressCustomFieldsInput(null, [deliveryNote])).toBeUndefined();
    });
});

describe('toModifyOrderInput', () => {
    it('converts the custom fields of adjusted and added lines', () => {
        const input = {
            orderId: '1',
            dryRun: true,
            adjustOrderLines: [{ orderLineId: 'L1', quantity: 2, customFields: { giftFrom: { id: '3' } } }],
            addItems: [{ productVariantId: 'V1', quantity: 1, customFields: { giftFrom: null } }],
        } as any;
        const result = toModifyOrderInput(input, [{ name: 'giftFrom', type: 'relation' }]) as any;
        expect(result.adjustOrderLines[0].customFields).toEqual({ giftFromId: '3' });
        expect(result.addItems[0].customFields).toEqual({ giftFromId: null });
        expect(input.adjustOrderLines[0].customFields).toEqual({ giftFrom: { id: '3' } });
    });
});

// OSS-1003 / #2649 — a ShippingMethod can offer several priced options
describe('computePendingOrder shipping options', () => {
    const order = { lines: [], shippingLines: [] } as unknown as Order;
    const carrier = {
        id: 'SM1',
        name: 'Carrier',
        priceWithTax: 500,
        options: [
            { code: 'economy', name: 'Economy', priceWithTax: 500 },
            { code: 'express', name: 'Express', priceWithTax: 1500 },
        ],
    };

    it('previews the chosen option', () => {
        const pending = computePendingOrder(
            order,
            {
                orderId: '1',
                dryRun: true,
                shippingMethods: [{ shippingMethodId: 'SM1', shippingOptionCode: 'express' }],
            },
            new Map(),
            [carrier],
        );
        expect(pending.shippingLines[0]).toMatchObject({
            discountedPriceWithTax: 1500,
            shippingOptionCode: 'express',
            shippingOptionName: 'Express',
        });
        expect(pending.shippingLines[0].shippingMethod).not.toHaveProperty('options');
    });

    it('previews the cheapest option when only the ShippingMethod id is given', () => {
        const pending = computePendingOrder(
            order,
            { orderId: '1', dryRun: true, shippingMethods: [{ shippingMethodId: 'SM1' }] },
            new Map(),
            [carrier],
        );
        expect(pending.shippingLines[0]).toMatchObject({
            discountedPriceWithTax: 500,
            shippingOptionCode: 'economy',
        });
    });
});

// OSS-1837 — a line's stored charges are for its old quantity
describe('computePendingOrder charges', () => {
    const charge = { description: 'Deposit', amountWithTax: 500 };
    const order = {
        lines: [
            { id: 'L1', quantity: 1, charges: [charge] },
            { id: 'L2', quantity: 1, charges: [charge] },
        ],
        shippingLines: [],
    } as unknown as Order;

    it('drops the charges of a line whose quantity changes, and keeps the others', () => {
        const pending = computePendingOrder(
            order,
            { orderId: '1', dryRun: true, adjustOrderLines: [{ orderLineId: 'L1', quantity: 3 }] },
            new Map(),
        );
        expect(pending.lines[0].charges).toEqual([]);
        expect(pending.lines[1].charges).toEqual([charge]);
    });
});

describe('getShippingLineLabel', () => {
    it('appends the name of the chosen option', () => {
        expect(
            getShippingLineLabel({ shippingMethod: { name: 'Carrier' }, shippingOptionName: 'Express' }),
        ).toBe('Carrier: Express');
    });

    it('is the ShippingMethod name when there is no option', () => {
        expect(
            getShippingLineLabel({ shippingMethod: { name: 'Flat rate' }, shippingOptionName: null }),
        ).toBe('Flat rate');
    });

    // OSS-1837 — an imported ShippingLine may have no ShippingMethod
    it('is the option name, or empty, when there is no ShippingMethod', () => {
        expect(getShippingLineLabel({ shippingMethod: null, shippingOptionName: 'Express' })).toBe('Express');
        expect(getShippingLineLabel({ shippingMethod: null, shippingOptionName: null })).toBe('');
    });
});

// OSS-1837 — a pricing problem names the line it is about
describe('getPricingProblemTarget', () => {
    const order = {
        lines: [{ id: 'L1', productVariant: { name: 'Laptop' } }],
        shippingLines: [{ id: 'S1', shippingMethod: { name: 'Courier' }, shippingOptionName: null }],
    };

    it('names the OrderLine', () => {
        expect(getPricingProblemTarget(order, { orderLineId: 'L1', shippingLineId: null })).toBe('Laptop');
    });

    it('names the ShippingLine', () => {
        expect(getPricingProblemTarget(order, { orderLineId: null, shippingLineId: 'S1' })).toBe('Courier');
    });

    it('is undefined for a problem with the whole Order, or an unknown line', () => {
        expect(getPricingProblemTarget(order, { orderLineId: null, shippingLineId: null })).toBeUndefined();
        expect(getPricingProblemTarget(order, { orderLineId: 'L9', shippingLineId: null })).toBeUndefined();
    });
});

// #5356 — the modification preview asks which discounts to keep when re-applying the
// promotions would change them
describe('compareModificationDiscounts', () => {
    const tenPercent = { adjustmentSource: 'PROMOTION:1', description: '10% off', amountWithTax: -400 };

    it('returns nothing when both previews are the same', () => {
        const preview = { totalWithTax: 3600, discounts: [tenPercent] };
        expect(compareModificationDiscounts(preview, { ...preview })).toEqual([]);
    });

    it('lists a discount which re-applying the promotions removes', () => {
        expect(
            compareModificationDiscounts(
                { totalWithTax: 3600, discounts: [tenPercent] },
                { totalWithTax: 4000, discounts: [] },
            ),
        ).toEqual([
            {
                adjustmentSource: 'PROMOTION:1',
                description: '10% off',
                keptAmountWithTax: -400,
                reappliedAmountWithTax: null,
            },
        ]);
    });

    it('lists a discount whose amount changes', () => {
        expect(
            compareModificationDiscounts(
                { totalWithTax: 5600, discounts: [tenPercent] },
                { totalWithTax: 5400, discounts: [{ ...tenPercent, amountWithTax: -600 }] },
            ),
        ).toEqual([
            {
                adjustmentSource: 'PROMOTION:1',
                description: '10% off',
                keptAmountWithTax: -400,
                reappliedAmountWithTax: -600,
            },
        ]);
    });
});

describe('couponCodesChanged', () => {
    it('ignores case and order', () => {
        expect(couponCodesChanged(['SUMMER', 'Gift'], ['gift', 'summer'])).toBe(false);
    });

    it('is false when no coupon codes are given', () => {
        expect(couponCodesChanged(['SUMMER'], undefined)).toBe(false);
    });

    it('detects an added or a removed code', () => {
        expect(couponCodesChanged(['SUMMER'], ['SUMMER', 'NEW'])).toBe(true);
        expect(couponCodesChanged(['SUMMER'], [])).toBe(true);
    });
});

// OSS-1837 — the default order process refuses to move an estimate to payment
describe('getDraftCompletionBlocker', () => {
    const ready = {
        hasCustomer: true,
        hasLines: true,
        hasShippingMethod: true,
        isDraftState: true,
        isEstimate: false,
    };

    it('returns nothing for a draft that can be completed', () => {
        expect(getDraftCompletionBlocker(ready)).toBeUndefined();
    });

    it('blocks a draft whose prices are an estimate', () => {
        expect(getDraftCompletionBlocker({ ...ready, isEstimate: true })).toBe('estimate');
    });

    it('reports the missing customer before the estimate', () => {
        expect(getDraftCompletionBlocker({ ...ready, hasCustomer: false, isEstimate: true })).toBe(
            'customer',
        );
    });
});

describe('computePendingOrder kits', () => {
    it('changes the quantity of each line of a kit with the kit', () => {
        const order = {
            lines: [
                { id: 'L1', quantity: 1, group: null, charges: [] },
                { id: 'L2', quantity: 2, group: { id: 'G1' }, groupQuantity: 1, charges: [{ price: 1 }] },
                { id: 'L3', quantity: 4, group: { id: 'G1' }, groupQuantity: 2, charges: [] },
            ],
            lineGroups: [{ id: 'G1', quantity: 2 }],
            shippingLines: [],
        } as unknown as Order;
        const pending = computePendingOrder(
            order,
            { orderId: '1', dryRun: true, adjustOrderLineGroups: [{ orderLineGroupId: 'G1', quantity: 3 }] },
            new Map(),
        );
        expect(pending.lineGroups).toEqual([{ id: 'G1', quantity: 3 }]);
        expect(pending.lines.map(l => [l.id, l.quantity])).toEqual([
            ['L1', 1],
            ['L2', 3],
            ['L3', 6],
        ]);
        expect(pending.lines[1].charges).toEqual([]);
    });
});

describe('getSeller', () => {
    it('returns order.seller directly when present', () => {
        expect(
            getSeller({
                seller: { id: '2', name: 'Acme' },
            }),
        ).toEqual({ id: '2', name: 'Acme' });
    });

    it('returns undefined when seller is not present', () => {
        expect(getSeller({ seller: null })).toBeUndefined();
    });
});

describe('transformOrderListVariables', () => {
    it('maps seller faceted filter to sellerId in Store and Global scopes', () => {
        expect(
            transformOrderListVariables(
                {
                    options: {
                        filter: {
                            _and: [{ state: { in: ['PaymentSettled'] } }, { seller: { in: ['2'] } }],
                        },
                    },
                },
                { isSellerScope: false },
            ),
        ).toEqual({
            options: {
                filter: {
                    _and: [{ state: { in: ['PaymentSettled'] } }, { sellerId: { in: ['2'] } }],
                },
            },
        });
    });

    it('strips any persisted seller filter clause in Seller scope while preserving other filters', () => {
        expect(
            transformOrderListVariables(
                {
                    options: {
                        filter: {
                            _and: [{ state: { in: ['PaymentSettled'] } }, { seller: { in: ['2'] } }],
                        },
                    },
                },
                { isSellerScope: true },
            ),
        ).toEqual({
            options: {
                filter: {
                    _and: [{ state: { in: ['PaymentSettled'] } }],
                },
            },
        });

        expect(
            transformOrderListVariables(
                {
                    options: {
                        filter: {
                            _and: [{ seller: { in: ['2'] } }],
                        },
                    },
                },
                { isSellerScope: true },
            ),
        ).toEqual({
            options: {
                filter: undefined,
            },
        });
    });
});
