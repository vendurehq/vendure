import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderLinePriceResult, OrderPriceResult } from '../../../config/order/order-pricing-strategy';

import {
    cancellationIncrease,
    CancellationValue,
    cancellationValues,
    cancelOrderUnits,
} from './order-cancellation';
import { assembleOrderPriceSnapshot, validateOrderPriceSnapshot } from './order-price-snapshot';

const vat = (amount: number, taxRate = 20) => ({ description: 'VAT', taxRate, amount });

function line(overrides: Partial<OrderLinePriceResult> = {}): OrderLinePriceResult {
    return {
        orderLineId: 1,
        linePrice: 1000,
        linePriceWithTax: 1200,
        adjustments: [],
        charges: [],
        taxLines: [vat(200)],
        unitPrice: 0,
        unitPriceWithTax: 0,
        discountedUnitPrice: 0,
        discountedUnitPriceWithTax: 0,
        proratedUnitPrice: 0,
        proratedUnitPriceWithTax: 0,
        ...overrides,
    };
}

function order(lines: OrderLinePriceResult[], extra: Partial<OrderPriceResult> = {}): OrderPriceResult {
    return { lines, shippingLines: [], surcharges: [], promotions: [], status: 'final', ...extra };
}

/**
 * Cancels `quantities` units one cancellation at a time, as core does, and returns the values
 * of each cancellation and the remaining order.
 */
function cancelInSteps(start: OrderPriceResult, quantity: number, steps: number[]) {
    let current = start;
    let remaining = quantity;
    const values: CancellationValue[] = [];
    for (const k of steps) {
        const next = cancelOrderUnits(current, {
            quantities: new Map([['1', remaining]]),
            cancelled: [{ orderLineId: 1, quantity: k }],
            previousCancellations: values,
            cancelShipping: false,
        });
        const before = assembleOrderPriceSnapshot(current);
        const after = assembleOrderPriceSnapshot(next);
        expect(validateOrderPriceSnapshot(after)).toEqual([]);
        values.push(...cancellationValues(before, after, [{ orderLineId: 1, quantity: k }]));
        current = next;
        remaining -= k;
    }
    return { values, remaining: assembleOrderPriceSnapshot(current) };
}

describe('cancelOrderUnits (RFC OSS-1571, 6.4)', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it('rounds cumulatively from the paid value, so the cancellations add up to what was paid', () => {
        // 100 for 3 units. Cumulative: 100 - round(66.67) = 33, 67 - round(33.33) = 34, 33.
        const { values, remaining } = cancelInSteps(
            order([line({ linePrice: 100, linePriceWithTax: 120, taxLines: [vat(20)] })]),
            3,
            [1, 1, 1],
        );
        expect(values.map(v => v.price)).toEqual([33, 34, 33]);
        expect(values.map(v => v.priceWithTax)).toEqual([40, 40, 40]);
        expect(remaining.totalWithTax).toBe(0);
    });

    it('refunds the difference between the paid and retained quantities at a rounding tie', () => {
        // Ported from the v3 entity spec: a quote of 191.90 for 20 units, one cancelled.
        const { values, remaining } = cancelInSteps(
            order([line({ linePrice: 19190, linePriceWithTax: 19190, taxLines: [] })]),
            20,
            [1],
        );
        expect(remaining.lines[0].linePriceWithTax).toBe(18231);
        expect(values[0].priceWithTax).toBe(959);
    });

    it('scales every discount, charge and tax line, keeping I2 and I3', () => {
        const start = order([
            line({
                linePrice: 19190,
                linePriceWithTax: 23028,
                adjustments: [
                    {
                        adjustmentSource: 'PROMOTION:2',
                        type: AdjustmentType.PROMOTION,
                        description: '10% off',
                        amount: -1919,
                        amountWithTax: -2303,
                    },
                    {
                        adjustmentSource: 'PROMOTION:1',
                        type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                        description: '5 off',
                        amount: -417,
                        amountWithTax: -500,
                    },
                ],
                charges: [
                    {
                        adjustmentSource: 'DEPOSIT',
                        description: 'deposit',
                        amount: 200,
                        amountWithTax: 200,
                        taxLines: [],
                    },
                ],
                taxLines: [vat(2334, 15), vat(1037, 5)],
            }),
        ]);
        const paid = assembleOrderPriceSnapshot(start);
        expect(validateOrderPriceSnapshot(paid)).toEqual([]);
        const { values, remaining } = cancelInSteps(start, 20, [7, 6, 7]);
        expect(remaining.totalWithTax).toBe(0);
        const sumOf = (pick: (v: CancellationValue) => number) => values.reduce((t, v) => t + pick(v), 0);
        expect(sumOf(v => v.priceWithTax)).toBe(paid.lines[0].proratedLinePriceWithTax);
        expect(sumOf(v => v.price)).toBe(paid.lines[0].proratedLinePrice);
        expect(sumOf(v => v.adjustments[1].amount)).toBe(-417);
        expect(sumOf(v => v.taxLines[1].amount)).toBe(1037);
        expect(sumOf(v => v.charges[0].amount)).toBe(200);
    });

    it('does not report a negative total when a full discount is scaled', () => {
        const { remaining } = cancelInSteps(
            order([
                line({
                    linePrice: 101,
                    linePriceWithTax: 121,
                    adjustments: [
                        {
                            adjustmentSource: 'PROMOTION:2',
                            type: AdjustmentType.PROMOTION,
                            description: 'free',
                            amount: -101,
                            amountWithTax: -121,
                        },
                    ],
                    taxLines: [vat(0)],
                }),
            ]),
            20,
            [9],
        );
        expect(remaining.lines[0].discountedLinePrice).toBe(0);
        expect(remaining.lines[0].discountedLinePriceWithTax).toBe(0);
    });

    it('cancels shipping with a discount that takes it to 0', () => {
        const next = cancelOrderUnits(
            order([line()], {
                shippingLines: [
                    { shippingLineId: 1, price: 500, priceWithTax: 600, discounts: [], taxLines: [vat(100)] },
                ],
            }),
            {
                quantities: new Map([['1', 1]]),
                cancelled: [{ orderLineId: 1, quantity: 1 }],
                previousCancellations: [],
                cancelShipping: true,
            },
        );
        const snapshot = assembleOrderPriceSnapshot(next);
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
        expect(snapshot.shippingLines[0]).toMatchObject({
            price: 500,
            discountedPrice: 0,
            discountedPriceWithTax: 0,
        });
        expect(snapshot.shippingLines[0].discounts[0]).toMatchObject({
            adjustmentSource: 'CANCEL_ORDER',
            amount: -500,
            amountWithTax: -600,
        });
        expect(snapshot.totalWithTax).toBe(0);
    });

    it("keeps the strategy's own parts until the last line is cancelled", () => {
        // The owner is `source`, not `type`: an admin's `rounding` surcharge stays.
        const rounding = {
            source: 'pricing' as const,
            type: 'rounding',
            description: 'rounding',
            sku: 'DIFF',
            price: 1,
            priceWithTax: 1,
            taxLines: [],
        };
        const fee = {
            ...rounding,
            source: 'intent' as const,
            type: 'rounding',
            description: 'fee',
            sku: 'FEE',
            price: 50,
            priceWithTax: 50,
        };
        const start = order([line({ linePrice: 300, linePriceWithTax: 360, taxLines: [vat(60)] })], {
            surcharges: [rounding, fee],
        });
        const partial = cancelOrderUnits(start, {
            quantities: new Map([['1', 3]]),
            cancelled: [{ orderLineId: 1, quantity: 2 }],
            previousCancellations: [],
            cancelShipping: false,
        });
        expect(partial.surcharges.map(s => s.price)).toEqual([1, 50]);
        const full = cancelOrderUnits(partial, {
            quantities: new Map([['1', 1]]),
            cancelled: [{ orderLineId: 1, quantity: 1 }],
            previousCancellations: [],
            cancelShipping: false,
        });
        expect(full.surcharges.map(s => s.price)).toEqual([0, 50]);
    });

    it('detects a cancellation that raises a line or the order total', () => {
        const before = assembleOrderPriceSnapshot(order([line(), line({ orderLineId: 2 })]));
        const lineUp = assembleOrderPriceSnapshot(
            order([
                line({ linePrice: 0, linePriceWithTax: 0, taxLines: [vat(0)] }),
                line({ orderLineId: 2, linePrice: 1100, linePriceWithTax: 1320, taxLines: [vat(220)] }),
            ]),
        );
        expect(cancellationIncrease(before, lineUp)).toEqual({
            part: 'OrderLine:2',
            before: 1200,
            after: 1320,
        });
        const orderUp = assembleOrderPriceSnapshot(
            order([line(), line({ orderLineId: 2 })], {
                surcharges: [
                    { type: 'rounding', description: 'r', sku: 'r', price: 1, priceWithTax: 1, taxLines: [] },
                ],
            }),
        );
        expect(cancellationIncrease(before, orderUp)).toEqual({ part: 'Order', before: 2400, after: 2401 });
        expect(cancellationIncrease(before, before)).toBeUndefined();
    });
});
