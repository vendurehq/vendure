import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { readWithFrozenPriceInputs } from '../../../common/order-pricing/frozen-price-reads';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { Customer } from '../../../entity/customer/customer.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';

import { createPricingWorkingCopy } from './order-pricing-working-copy';

const promotion = (amount: number) => ({
    adjustmentSource: 'PROMOTION:1',
    type: AdjustmentType.PROMOTION,
    description: 'off',
    amount,
});

function workingCopy() {
    return createPricingWorkingCopy(
        new Order({
            lines: [
                new OrderLine({
                    id: 1,
                    listPrice: 1000,
                    listPriceIncludesTax: false,
                    quantity: 2,
                    orderPlacedQuantity: 0,
                    adjustments: [],
                    taxLines: [{ description: 'VAT', taxRate: 20 }],
                }),
            ],
            shippingLines: [
                new ShippingLine({
                    id: 1,
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ description: 'VAT', taxRate: 20 }],
                }),
            ],
            surcharges: [],
        }),
    );
}

describe('createPricingWorkingCopy() live prices', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it('reads current values after every change to an input, also one made in place', () => {
        const copy = workingCopy();
        const [line] = copy.lines;
        expect(line.proratedLinePrice).toBe(2000);

        line.adjustments.push(promotion(-200));
        expect(line.proratedLinePrice).toBe(1800);
        line.adjustments[0].amount = -300;
        expect(line.proratedLinePrice).toBe(1700);
        expect(line.discounts.map(d => d.amount)).toEqual([-300]);
        line.quantity = 3;
        expect(line.linePrice).toBe(3000);
        line.taxLines[0].taxRate = 10;
        expect(line.linePriceWithTax).toBe(3300);
        line.listPrice = 900;
        expect(line.unitPrice).toBe(900);

        const [shippingLine] = copy.shippingLines;
        shippingLine.adjustments.push(promotion(-100));
        expect(shippingLine.discountedPrice).toBe(400);
    });

    it('while the inputs are frozen, reads each part once; afterwards it sees a change again', () => {
        const copy = workingCopy();
        const [line] = copy.lines;
        const read = readWithFrozenPriceInputs(copy, () => [line.linePrice, line.linePriceWithTax]);
        expect(read).toEqual([2000, 2400]);
        line.quantity = 1;
        expect(line.linePrice).toBe(1000);
        expect(readWithFrozenPriceInputs(copy, () => line.linePrice)).toBe(1000);
    });

    it('returns a fresh discounts list on each read', () => {
        const [line] = workingCopy().lines;
        line.adjustments.push(promotion(-200));
        const discounts = line.discounts;
        discounts[0].amount = 0;
        expect(line.discounts[0].amount).toBe(-200);
    });
});

describe('createPricingWorkingCopy() relations', () => {
    it('keeps the relations of the Order by reference', () => {
        const company = new Customer({ id: 7 });
        const contacts = [new Customer({ id: 8 }), new Customer({ id: 9 })];
        const order = new Order({ lines: [], shippingLines: [], surcharges: [] });
        (order as any).company = company;
        (order as any).contacts = contacts;
        (order as any).customFields = { company, contacts, tags: ['a'] };
        const copy = createPricingWorkingCopy(order);
        expect((copy as any).company).toBe(company);
        expect((copy as any).contacts).toBe(contacts);
        expect((copy.customFields as any).company).toBe(company);
        expect((copy.customFields as any).contacts).toBe(contacts);
        expect((copy.customFields as any).tags).not.toBe((order.customFields as any).tags);
        expect((copy.customFields as any).tags).toEqual(['a']);
    });
});
