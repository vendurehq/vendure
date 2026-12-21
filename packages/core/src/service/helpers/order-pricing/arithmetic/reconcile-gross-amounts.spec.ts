import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../../config/config-helpers';
import type { OrderLinePriceResult } from '../../../../config/order/order-pricing-strategy';
import type { PricedAdjustment, PricedCharge, PricedTaxLine } from '../order-price-snapshot-types';

import { reconcileGrossAmounts } from './reconcile-gross-amounts';

const erpTax = (amount: number, taxRate = 20): PricedTaxLine => ({
    description: 'VAT',
    taxRate,
    amount,
});

function adjustment(
    type: AdjustmentType,
    amount: number,
    amountWithTax: number,
    source = `${type}:1`,
): PricedAdjustment {
    return { adjustmentSource: source, type, description: source, amount, amountWithTax };
}

function charge(adjustmentSource: string, amount: number, amountWithTax: number): PricedCharge {
    return { adjustmentSource, description: adjustmentSource, amount, amountWithTax };
}

function line(input: Partial<OrderLinePriceResult>): OrderLinePriceResult {
    return {
        orderLineId: 'T_1',
        linePrice: 0,
        linePriceWithTax: 0,
        adjustments: [],
        charges: [],
        taxLines: [],
        unitPrice: 0,
        unitPriceWithTax: 0,
        discountedUnitPrice: 0,
        discountedUnitPriceWithTax: 0,
        proratedUnitPrice: 0,
        proratedUnitPriceWithTax: 0,
        ...input,
    };
}

function prorated(result: OrderLinePriceResult) {
    const parts = [
        { amount: result.linePrice, amountWithTax: result.linePriceWithTax },
        ...result.adjustments,
        ...result.charges,
    ];
    return {
        net: parts.reduce((total, p) => total + p.amount, 0),
        gross: parts.reduce((total, p) => total + p.amountWithTax, 0),
    };
}

const taxOf = (result: OrderLinePriceResult) => result.taxLines.reduce((total, t) => total + t.amount, 0);

describe('reconcileGrossAmounts()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    // A net line of 4 units: 1000, a 100 item discount and a 50 order discount share, at 20%.
    const netLine = line({
        linePrice: 1000,
        linePriceWithTax: 1200,
        adjustments: [
            adjustment(AdjustmentType.PROMOTION, -100, -120),
            adjustment(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -50, -60),
        ],
        taxLines: [erpTax(170)],
        unitPrice: 250,
        unitPriceWithTax: 300,
        discountedUnitPrice: 225,
        discountedUnitPriceWithTax: 270,
        proratedUnitPrice: 213,
        proratedUnitPriceWithTax: 255,
    });

    it('keeps the net amounts and spreads the tax over the price and each adjustment', () => {
        const result = reconcileGrossAmounts(netLine, [erpTax(171)], { quantity: 4, basis: 'net' });

        expect(result.linePrice).toBe(1000);
        expect(result.linePriceWithTax).toBe(1201);
        expect(result.adjustments.map(a => [a.amount, a.amountWithTax])).toEqual([
            [-100, -120],
            [-50, -60],
        ]);
        expect(prorated(result)).toEqual({ net: 850, gross: 1021 });
        expect(result.taxLines).toEqual([erpTax(171)]);
    });

    it('sets the gross unit prices again from the line totals, and keeps the net ones', () => {
        const result = reconcileGrossAmounts(netLine, [erpTax(171)], { quantity: 4, basis: 'net' });

        expect(result.unitPrice).toBe(250);
        expect(result.unitPriceWithTax).toBe(300);
        expect(result.discountedUnitPrice).toBe(225);
        expect(result.discountedUnitPriceWithTax).toBe(270);
        expect(result.proratedUnitPrice).toBe(213);
        expect(result.proratedUnitPriceWithTax).toBe(256);
    });

    it('keeps the gross amounts of a gross line and moves its net amounts', () => {
        const grossLine = line({
            ...netLine,
            proratedUnitPriceWithTax: 255,
        });
        const result = reconcileGrossAmounts(grossLine, [erpTax(171)], { quantity: 4, basis: 'gross' });

        expect(result.linePriceWithTax).toBe(1200);
        expect(result.linePrice).toBe(999);
        expect(result.adjustments.map(a => [a.amount, a.amountWithTax])).toEqual([
            [-100, -120],
            [-50, -60],
        ]);
        expect(prorated(result)).toEqual({ net: 849, gross: 1020 });
        expect(result.unitPriceWithTax).toBe(300);
        expect(result.unitPrice).toBe(250);
        expect(result.discountedUnitPrice).toBe(225);
        expect(result.proratedUnitPrice).toBe(212);
    });

    it('puts the whole tax on the line price of a line without adjustments', () => {
        const result = reconcileGrossAmounts(
            line({ linePrice: 999, linePriceWithTax: 1199, unitPrice: 333, unitPriceWithTax: 400 }),
            [erpTax(201)],
            { quantity: 3, basis: 'net' },
        );

        expect(result.linePrice).toBe(999);
        expect(result.linePriceWithTax).toBe(1200);
        expect(result.unitPriceWithTax).toBe(400);
    });

    it('splits the tax between several tax lines as given', () => {
        const taxLines = [erpTax(150, 15), erpTax(21, 5)];
        const result = reconcileGrossAmounts(netLine, taxLines, { quantity: 4, basis: 'net' });

        expect(prorated(result).gross - prorated(result).net).toBe(171);
        expect(result.taxLines).toEqual(taxLines);
    });

    it('keeps the rate tax on the earlier levels of a line discounted to zero', () => {
        const zeroLine = line({
            linePrice: 1000,
            linePriceWithTax: 1200,
            adjustments: [adjustment(AdjustmentType.PROMOTION, -1000, -1200)],
            unitPrice: 1000,
            unitPriceWithTax: 1200,
        });
        const result = reconcileGrossAmounts(zeroLine, [erpTax(0)], { quantity: 1, basis: 'net' });

        expect(result.linePriceWithTax).toBe(1200);
        expect(result.adjustments[0].amountWithTax).toBe(-1200);
        expect(prorated(result)).toEqual({ net: 0, gross: 0 });
    });

    it('spreads the tax over a charge that is taxed like its line', () => {
        const withDeposit = line({
            linePrice: 1000,
            linePriceWithTax: 1200,
            charges: [charge('deposit', 100, 120)],
        });
        const result = reconcileGrossAmounts(withDeposit, [erpTax(230)], { quantity: 1, basis: 'net' });

        expect(result.linePriceWithTax).toBe(1209);
        expect(result.charges).toEqual([charge('deposit', 100, 121)]);
        expect(prorated(result)).toEqual({ net: 1100, gross: 1330 });
    });

    it('gives a charge with its own tax lines their tax and leaves it out of the spread', () => {
        const withFee = line({
            linePrice: 1000,
            linePriceWithTax: 1200,
            charges: [charge('fee', 100, 100)],
            unitPrice: 1000,
            unitPriceWithTax: 1200,
            discountedUnitPrice: 1000,
            discountedUnitPriceWithTax: 1200,
            proratedUnitPrice: 1100,
            proratedUnitPriceWithTax: 1100,
        });
        const feeTax = erpTax(7, 7);
        const result = reconcileGrossAmounts(withFee, [erpTax(200)], {
            quantity: 1,
            basis: 'net',
            charges: [{ adjustmentSource: 'fee', taxLines: [feeTax] }],
        });

        expect(result.linePriceWithTax).toBe(1200);
        expect(result.charges).toEqual([{ ...charge('fee', 100, 107), taxLines: [feeTax] }]);
        expect(result.taxLines).toEqual([erpTax(200)]);
        expect(prorated(result)).toEqual({ net: 1100, gross: 1307 });
        expect(taxOf(result) + 7).toBe(prorated(result).gross - prorated(result).net);
        // OSS-1825: the prorated unit prices include the charge, and its own tax.
        expect(result.discountedUnitPriceWithTax).toBe(1200);
        expect(result.proratedUnitPriceWithTax).toBe(1307);
    });

    it('throws for charge tax lines whose charge is not on the line', () => {
        expect(() =>
            reconcileGrossAmounts(netLine, [erpTax(171)], {
                quantity: 4,
                basis: 'net',
                charges: [{ adjustmentSource: 'fee', taxLines: [erpTax(7, 7)] }],
            }),
        ).toThrow(/charge fee is not on OrderLine T_1/);
    });

    it('throws for a charge whose tax lines are listed twice', () => {
        const withFee = line({ ...netLine, charges: [charge('fee', 100, 100)] });
        const fee = { adjustmentSource: 'fee', taxLines: [erpTax(7, 7)] };
        expect(() =>
            reconcileGrossAmounts(withFee, [erpTax(171)], { quantity: 4, basis: 'net', charges: [fee, fee] }),
        ).toThrow(/a charge of OrderLine T_1 has tax lines more than once/);
    });

    it('keeps the gross of a gross line charge with its own tax lines', () => {
        const withFee = line({
            linePrice: 1000,
            linePriceWithTax: 1200,
            charges: [charge('fee', 107, 107)],
        });
        const feeTax = erpTax(7, 7);
        const result = reconcileGrossAmounts(withFee, [erpTax(200)], {
            quantity: 1,
            basis: 'gross',
            charges: [{ adjustmentSource: 'fee', taxLines: [feeTax] }],
        });

        expect(result.charges).toEqual([{ ...charge('fee', 100, 107), taxLines: [feeTax] }]);
        expect(prorated(result)).toEqual({ net: 1100, gross: 1307 });
    });

    it('leaves the unit prices of a line without quantity unchanged', () => {
        const result = reconcileGrossAmounts(netLine, [erpTax(171)], { quantity: 0, basis: 'net' });

        expect(result.unitPriceWithTax).toBe(300);
        expect(result.proratedUnitPriceWithTax).toBe(255);
    });

    it('keeps the source, type, description and data of each adjustment', () => {
        const withData = line({
            ...netLine,
            adjustments: [{ ...adjustment(AdjustmentType.PROMOTION, -100, -120), data: { code: 'X' } }],
        });
        const result = reconcileGrossAmounts(withData, [erpTax(181)], { quantity: 4, basis: 'net' });

        expect(result.adjustments[0]).toMatchObject({
            adjustmentSource: 'PROMOTION:1',
            type: AdjustmentType.PROMOTION,
            description: 'PROMOTION:1',
            data: { code: 'X' },
        });
    });
});
