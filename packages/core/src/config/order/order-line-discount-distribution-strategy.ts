import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * Determines the weight used to distribute (prorate) an order-level promotion discount across the
 * {@link OrderLine}s of an {@link Order}. The discount is split in proportion to the weights, and
 * the shares add up to the discount, up to the limits below.
 *
 * A line takes no more discount than its prorated price. When a line's share would be larger, the
 * line takes its prorated price, and the rest goes to the other lines in proportion to their
 * weights, until the whole discount is placed or no line can take more. A line with a weight of 0
 * takes none of the discount, unless every line weighs 0: then the lines share it equally.
 *
 * A line with fewer units than were placed (some were cancelled) also takes at most its prorated
 * price. The part of its share that the weight gives its cancelled units is not given to the other
 * lines: it stays with those units. To find that part, `getWeight()` is called a second time for
 * the line, with `orderPlacedQuantity` set to its current `quantity`, and the difference between
 * the two weights is the cancelled units' part, up to what the cancelled units could take at the
 * line's prorated price per unit (its list price when no units are left). So a strategy that
 * weights by the placed quantity keeps the shares of the other lines stable, and with a weight of
 * the current price, such as the default, nothing is kept. Don't rely on the second call itself:
 * a later release may read the cancelled units' part from stored cancellation data instead.
 *
 * A line stores its share as an amount that its price can hold once the `MoneyStrategy` has
 * rounded it. With the default `MoneyStrategy` every whole amount can be stored, so the whole
 * discount is placed. With one that rounds each unit, a line stores the largest discount up to its
 * share that it can hold, and the cents left over are offered to the other lines in the order of
 * the lines, until no line can store more. The discount on the order is the sum of the stored
 * shares, so it can be smaller than the promotion's amount, by less than the smallest amount a line
 * with room can store: with per-unit rounding, about that line's quantity in cents. The result is
 * the same for the same lines in the same order, but a different order of the lines can place a
 * different amount.
 *
 * An order-level promotion must return a discount (zero or a negative amount). A positive amount
 * isn't an adjustment: the order's prices are then rejected with an `OrderPricingValidationError`.
 * Positive amounts belong in line charges.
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
     *
     * For a line with fewer units than were placed, this is called a second time for the same line,
     * with `orderPlacedQuantity` set to the line's current `quantity`, to find the part of the weight
     * that belongs to the cancelled units. Compute the weight from the line passed in on each call:
     * a strategy that caches weights by line or order returns the same weight twice, so no part is
     * kept for the cancelled units and the other lines' shares change. A weight from the second call
     * that isn't a finite number counts as no cancelled part.
     */
    getWeight(ctx: RequestContext, line: OrderLine, order: Order): number | Promise<number>;
}
