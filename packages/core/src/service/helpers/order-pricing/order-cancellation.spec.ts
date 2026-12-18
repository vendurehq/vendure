import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderLinePriceResult, OrderPriceResult } from '../../../config/order/order-pricing-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import {
    cancellationIncrease,
    CancellationValue,
    cancellationValues,
    cancelOrderUnits,
    readStoredPriceResult,
    spreadRemainderDifference,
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

describe('cancelOrderUnits', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it('rounds cumulatively from the paid value, so the cancellations add up to what was paid', () => {
        // 100 for 3 units. Cumulative: 100 - round(66.67) = 33, 67 - round(33.5) = 33, 34.
        const { values, remaining } = cancelInSteps(
            order([line({ linePrice: 100, linePriceWithTax: 120, taxLines: [vat(20)] })]),
            3,
            [1, 1, 1],
        );
        expect(values.map(v => v.price)).toEqual([33, 33, 34]);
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
        const rounding = {
            surchargeId: 10,
            type: 'rounding',
            description: 'rounding',
            sku: 'DIFF',
            price: 1,
            priceWithTax: 1,
            taxLines: [],
        };
        const fee = {
            ...rounding,
            surchargeId: 11,
            type: 'fee',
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
            cancelShipping: false,
            strategySurchargeIds: [10],
        });
        expect(partial.surcharges.map(s => s.price)).toEqual([1, 50]);
        const full = cancelOrderUnits(partial, {
            quantities: new Map([['1', 1]]),
            cancelled: [{ orderLineId: 1, quantity: 1 }],
            cancelShipping: false,
            strategySurchargeIds: [10],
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
            orderLineId: 2,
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
        expect(cancellationIncrease(before, orderUp)).toEqual({
            orderLineId: null,
            before: 2400,
            after: 2401,
        });
        expect(cancellationIncrease(before, before)).toBeUndefined();
    });
    it('takes what is left with the last cancellation of a line', () => {
        // 1000 for 7 units, cancelled 3, 3, 1: round(1000 * 4 / 7) = 571, round(1000 * 1 / 7) = 143
        const { values, remaining } = cancelInSteps(
            order([line({ linePrice: 1000, linePriceWithTax: 1000, taxLines: [] })]),
            7,
            [3, 3, 1],
        );
        expect(values.map(v => v.price)).toEqual([429, 428, 143]);
        expect(values.reduce((t, v) => t + v.price, 0)).toBe(1000);
        expect(remaining.lines[0].linePrice).toBe(0);
    });

    it('keeps the tax lines adding up to gross - net after each cancellation', () => {
        const { values } = cancelInSteps(
            order([line({ linePrice: 999, linePriceWithTax: 1149, taxLines: [vat(100, 10), vat(50, 5)] })]),
            7,
            [2, 2, 3],
        );
        for (const value of values) {
            const tax = value.taxLines.reduce((t, taxLine) => t + taxLine.amount, 0);
            expect(tax).toBe(value.priceWithTax - value.price);
        }
        expect(values.reduce((t, v) => t + v.taxLines[0].amount, 0)).toBe(100);
        expect(values.reduce((t, v) => t + v.taxLines[1].amount, 0)).toBe(50);
    });

    it('scales a line from its stored value, so a repricing since an earlier cancellation counts', () => {
        // The line was repriced after an earlier cancellation: 5 units are now worth 100
        const repriced = order([line({ linePrice: 100, linePriceWithTax: 100, taxLines: [] })]);
        const next = cancelOrderUnits(repriced, {
            quantities: new Map([['1', 5]]),
            cancelled: [{ orderLineId: 1, quantity: 1 }],
            cancelShipping: false,
        });
        const before = assembleOrderPriceSnapshot(repriced);
        const after = assembleOrderPriceSnapshot(next);
        expect(cancellationValues(before, after, [{ orderLineId: 1, quantity: 1 }])[0].price).toBe(20);
        expect(cancellationIncrease(before, after)).toBeUndefined();
    });

    it('leaves the lines that are not cancelled untouched', () => {
        const start = order([line(), line({ orderLineId: 2 })]);
        const next = cancelOrderUnits(start, {
            quantities: new Map([
                ['1', 2],
                ['2', 2],
            ]),
            cancelled: [{ orderLineId: 1, quantity: 1 }],
            cancelShipping: false,
        });
        expect(next.lines[1]).toBe(start.lines[1]);
        expect(next.lines[0].linePrice).toBe(500);
    });

    it('reads the adjustments of a line without units as 0, so they stay stored but count nothing', () => {
        const fullyCancelled = new OrderLine({
            id: 1,
            quantity: 0,
            linePrice: 0,
            linePriceWithTax: 0,
            unitPrice: 100,
            unitPriceWithTax: 120,
            discountedUnitPrice: 90,
            discountedUnitPriceWithTax: 108,
            proratedUnitPrice: 90,
            proratedUnitPriceWithTax: 108,
            adjustments: [
                {
                    adjustmentSource: 'PROMOTION:1',
                    type: AdjustmentType.PROMOTION,
                    description: '10% off',
                    amount: -100,
                    amountWithTax: -120,
                    data: {},
                },
            ] as any,
            charges: [],
            taxLines: [],
        });
        const stored = readStoredPriceResult(
            new Order({ lines: [fullyCancelled], shippingLines: [], surcharges: [], promotions: [] }),
        );
        expect(stored.lines[0].adjustments).toEqual([
            expect.objectContaining({ adjustmentSource: 'PROMOTION:1', amount: 0, amountWithTax: 0 }),
        ]);
        expect(validateOrderPriceSnapshot(assembleOrderPriceSnapshot(stored))).toEqual([]);
        expect(fullyCancelled.adjustments[0].amount).toBe(-100);
    });
    it('cancels a line without tax lines that has a taxed charge', () => {
        const start = order([
            line({
                linePrice: 100,
                linePriceWithTax: 100,
                taxLines: [],
                charges: [
                    {
                        adjustmentSource: 'DEPOSIT',
                        description: 'deposit',
                        amount: 33,
                        amountWithTax: 40,
                        taxLines: [vat(7)],
                    },
                ],
            }),
        ]);
        const next = cancelOrderUnits(start, {
            quantities: new Map([['1', 3]]),
            cancelled: [{ orderLineId: 1, quantity: 2 }],
            cancelShipping: false,
        });
        const snapshot = assembleOrderPriceSnapshot(next);
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
        const charge = next.lines[0].charges[0];
        expect(charge.taxLines?.[0].amount).toBe(charge.amountWithTax - charge.amount);
    });
    it('scales the tax base of a tax line with its amount', () => {
        const start = order([
            line({
                linePrice: 300,
                linePriceWithTax: 360,
                taxLines: [{ description: 'VAT', taxRate: 20, amount: 60, taxBase: 300 }],
            }),
        ]);
        const next = cancelOrderUnits(start, {
            quantities: new Map([['1', 3]]),
            cancelled: [{ orderLineId: 1, quantity: 2 }],
            cancelShipping: false,
        });
        expect(next.lines[0].taxLines[0]).toMatchObject({ amount: 20, taxBase: 100 });
        const values = cancellationValues(
            assembleOrderPriceSnapshot(start),
            assembleOrderPriceSnapshot(next),
            [{ orderLineId: 1, quantity: 2 }],
        );
        expect(values[0].taxLines[0]).toMatchObject({ amount: 40, taxBase: 200 });
    });
});

describe('spreadRemainderDifference', () => {
    it('gives a cent to the largest remainder, or to the largest share when no tax line has a remainder', () => {
        expect(spreadRemainderDifference([3, 7, 0], [0, 0, 50], 1)).toEqual([3, 8, 0]);
        expect(spreadRemainderDifference([0, 0, 0], [10, 50, 20], 1)).toEqual([0, 1, 0]);
    });

    it('takes a cent off a remainder that can lose it, so no tax line falls below its shares', () => {
        expect(spreadRemainderDifference([0, 1, 0], [50, 0, 20], -1)).toEqual([0, 0, 0]);
        expect(spreadRemainderDifference([1, 1, 0], [0, 0, 20], -2)).toEqual([0, 0, 0]);
    });
});
