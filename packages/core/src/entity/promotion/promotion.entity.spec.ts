import { beforeAll, describe, expect, it } from 'vitest';

import { setConfig } from '../../config/config-helpers';
import { DefaultMoneyStrategy } from '../../config/entity/default-money-strategy';
import { freeShipping } from '../../config/promotion/actions/free-shipping-action';
import { orderFixedDiscount } from '../../config/promotion/actions/order-fixed-discount-action';
import { productsPercentageDiscount } from '../../config/promotion/actions/product-percentage-discount-action';
import { minimumOrderAmount } from '../../config/promotion/conditions/min-order-amount-condition';
import { quotedLineAdjustmentAmount } from '../../service/helpers/order-pricing/order-pricing-steps';
import { createRequestContext } from '../../testing/order-test-utils';
import { OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { ShippingLine } from '../shipping-line/shipping-line.entity';

import { Promotion } from './promotion.entity';

/** Rounds each unit before multiplying, the strictest case for a quoted line. */
class RoundPerUnitMoneyStrategy extends DefaultMoneyStrategy {
    round(value: number, quantity = 1): number {
        return Math.round(value) * quantity;
    }
}

describe('Promotion', () => {
    beforeAll(async () => {
        await setConfig({ entityOptions: { moneyStrategy: new RoundPerUnitMoneyStrategy() } });
    });

    async function discountQuotedLine(
        discount: number,
        quote: { price: number; quantity: number; taxRate: number; pricesIncludeTax: boolean },
    ) {
        const promotion = new Promotion({
            id: 1,
            name: `${discount}% off`,
            actions: [
                {
                    code: productsPercentageDiscount.code,
                    args: [
                        { name: 'discount', value: String(discount) },
                        { name: 'productVariantIds', value: JSON.stringify([1]) },
                    ],
                },
            ],
            promotionActions: [productsPercentageDiscount],
        });
        const orderLine = new OrderLine({
            productVariant: new ProductVariant({ id: 1 }),
            quotedLinePrice: quote.price,
            quotedQuantity: quote.quantity,
            quantity: quote.quantity,
            listPrice: Math.round(quote.price / quote.quantity),
            listPriceIncludesTax: true,
            taxLines: [{ description: 'VAT', taxRate: quote.taxRate }],
            adjustments: [],
        });
        const ctx = createRequestContext({ pricesIncludeTax: quote.pricesIncludeTax });
        const adjustment = await promotion.apply(ctx, { orderLine });
        return quotedLineAdjustmentAmount(orderLine, adjustment?.amount ?? 0, quote.pricesIncludeTax);
    }

    it('rounds an item discount on a quoted line on the line total', async () => {
        const quote = { price: 2470, quantity: 20, taxRate: 0, pricesIncludeTax: true };
        expect(await discountQuotedLine(100, quote)).toBe(-2470);
        expect(await discountQuotedLine(10, quote)).toBe(-247);
    });

    it('rounds an item discount on a quoted line after the tax basis conversion', async () => {
        const quote = { price: 99, quantity: 1, taxRate: 20, pricesIncludeTax: false };
        expect(await discountQuotedLine(100, quote)).toBe(-99);
    });

    describe('owned by a Seller', () => {
        const ACME = 7;

        function line(id: number, sellerId: number | null, listPrice: number, quantity: number) {
            return new OrderLine({
                id,
                sellerId,
                productVariant: new ProductVariant({ id }),
                quantity,
                listPrice,
                listPriceIncludesTax: false,
                taxLines: [],
                adjustments: [],
                shippingLineId: sellerId == null ? 100 : 200 + sellerId,
            });
        }

        function order(lines: OrderLine[]) {
            const shippingLineIds = [...new Set(lines.map(l => l.shippingLineId))];
            return new Order({
                lines,
                couponCodes: [],
                shippingLines: shippingLineIds.map(
                    id =>
                        new ShippingLine({
                            id,
                            listPrice: 500,
                            price: 500,
                            listPriceIncludesTax: false,
                            adjustments: [],
                            taxLines: [],
                        }),
                ),
                surcharges: [],
                subTotal: lines.reduce((sum, l) => sum + l.listPrice * l.quantity, 0),
            });
        }

        // Acme's "10 off over 50": a minimum of 5000 and a fixed order discount of 1000
        function acmePromotion(ownerSellerId: number | null = ACME) {
            return new Promotion({
                id: 2,
                name: 'Acme 10 off over 50',
                ownerSellerId,
                ownerStoreId: ownerSellerId == null ? 1 : null,
                conditions: [
                    {
                        code: minimumOrderAmount.code,
                        args: [
                            { name: 'amount', value: '5000' },
                            { name: 'taxInclusive', value: 'false' },
                        ],
                    },
                ],
                actions: [{ code: orderFixedDiscount.code, args: [{ name: 'discount', value: '1000' }] }],
                promotionConditions: [minimumOrderAmount],
                promotionActions: [orderFixedDiscount, freeShipping],
            });
        }

        const ctx = createRequestContext({ pricesIncludeTax: false });

        it("tests only the Seller's lines", async () => {
            // 2700 of Acme's and 3000 of the shop's: over 50 in all, but not for Acme
            const mixed = order([line(1, ACME, 2700, 1), line(2, null, 3000, 1)]);
            expect(await acmePromotion().test(ctx, mixed)).toBe(false);
            expect(await acmePromotion(null).test(ctx, mixed)).toBeTruthy();
            // 5400 of Acme's
            const overFifty = order([line(1, ACME, 2700, 2), line(2, null, 3000, 1)]);
            expect(await acmePromotion().test(ctx, overFifty)).toBeTruthy();
        });

        it('needs a line of the Seller, even when it has no condition', async () => {
            const promotion = acmePromotion();
            promotion.conditions = [];
            expect(await promotion.test(ctx, order([line(2, null, 3000, 1)]))).toBe(false);
            expect(await promotion.test(ctx, order([line(1, ACME, 100, 1)]))).toBeTruthy();
        });

        it("gives the order action a view of the Seller's lines, and records the Seller as the funder", async () => {
            const promotion = acmePromotion();
            promotion.actions = [
                { code: orderFixedDiscount.code, args: [{ name: 'discount', value: '99999' }] },
            ];
            const mixed = order([line(1, ACME, 2700, 2), line(2, null, 3000, 1)]);
            const adjustment = await promotion.apply(ctx, { order: mixed });
            // Capped at Acme's own subtotal, not the Order's
            expect(adjustment?.amount).toBe(-5400);
            expect(adjustment?.funder).toEqual({ kind: 'SELLER', sellerId: ACME });
            const view = promotion.viewOfOrder(mixed);
            expect(view.lines).toEqual([mixed.lines[0]]);
            expect(view.lines[0]).toBe(mixed.lines[0]);
            expect(view.subTotal).toBe(5400);
            expect(view.shippingLines.map(s => s.id)).toEqual([200 + ACME]);
            // The Order itself is unchanged
            expect(mixed.lines.length).toBe(2);
        });

        it("a Store's Promotion sees the whole Order and records the Store as the funder", async () => {
            const promotion = acmePromotion(null);
            const mixed = order([line(1, ACME, 2700, 2), line(2, null, 3000, 1)]);
            expect(promotion.viewOfOrder(mixed)).toBe(mixed);
            const adjustment = await promotion.apply(ctx, { order: mixed });
            expect(adjustment?.funder).toEqual({ kind: 'STORE', storeId: 1 });
        });

        it("discounts only the Seller's lines and the shipping of the Seller's lines alone", async () => {
            const promotion = new Promotion({
                id: 3,
                name: 'Acme deals',
                ownerSellerId: ACME,
                conditions: [],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        args: [
                            { name: 'discount', value: '10' },
                            { name: 'productVariantIds', value: JSON.stringify([1, 2]) },
                        ],
                    },
                    { code: freeShipping.code, args: [] },
                ],
                promotionConditions: [],
                promotionActions: [productsPercentageDiscount, freeShipping],
            });
            const mixed = order([line(1, ACME, 2700, 1), line(2, null, 3000, 1)]);
            expect((await promotion.apply(ctx, { orderLine: mixed.lines[0] }))?.amount).toBe(-270);
            expect(await promotion.apply(ctx, { orderLine: mixed.lines[1] })).toBeUndefined();
            const [acmeShipping, shopShipping] = mixed.shippingLines;
            expect(acmeShipping.id).toBe(200 + ACME);
            expect((await promotion.apply(ctx, { shippingLine: acmeShipping, order: mixed }))?.amount).toBe(
                -500,
            );
            expect(await promotion.apply(ctx, { shippingLine: shopShipping, order: mixed })).toBeUndefined();
        });
    });
});
