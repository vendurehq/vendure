import { beforeAll, describe, expect, it } from 'vitest';

import { setConfig } from '../../../config/config-helpers';
import { DefaultMoneyStrategy } from '../../../config/entity/default-money-strategy';

import { getLineRefundAmount } from './get-line-refund-amount';

/** Rounds half to even, as some accounting rules require */
class HalfEvenMoneyStrategy extends DefaultMoneyStrategy {
    round(value: number, quantity = 1): number {
        const scaled = value * quantity;
        const floor = Math.floor(scaled);
        const fraction = scaled - floor;
        if (Math.abs(fraction - 0.5) < 1e-9) {
            return floor % 2 === 0 ? floor : floor + 1;
        }
        return Math.round(scaled);
    }
}

function lineWithParts(parts: Array<{ priceWithTax: number; quantity: number }>) {
    return { proratedUnitPriceWithTax: 0, getRefundPriceParts: () => parts };
}

// A separate file: roundMoney() keeps the MoneyStrategy it first reads
describe('getLineRefundAmount() with a MoneyStrategy that rounds half to even', () => {
    beforeAll(async () => {
        await setConfig({ entityOptions: { moneyStrategy: new HalfEvenMoneyStrategy() } });
    });

    it('refunds k of n units, then the rest, adding up to the value of the line', () => {
        for (const [priceWithTax, quantity] of [
            [1001, 2],
            [1003, 6],
            [999, 7],
            [10, 4],
            [1, 3],
        ]) {
            const line = lineWithParts([{ priceWithTax, quantity }]);
            for (let k = 1; k < quantity; k++) {
                const first = getLineRefundAmount(line, k, 0);
                const rest = getLineRefundAmount(line, quantity - k, k);
                expect([priceWithTax, quantity, k, first + rest]).toEqual([
                    priceWithTax,
                    quantity,
                    k,
                    priceWithTax,
                ]);
            }
        }
    });

    // A cancellation of 1 of the 2 units keeps round(1001 × 1 / 2) = 500 with this strategy, so the
    // cancelled unit is worth 501, and its refund is too
    it('rounds the refunded units as a cancellation of them does', () => {
        const line = lineWithParts([{ priceWithTax: 1001, quantity: 2 }]);
        expect(getLineRefundAmount(line, 1, 0)).toBe(501);
        expect(getLineRefundAmount(line, 1, 1)).toBe(500);
    });

    it('takes the parts of earlier cancellations first', () => {
        const line = lineWithParts([
            { priceWithTax: 501, quantity: 1 },
            { priceWithTax: 1003, quantity: 2 },
        ]);
        // 1003 for 2 units keeps round(501.5) = 502 for the last unit
        expect(getLineRefundAmount(line, 2, 0)).toBe(501 + 501);
        expect(getLineRefundAmount(line, 1, 2)).toBe(502);
    });
});
