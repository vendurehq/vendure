import { beforeAll, describe, expect, it } from 'vitest';

import { setConfig } from '../../../../config/config-helpers';
import { DefaultMoneyStrategy } from '../../../../config/entity/default-money-strategy';

import { scaleToUnits } from './scale-to-units';

class HalfEvenMoneyStrategy extends DefaultMoneyStrategy {
    round(value: number, quantity = 1): number {
        const scaled = value * quantity;
        const floor = Math.floor(scaled);
        if (scaled - floor === 0.5) {
            return floor % 2 === 0 ? floor : floor + 1;
        }
        return Math.round(scaled);
    }
}

// A separate file: roundMoney() keeps the MoneyStrategy it first reads
describe('scaleToUnits() with a MoneyStrategy that rounds half to even', () => {
    beforeAll(async () => {
        await setConfig({ entityOptions: { moneyStrategy: new HalfEvenMoneyStrategy() } });
    });

    it('carries nothing for no units and the whole value for all of them', () => {
        expect(scaleToUnits(1001, 0, 3)).toBe(0);
        expect(scaleToUnits(1001, 3, 3)).toBe(1001);
        expect(scaleToUnits(1001, 1, 3)).toBe(334);
        expect(scaleToUnits(1001, 1, 2)).toBe(500);
    });

    // 3000000000000009 × 7 is beyond Number.MAX_SAFE_INTEGER. The exact part is
    // 2100000000000006.3, which the product of two floats would make ...007.
    it('scales a value whose product with the units is beyond the safe integers exactly', () => {
        expect(scaleToUnits(3_000_000_000_000_009, 7, 10)).toBe(2_100_000_000_000_006);
        expect(scaleToUnits(-3_000_000_000_000_009, 7, 10)).toBe(-2_100_000_000_000_006);
    });

    it('rounds an exact half beyond the safe integers with the MoneyStrategy', () => {
        // 2325000000000000.75, then the halves 2325000000000001.5 and 2325000000000004.5
        expect(scaleToUnits(3_100_000_000_000_001, 3, 4)).toBe(2_325_000_000_000_001);
        expect(scaleToUnits(3_100_000_000_000_002, 3, 4)).toBe(2_325_000_000_000_002);
        expect(scaleToUnits(3_100_000_000_000_006, 3, 4)).toBe(2_325_000_000_000_004);
        expect(scaleToUnits(-3_100_000_000_000_006, 3, 4)).toBe(-2_325_000_000_000_004);
    });
});
