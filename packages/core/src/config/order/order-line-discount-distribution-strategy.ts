import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * Determines the weight used to distribute (prorate) an order-level promotion discount across the
 * {@link OrderLine}s of an {@link Order}. The discount is split in proportion to the weights, and
 * the shares add up to the whole discount.
 *
 * A line takes no more discount than its prorated price. When a line's share would be larger, the
 * line takes its prorated price, and the rest goes to the other lines in proportion to their
 * weights, until the whole discount is placed or no line can take more. A line with a weight of 0
 * takes none of the discount, unless every line weighs 0: then the lines share it equally.
 *
 * A line with fewer units than were placed (some were cancelled) also takes at most its prorated
 * price, but the rest of its share is not given to the other lines: it belongs to the cancelled
 * units. A positive order-level amount is split by the weights with no limit.
 *
 * This makes it possible to control what happens to the distribution when a line is canceled or
 * refunded. The default strategy gives a fully-canceled line (quantity 0) a weight of 0, so its
 * share of the discount is redistributed across the remaining lines. A custom strategy can instead
 * weight lines by their originally-placed quantity, keeping each surviving line's share stable when
 * another line is refunded.
 *
 * @example
 * ```ts
 * // Keeps each surviving line's discount share stable when another line is
 * // refunded, rather than redistributing the canceled line's share onto the
 * // remaining lines. Suitable for unconditional order-level promotions where
 * // the refunded amount must reconcile with the order total.
 * export class PlacementStableDistributionStrategy
 *     implements OrderLineDiscountDistributionStrategy {
 *     getWeight(ctx: RequestContext, line: OrderLine, order: Order): number {
 *         const placedQuantity = line.orderPlacedQuantity || line.quantity;
 *         return line.unitPriceWithTax * placedQuantity;
 *     }
 * }
 * ```
 *
 * :::info
 *
 * This is configured via the `orderOptions.orderLineDiscountDistributionStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory orders
 * @docsPage OrderLineDiscountDistributionStrategy
 * @docsWeight 0
 * @since 3.7.0
 */
export interface OrderLineDiscountDistributionStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the (non-negative) weight for the given OrderLine. Returning 0 excludes the line from
     * receiving any share of the order-level discount.
     *
     * The `order` argument provides the full Order context (e.g. the other lines, the
     * originally-placed quantities, the order state), allowing a custom strategy to weight a line
     * relative to the rest of the order rather than in isolation.
     */
    getWeight(ctx: RequestContext, line: OrderLine, order: Order): number | Promise<number>;
}
