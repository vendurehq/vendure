import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { largestRemainder, splitTax } from '../../../config/order/default-order-pricing-strategy';
import { OrderLinePriceResult, OrderPriceResult } from '../../../config/order/order-pricing-strategy';

import {
    assembleOrderPriceSnapshot,
    OrderPricingValidationError,
    validateOrderPriceSnapshot,
} from './order-price-snapshot';

const vat = (amount: number) => [{ description: 'VAT', taxRate: 19, amount }];

function line(overrides: Partial<OrderLinePriceResult> = {}): OrderLinePriceResult {
    return {
        orderLineId: 1,
        linePrice: 2470,
        linePriceWithTax: 2939,
        adjustments: [
            {
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.PROMOTION,
                description: '10% off',
                amount: -247,
                amountWithTax: -294,
            },
        ],
        charges: [],
        taxLines: vat(422),
        unitPrice: 1235,
        unitPriceWithTax: 1470,
        discountedUnitPrice: 1112,
        discountedUnitPriceWithTax: 1323,
        proratedUnitPrice: 1112,
        proratedUnitPriceWithTax: 1323,
        ...overrides,
    };
}

function result(overrides: Partial<OrderPriceResult> = {}): OrderPriceResult {
    return {
        lines: [line()],
        shippingLines: [
            { shippingLineId: 1, price: 500, priceWithTax: 595, discounts: [], taxLines: vat(95) },
        ],
        surcharges: [
            {
                surchargeId: 1,
                type: 'surcharge',
                description: 'fee',
                sku: 'FEE',
                price: 100,
                priceWithTax: 119,
                taxLines: vat(19),
            },
        ],
        promotions: [],
        status: 'final',
        ...overrides,
    };
}

const invariants = (r: OrderPriceResult & { orderLevelDiscounts?: any }) =>
    validateOrderPriceSnapshot(assembleOrderPriceSnapshot(r)).map(v => v.invariant);

describe('order price snapshot', () => {
    it('derives the discounted, prorated and order totals from the parts (I3, I4)', () => {
        const snapshot = assembleOrderPriceSnapshot(result());
        expect(snapshot.lines[0].discountedLinePrice).toBe(2223);
        expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(2645);
        expect(snapshot.subTotal).toBe(2223);
        expect(snapshot.surchargeTotal).toBe(100);
        expect(snapshot.total).toBe(2223 + 100 + 500);
        expect(snapshot.totalWithTax).toBe(2645 + 119 + 595);
        expect(snapshot.taxSummary).toEqual([
            { description: 'VAT', taxRate: 19, taxBase: 2823, taxTotal: 536 },
        ]);
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
    });

    it('I1: rejects an amount that is not an integer', () => {
        expect(invariants(result({ lines: [line({ unitPrice: 1234.5 })] }))).toContain('I1');
    });

    it('I2: rejects tax lines that do not add up to gross minus net', () => {
        expect(invariants(result({ lines: [line({ taxLines: vat(421) })] }))).toEqual(['I2', 'I5']);
    });

    it('I2: counts the tax lines of a line charge', () => {
        const charges = [
            {
                adjustmentSource: 'DEPOSIT',
                description: 'Deposit',
                amount: 100,
                amountWithTax: 100,
                taxLines: [{ description: 'none', taxRate: 0, amount: 0 }],
            },
        ];
        expect(invariants(result({ lines: [line({ charges })] }))).toEqual([]);
    });

    it('I3: rejects a positive adjustment', () => {
        const adjustments = [
            {
                adjustmentSource: 'X',
                type: AdjustmentType.OTHER,
                description: 'x',
                amount: 10,
                amountWithTax: 12,
            },
        ];
        expect(invariants(result({ lines: [line({ adjustments, taxLines: vat(471) })] }))).toContain('I3');
    });

    it('I4: rejects an order total that is not the sum of its parts', () => {
        const snapshot = assembleOrderPriceSnapshot(result());
        expect(validateOrderPriceSnapshot(snapshot)).toEqual([]);
        snapshot.total += 1;
        expect(validateOrderPriceSnapshot(snapshot).map(v => v.invariant)).toContain('I4');
    });

    it('I5: rejects a strategy tax summary that does not match the parts', () => {
        expect(
            invariants(
                result({ taxSummary: [{ description: 'VAT', taxRate: 19, taxBase: 2823, taxTotal: 537 }] }),
            ),
        ).toEqual(['I5']);
    });

    it('I6: rejects shares that do not add up to the order-level discount', () => {
        const share = {
            adjustmentSource: 'PROMOTION:2',
            type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            description: 'order',
            amount: -100,
            amountWithTax: -119,
        };
        const r = result({
            lines: [line({ adjustments: [share], taxLines: vat(450) })],
        });
        expect(
            invariants({ ...r, orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:2', amount: -100 }] }),
        ).toEqual([]);
        expect(
            invariants({ ...r, orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:2', amount: -150 }] }),
        ).toEqual(['I6']);
    });

    it('I7: rejects a negative prorated line and a negative order total', () => {
        const adjustments = [
            {
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.PROMOTION,
                description: 'too much',
                amount: -3000,
                amountWithTax: -3570,
            },
        ];
        const r = result({
            lines: [line({ adjustments, taxLines: vat(-101) })],
            shippingLines: [],
            surcharges: [],
        });
        expect(invariants(r)).toEqual(['I7', 'I7']);
    });

    it('OrderPricingValidationError lists the violations', () => {
        const error = new OrderPricingValidationError([
            { invariant: 'I2', part: 'OrderLine:1', message: 'x' },
        ]);
        expect(error.violations).toHaveLength(1);
        expect(error.message).toContain('I2 OrderLine:1');
    });
});

describe('largestRemainder() and splitTax()', () => {
    it('adds up to the target, including negative values', () => {
        expect(largestRemainder([1.4, 1.4, 1.2], 4)).toEqual([2, 1, 1]);
        expect(largestRemainder([-1.4, -1.4, -1.2], -4)).toEqual([-1, -2, -1]);
        expect(largestRemainder([0.5, 0.5], 1).reduce((a, b) => a + b)).toBe(1);
    });

    it('splits a tax over the tax lines by rate', () => {
        const split = splitTax(
            [
                { description: 'state', taxRate: 4 },
                { description: 'county', taxRate: 3.5 },
            ],
            75,
        );
        expect(split.map(t => t.amount)).toEqual([40, 35]);
        expect(
            splitTax(
                [
                    { description: 'a', taxRate: 5 },
                    { description: 'b', taxRate: 5 },
                ],
                7,
            ).map(t => t.amount),
        ).toEqual([4, 3]);
    });
});
