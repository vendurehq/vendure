/* eslint-disable @typescript-eslint/no-non-null-assertion */

import {
    ExternalLinePrice,
    Order,
    OrderItemPriceCalculationStrategy,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
    PriceCalculationResult,
    ProductVariant,
    RequestContext,
    roundMoney,
    StrategyLayer,
} from '@vendure/core';

/**
 * Adds $5 for items with gift wrapping, halves the price when buying 3 or more
 */
export class TestOrderItemPriceCalculationStrategy implements OrderItemPriceCalculationStrategy {
    calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        orderLineCustomFields: { [p: string]: any },
        order: Order,
        quantity: number,
    ): PriceCalculationResult | Promise<PriceCalculationResult> {
        let price = productVariant.price!;
        if (orderLineCustomFields.giftWrap) {
            price += 500;
        }
        if (quantity > 3) {
            price = roundMoney(price / 2);
        }
        return {
            price,
            priceIncludesTax: productVariant.listPriceIncludesTax,
        };
    }
}

/**
 * Quotes gift-wrapped lines of 10 or more units as a whole line total, as an external system
 * would, through `OrderPricingInput.linePrices`. The other lines keep the unit prices of the
 * OrderItemPriceCalculationStrategy.
 */
export class TestQuotedLinePriceLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
    static priority = 100;

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const linePrices = input.order.lines.flatMap((line): ExternalLinePrice[] => {
            const { quantity } = line;
            if (!(line.customFields as any)?.giftWrap || quantity < 10) {
                return [];
            }
            // Lines below 20 units pay a fixed fee, so a new quote differs from a scaled one.
            const fee = quantity < 20 ? 100 : 0;
            const price = Math.round((1010 * 95 * quantity) / 100) + fee;
            return [{ orderLineId: line.id, price, priceIncludesTax: true }];
        });
        return await this.inner.priceOrder(ctx, { ...input, linePrices });
    }
}

/**
 * Records the rule that priced each line in the `appliedPriceRule` line custom field, as a plugin
 * might record which price list applied.
 */
export class TestCustomFieldWritingPriceStrategy extends TestOrderItemPriceCalculationStrategy {
    calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        orderLineCustomFields: { [p: string]: any },
        order: Order,
        quantity: number,
    ): PriceCalculationResult | Promise<PriceCalculationResult> {
        orderLineCustomFields.appliedPriceRule = quantity > 3 ? 'bulk' : 'standard';
        return super.calculateUnitPrice(ctx, productVariant, orderLineCustomFields, order, quantity);
    }
}
