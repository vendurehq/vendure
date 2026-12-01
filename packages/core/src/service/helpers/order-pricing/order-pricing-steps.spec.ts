import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderLine } from '../../../entity/order-line/order-line.entity';

import { promotionAmountInLineBasis } from './order-pricing-steps';

describe('promotionAmountInLineBasis() (RFC OSS-1571 9b, #5947)', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    function unquotedLine(listPriceIncludesTax: boolean) {
        return new OrderLine({
            quantity: 3,
            listPrice: 1000,
            listPriceIncludesTax,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [],
        });
    }

    it('converts a gross amount to the basis of a net, unquoted line, rounded once', () => {
        const line = unquotedLine(false);
        // -1000 / 1.2 = -833.33
        expect(promotionAmountInLineBasis(line, -1000, true)).toBe(-833);
        // v3 leaves the amount of an unquoted line as the action returned it
        expect(line.getAdjustmentAmount(-1000, true)).toBe(-1000);
    });

    it('converts a net amount to the basis of a gross, unquoted line, rounded once', () => {
        const line = unquotedLine(true);
        // -12.4 * 1.2 = -14.88
        expect(promotionAmountInLineBasis(line, -12.4, false)).toBe(-15);
        expect(line.getAdjustmentAmount(-12.4, false)).toBe(-12.4);
    });

    it('rounds an amount already in the line basis', () => {
        expect(promotionAmountInLineBasis(unquotedLine(false), -1000, false)).toBe(-1000);
        expect(promotionAmountInLineBasis(unquotedLine(false), -12.4, false)).toBe(-12);
    });
});
