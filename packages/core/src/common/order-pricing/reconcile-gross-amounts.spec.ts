import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { OrderLinePriceResult, OrderPriceResult } from '../../config/order/order-pricing-strategy';
import { cancelOrderUnits } from '../../service/helpers/order-pricing/order-cancellation';
import { assembleOrderPriceSnapshot } from '../../service/helpers/order-pricing/order-price-snapshot';

import { reconcileGrossAmounts } from './reconcile-gross-amounts';

/** A line priced from the rate (20%), with the ERP's tax amount `tax` for its prorated value. */
function line(input: {
    linePrice: number;
    linePriceWithTax: number;
    tax: number;
    discount?: number;
    charge?: number;
}): OrderLinePriceResult {
    return {
        orderLineId: 'L1',
        linePrice: input.linePrice,
        linePriceWithTax: input.linePriceWithTax,
        adjustments: input.discount
            ? [
                  {
                      adjustmentSource: 'PROMOTION:1',
                      type: AdjustmentType.PROMOTION,
                      description: 'item discount',
                      amount: input.discount,
                      amountWithTax: Math.round(input.discount * 1.2),
                  },
              ]
            : [],
        charges: input.charge
            ? [
                  {
                      adjustmentSource: 'erp:HM00',
                      description: 'Minimum order surcharge',
                      amount: input.charge,
                      amountWithTax: Math.round(input.charge * 1.2),
                  },
              ]
            : [],
        taxLines: [{ description: 'VAT', taxRate: 20, amount: input.tax }],
        unitPrice: 0,
        unitPriceWithTax: 0,
        discountedUnitPrice: 0,
        discountedUnitPriceWithTax: 0,
        proratedUnitPrice: 0,
        proratedUnitPriceWithTax: 0,
    };
}

function checkChain(result: OrderLinePriceResult) {
    const snapshot = assembleOrderPriceSnapshot({
        lines: [result],
        shippingLines: [],
        surcharges: [],
        promotions: [],
        status: 'final',
    });
    const l = snapshot.lines[0];
    // I2: gross minus net is the tax, to the cent.
    expect(l.proratedLinePriceWithTax - l.proratedLinePrice).toBe(sumTax(result));
    return l;
}

const sumTax = (l: OrderLinePriceResult) => l.taxLines.reduce((total, t) => total + t.amount, 0);

// Spike B (OSS-1606): the 3.9 OrderLine entity cases for absolute tax amounts (#5974), ported to
// v4. v4 has no computing getters; the gross chain is set once by reconcileGrossAmounts().
describe('reconcileGrossAmounts()', () => {
    beforeAll(() => ensureConfigLoaded());

    // 3.9: "adds the amount to a net line total instead of deriving the tax from the rate"
    it('adds the amount to a net line total', () => {
        // 3 × 10.00 net, and the ERP's tax is 6.05 where the rate gives 6.00.
        const result = reconcileGrossAmounts(line({ linePrice: 3000, linePriceWithTax: 3600, tax: 605 }), 3);
        expect(result.linePrice).toBe(3000);
        expect(result.linePriceWithTax).toBe(3605);
        expect(result.unitPriceWithTax).toBe(1202);
        expect(checkChain(result).proratedLinePriceWithTax).toBe(3605);
    });

    // 3.9: "subtracts the amount from a gross line total"
    it('subtracts the amount from a gross line total', () => {
        const result = reconcileGrossAmounts(
            line({ linePrice: 3000, linePriceWithTax: 3600, tax: 599 }),
            3,
            'gross',
        );
        expect(result.linePriceWithTax).toBe(3600);
        expect(result.linePrice).toBe(3001);
        expect(checkChain(result).proratedLinePrice).toBe(3001);
    });

    // 3.9: "converts discounts with the share of the amount". In v4 the tax is the tax of the
    // prorated value, and the discount takes its share of it by largest remainder.
    it('gives each discount its share of the amount', () => {
        // 30.00 less 3.00 is 27.00 net. The ERP's tax is 5.45 (the rate gives 5.40).
        const result = reconcileGrossAmounts(
            line({ linePrice: 3000, linePriceWithTax: 3600, tax: 545, discount: -300 }),
            3,
        );
        // 545 × 3000 / 2700 = 605.56 and 545 × -300 / 2700 = -60.56
        expect(result.linePriceWithTax).toBe(3606);
        expect(result.adjustments[0].amountWithTax).toBe(-361);
        const l = checkChain(result);
        expect(l.discountedLinePriceWithTax).toBe(3245);
        expect(result.discountedUnitPriceWithTax).toBe(1082);
    });

    it('gives a charge taxed like its line its share, and leaves a charge with its own tax', () => {
        const base = line({ linePrice: 1000, linePriceWithTax: 1200, tax: 221, charge: 100 });
        const shared = reconcileGrossAmounts(base, 1);
        // 221 × 1000 / 1100 = 200.9, 221 × 100 / 1100 = 20.1
        expect(shared.linePriceWithTax).toBe(1201);
        expect(shared.charges[0].amountWithTax).toBe(120);
        checkChain(shared);

        const own = reconcileGrossAmounts(
            {
                ...line({ linePrice: 1000, linePriceWithTax: 1200, tax: 201 }),
                charges: [
                    {
                        adjustmentSource: 'erp:DEPO',
                        description: 'Deposit',
                        amount: 100,
                        amountWithTax: 107,
                        taxLines: [{ description: 'VAT deposit', taxRate: 7, amount: 7 }],
                    },
                ],
            },
            1,
        );
        expect(own.linePriceWithTax).toBe(1201);
        expect(own.charges[0].amountWithTax).toBe(107);
        const snapshot = assembleOrderPriceSnapshot({
            lines: [own],
            shippingLines: [],
            surcharges: [],
            promotions: [],
            status: 'final',
        });
        expect(snapshot.lines[0].proratedLinePriceWithTax - snapshot.lines[0].proratedLinePrice).toBe(208);
    });

    // 3.9: "derives the other prices from the rate when the amount is on a zero total"
    it('keeps the rate-based values when the prorated value is zero', () => {
        const input = line({ linePrice: 50000, linePriceWithTax: 52500, tax: 0, discount: -50000 });
        input.adjustments[0].amountWithTax = -52500;
        const result = reconcileGrossAmounts(input, 1);
        expect(result).toBe(input);
        expect(checkChain(result).proratedLinePriceWithTax).toBe(0);
    });

    // 3.9: "refunds units of a line with a tax amount so that the refunds add up to what was paid"
    it('refunds the units of a line with an ERP tax amount for exactly what was paid', () => {
        // 3 units at 1,299.00 net with 779.41 of tax cost 4,676.41, but 3 × the unit price with
        // tax of 1,558.80 is 4,676.40.
        const paid = reconcileGrossAmounts(
            line({ linePrice: 389700, linePriceWithTax: 467640, tax: 77941 }),
            3,
        );
        let previous: OrderPriceResult = {
            lines: [paid],
            shippingLines: [],
            surcharges: [],
            promotions: [],
            status: 'final',
        };
        let quantity = 3;
        const refunds: number[] = [];
        for (let i = 0; i < 3; i++) {
            const before = assembleOrderPriceSnapshot(previous).totalWithTax;
            previous = cancelOrderUnits(previous, {
                quantities: new Map([['L1', quantity]]),
                cancelled: [{ orderLineId: 'L1', quantity: 1 }],
                previousCancellations: [],
                cancelShipping: false,
            });
            quantity--;
            refunds.push(before - assembleOrderPriceSnapshot(previous).totalWithTax);
        }
        expect(refunds.reduce((a, b) => a + b, 0)).toBe(467641);
    });
});
