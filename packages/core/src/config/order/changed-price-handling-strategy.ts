import { RequestContext } from '../../api/common/request-context';
import { PriceCalculationResult } from '../../common/types/common-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * This strategy defines how we handle the situation where an item exists in an Order, and
 * then later on another is added but in the meantime the price of the ProductVariant has changed.
 *
 * By default, the latest price will be used. Any price changes resulting from using a newer price
 * will be reflected in the GraphQL `OrderLine.unitPrice[WithTax]ChangeSinceAdded` field.
 *
 * :::info
 *
 * This is configured via the `orderOptions.changedPriceHandlingStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory orders
 */
export interface ChangedPriceHandlingStrategy extends InjectableStrategy {
    /**
     * @description
     * This method is called when adding to or adjusting OrderLines, if the latest price
     * (as determined by the ProductVariant price, potentially modified by the configured
     * {@link OrderItemPriceCalculationStrategy}) differs from the initial price at the time
     * that the OrderLine was created.
     *
     * The OrderLine records the `metadata.appliedPriceList` of the returned result as its
     * `appliedPriceList`. `current` names the list of the latest price. To keep the line's current
     * price, return the line's list with it, so that the line keeps its attribution:
     *
     * ```ts
     * return {
     *     price: orderLine.listPrice,
     *     priceIncludesTax: orderLine.listPriceIncludesTax,
     *     metadata: { appliedPriceList: orderLine.appliedPriceList },
     * };
     * ```
     */
    handlePriceChange(
        ctx: RequestContext,
        current: PriceCalculationResult,
        orderLine: OrderLine,
        order: Order,
    ): PriceCalculationResult | Promise<PriceCalculationResult>;
}
