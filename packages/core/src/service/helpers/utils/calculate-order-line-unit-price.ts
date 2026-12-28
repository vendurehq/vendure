import { RequestContext } from '../../../api/common/request-context';
import { UnpurchasableVariantError } from '../../../common/error/errors';
import { PriceCalculationResult } from '../../../common/types/common-types';
import { OrderItemPriceCalculationStrategy } from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

/**
 * Calculates the unit price of an OrderLine with the OrderItemPriceCalculationStrategy. Every path that
 * prices OrderLines uses this function, so that one rule applies to a line with no buyer price, whether
 * the strategy throws an {@link UnpurchasableVariantError} or returns a result without a price:
 *
 * * A new line with no price is not added: the {@link UnpurchasableVariantError} is thrown.
 * * A line that is already in the Order keeps its current price: the function returns `undefined`.
 * * After a currency change, the current price is in the old currency, so the error is thrown.
 *
 * `variant` must have the price and tax of the line's offer applied (see
 * `ProductVariantService.applyOfferPriceAndTax()`). The strategy gets the line's Seller as `options.sellerId`.
 */
export async function calculateOrderLineUnitPrice(
    ctx: RequestContext,
    strategy: OrderItemPriceCalculationStrategy,
    order: Order,
    orderLine: OrderLine,
    variant: ProductVariant,
    options: { isNewLine: boolean; currencyChanged: boolean },
): Promise<PriceCalculationResult | undefined> {
    try {
        const result = await strategy.calculateUnitPrice(
            ctx,
            variant,
            orderLine.customFields || {},
            order,
            orderLine.quantity,
            { sellerId: orderLine.sellerId ?? null },
        );
        // A strategy that passes on the variant's price gives none for a variant without a price
        // in the Store. The line cannot store a price of null, so this is no price.
        if (result?.price == null) {
            throw new UnpurchasableVariantError(
                variant.id,
                variant.listPrice == null ? 'PRICE_MISSING' : 'PRICE_ON_REQUEST',
            );
        }
        return result;
    } catch (e) {
        if (e instanceof UnpurchasableVariantError && !options.isNewLine && !options.currencyChanged) {
            return undefined;
        }
        throw e;
    }
}
