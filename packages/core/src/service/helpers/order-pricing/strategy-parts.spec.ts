import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';

import { PricedAdjustment, PricedCharge, PricedTaxLine } from './order-price-snapshot-types';
import {
    addStrategyPartsToUnitPrices,
    markStrategyDiscounts,
    markStrategyParts,
    ownedParts,
    removeStrategyParts,
    rescaledStrategyPartUnitPrices,
    strategyPartViolations,
    withoutStrategyParts,
} from './strategy-parts';

const vat = (description: string, amount: number): PricedTaxLine => ({ description, taxRate: 10, amount });
const deposit: PricedCharge = {
    adjustmentSource: 'DEPOSIT',
    description: 'Deposit',
    amount: 500,
    amountWithTax: 550,
};
const loyalty: PricedAdjustment = {
    adjustmentSource: 'LOYALTY',
    type: AdjustmentType.OTHER,
    description: 'Loyalty',
    amount: -100,
    amountWithTax: -110,
};
const promotion: PricedAdjustment = {
    ...loyalty,
    adjustmentSource: 'PROMOTION:1',
    type: AdjustmentType.PROMOTION,
};
const pricing = <T>(part: T): T => ({ ...part, source: 'PRICING' as const });

beforeAll(async () => {
    await ensureConfigLoaded();
});

describe('markStrategyParts()', () => {
    it('marks the parts that the line did not own and the strategy did not keep, and no promotion', () => {
        const lines = [
            {
                orderLineId: 1,
                adjustments: [promotion, loyalty, { ...loyalty, adjustmentSource: 'erp:HB00' }],
                charges: [
                    deposit,
                    pricing({ ...deposit, adjustmentSource: 'erp:DEPO', keep: true as const }),
                ],
            },
        ];
        const before = ownedParts({ adjustments: [{ ...loyalty, adjustmentSource: 'erp:HB00' }] });
        const [line] = markStrategyParts(lines, () => before);
        expect(line.adjustments.map(a => [a.adjustmentSource, a.source])).toEqual([
            ['PROMOTION:1', undefined],
            ['LOYALTY', 'PRICING'],
            ['erp:HB00', undefined],
        ]);
        expect(line.charges.map(c => [c.adjustmentSource, c.source])).toEqual([
            ['DEPOSIT', 'PRICING'],
            ['erp:DEPO', undefined],
        ]);
        expect(line.charges.map(c => c.keep)).toEqual([undefined, true]);
    });

    it('marks the discounts that a shipping line did not own', () => {
        const [shippingLine] = markStrategyDiscounts(
            [{ shippingLineId: 1, discounts: [loyalty, { ...loyalty, adjustmentSource: 'CANCEL_ORDER' }] }],
            () => ownedParts({ adjustments: [{ ...loyalty, adjustmentSource: 'CANCEL_ORDER' }] }),
        );
        expect(shippingLine.discounts.map(d => d.source)).toEqual(['PRICING', undefined]);
    });
});

describe('strategyPartViolations()', () => {
    const check = (adjustments: PricedAdjustment[], charges: PricedCharge[]) =>
        strategyPartViolations({
            lines: [{ orderLineId: 1, adjustments, charges, taxLines: [vat('A', 100), vat('B', 100)] }],
            shippingLines: [],
        }).map(v => v.message);

    it('accepts parts with their share of the line tax', () => {
        expect(
            check(
                [pricing({ ...loyalty, lineTaxLines: [vat('B', -10)] })],
                [pricing({ ...deposit, lineTaxLines: [vat('A', 30), vat('B', 20)] })],
            ),
        ).toEqual([]);
    });

    it('rejects a part taxed like its line without a matching share', () => {
        expect(
            check(
                [pricing(loyalty)],
                [
                    pricing({ ...deposit, lineTaxLines: [vat('A', 40)] }),
                    pricing({ ...deposit, adjustmentSource: 'ECO', lineTaxLines: [vat('C', 50)] }),
                ],
            ),
        ).toEqual([
            'LOYALTY: its tax of -10 is in the tax lines of its line, so it must give it in lineTaxLines',
            'DEPOSIT: its lineTaxLines add up to 40, not to its tax of 50',
            "ECO: its lineTaxLines name C at 10%, which isn't a tax line of its line",
        ]);
    });

    it('rejects a part twice on a line', () => {
        expect(check([loyalty, loyalty, promotion, promotion], [deposit, deposit])).toEqual([
            'charge DEPOSIT is on the line more than once',
            'adjustment OTHER:LOYALTY is on the line more than once',
        ]);
    });
});

describe('removeStrategyParts()', () => {
    it("takes the parts off a line, and each part's share off its own tax line", () => {
        const line = {
            adjustments: [promotion, pricing({ ...loyalty, lineTaxLines: [vat('B', -10)] })],
            charges: [pricing({ ...deposit, lineTaxLines: [vat('A', 50)] })],
            taxLines: [vat('A', 150), vat('B', 90)],
        };
        expect(removeStrategyParts(line)).toEqual({ net: 400, gross: 440 });
        expect(line.adjustments).toEqual([promotion]);
        expect(line.charges).toEqual([]);
        expect(line.taxLines.map(t => t.amount)).toEqual([100, 100]);
    });

    it('leaves tax lines without amounts alone', () => {
        const line = {
            charges: [pricing({ ...deposit, lineTaxLines: [vat('A', 50)] })],
            taxLines: [{ description: 'A', taxRate: 10 }],
        };
        removeStrategyParts(line);
        expect(line.taxLines).toEqual([{ description: 'A', taxRate: 10 }]);
    });

    it('throws when a tax line would go negative', () => {
        const line = {
            charges: [pricing({ ...deposit, lineTaxLines: [vat('A', 50)] })],
            taxLines: [vat('A', 40)],
        };
        expect(() => removeStrategyParts(line)).toThrow(/leaves its tax line A at -10/);
    });
});

describe('withoutStrategyParts()', () => {
    // One unit of 1000 with a promotion of -300, and a deposit of 100 that the strategy added: the
    // stored prorated unit price of 800 includes the deposit.
    const result = {
        linePrice: 1000,
        linePriceWithTax: 1100,
        adjustments: [{ ...promotion, amount: -300, amountWithTax: -330 }],
        charges: [pricing({ ...deposit, amount: 100, amountWithTax: 110, lineTaxLines: [vat('A', 10)] })],
        taxLines: [vat('A', 80)],
        proratedUnitPrice: 800,
        proratedUnitPriceWithTax: 880,
    };

    it('takes the parts and their per-unit value off a stored line result', () => {
        expect(withoutStrategyParts(result, 1)).toEqual({
            ...result,
            charges: [],
            taxLines: [vat('A', 70)],
            proratedUnitPrice: 700,
            proratedUnitPriceWithTax: 770,
        });
    });

    it('is the inverse of addStrategyPartsToUnitPrices()', () => {
        const kept = withoutStrategyParts(
            { ...result, proratedUnitPrice: 433, proratedUnitPriceWithTax: 477 },
            3,
        );
        const [again] = addStrategyPartsToUnitPrices(
            [{ ...kept, orderLineId: 1, charges: result.charges }],
            () => 3,
        );
        expect([kept.proratedUnitPrice, again.proratedUnitPrice]).toEqual([400, 433]);
        expect([kept.proratedUnitPriceWithTax, again.proratedUnitPriceWithTax]).toEqual([440, 477]);
    });

    it('returns a result without strategy parts as it is', () => {
        const plain = { ...result, charges: [deposit] };
        expect(withoutStrategyParts(plain, 1)).toBe(plain);
    });
});

describe('rescaledStrategyPartUnitPrices()', () => {
    it('swaps the per-unit value of the parts for that of the scaled parts', () => {
        // A deposit of 400 on 3 units (133 per unit), scaled to 267 on 2 units (134 per unit)
        const line = {
            adjustments: [promotion],
            charges: [pricing({ ...deposit, amount: 400, amountWithTax: 400 })],
            proratedUnitPrice: 1133,
            proratedUnitPriceWithTax: 1233,
        };
        const scaled = {
            adjustments: [promotion],
            charges: [pricing({ ...deposit, amount: 267, amountWithTax: 267 })],
        };
        const unitPrices = rescaledStrategyPartUnitPrices(line, 3, scaled, 2);
        expect(unitPrices).toEqual({ proratedUnitPrice: 1134, proratedUnitPriceWithTax: 1234 });
        expect(withoutStrategyParts({ ...scaled, taxLines: [], ...unitPrices }, 2).proratedUnitPrice).toBe(
            1000,
        );
    });
});
