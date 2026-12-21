import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { UnpurchasableVariantError } from '../../../common/error/errors';
import { OrderItemPriceCalculationStrategy } from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

import { calculateOrderLineUnitPrice } from './calculate-order-line-unit-price';

describe('calculateOrderLineUnitPrice()', () => {
    // A strategy that passes on the variant's price, as many custom strategies do
    const passOnListPrice: OrderItemPriceCalculationStrategy = {
        calculateUnitPrice: (ctx, variant) => ({
            // A strategy written in JavaScript can return no price
            price: variant.listPrice as number,
            priceIncludesTax: variant.listPriceIncludesTax,
        }),
    };
    const ctx = {} as RequestContext;
    const order = new Order({ id: 1 });
    const line = new OrderLine({ id: 1, quantity: 1, customFields: {} });

    it('keeps the price of a line in the Order when the result has no price', async () => {
        const variant = new ProductVariant({ id: 1, listPrice: null as any });
        const result = await calculateOrderLineUnitPrice(ctx, passOnListPrice, order, line, variant, {
            isNewLine: false,
            currencyChanged: false,
        });
        expect(result).toBeUndefined();
    });

    it('refuses a new line when the result has no price', async () => {
        const variant = new ProductVariant({ id: 1, listPrice: null as any });
        const priced = calculateOrderLineUnitPrice(ctx, passOnListPrice, order, line, variant, {
            isNewLine: true,
            currencyChanged: false,
        });
        await expect(priced).rejects.toBeInstanceOf(UnpurchasableVariantError);
        await expect(priced).rejects.toMatchObject({ reason: 'PRICE_MISSING' });
    });

    it('gives PRICE_ON_REQUEST when the variant has a price but the result has none', async () => {
        const variant = new ProductVariant({ id: 1, listPrice: 100 });
        const noPrice: OrderItemPriceCalculationStrategy = {
            calculateUnitPrice: () => ({ price: undefined as any, priceIncludesTax: false }),
        };
        await expect(
            calculateOrderLineUnitPrice(ctx, noPrice, order, line, variant, {
                isNewLine: true,
                currencyChanged: false,
            }),
        ).rejects.toMatchObject({ reason: 'PRICE_ON_REQUEST' });
    });
});
