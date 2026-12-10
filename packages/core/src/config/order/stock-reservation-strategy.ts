import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * The reservation which a {@link StockReservationStrategy} asks for an {@link OrderLine}.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderLineStockReservation {
    /**
     * @description
     * The number of units to reserve. It can be less than the quantity of the line, for example
     * to limit how much one cart can hold. Values above the quantity of the line are reduced to it.
     */
    quantity: number;
    /**
     * @description
     * When the reservation stops counting.
     */
    expiresAt: Date;
}

/**
 * @description
 * This strategy decides whether the lines of an active Order reserve stock, how many units, and
 * for how long. A reserved unit cannot be added to another Order: the saleable stock of a
 * {@link ProductVariant} is reduced by the active reservations of the other Orders.
 *
 * Vendure asks the strategy again each time the cart changes, so each change restarts the hold. A
 * Draft Order reserves nothing until it moves to `ArrangingPayment`. The reservations of an Order
 * are released when it is placed or cancelled, and those of a line when stock is allocated for
 * it. A ProductVariant which does not track inventory never reserves.
 *
 * Vendure ships with:
 *
 * - {@link CartHoldStockReservationStrategy}: the default. Every cart reserves its stock for a
 *   limited time.
 * - {@link NoStockReservationStrategy}: nothing is reserved, and the saleable stock is checked
 *   only when the Order moves to `ArrangingPayment`, as before Vendure v4.0.
 *
 * Plugins can also hold stock outside an Order with `StockReservationService.holdStock()`.
 * Those holds count whichever strategy is set.
 *
 * Note these limits:
 *
 * - A reservation counts in every Channel which sells the ProductVariant.
 * - Requests which add the same ProductVariant to different carts wait for each other, because
 *   the stock check and the reservation happen under one lock of the StockLevel rows.
 * - An Administrator who modifies a placed Order can use only the stock which no cart reserves.
 * - The search index does not change when stock is reserved. `inStock` in search results can
 *   be `true` for a ProductVariant whose stock is all reserved.
 * - Reservations need the `READ COMMITTED` isolation level. It is the PostgreSQL default, and
 *   Vendure sets it on MySQL and MariaDB. At a stricter level, two carts can reserve the same unit.
 *
 * :::info
 *
 * This is configured via the `orderOptions.stockReservationStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface StockReservationStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the reservation of the given line of an active Order, or `undefined` to reserve
     * nothing. The `customer` of the Order, with its `user`, is loaded when the Order has one.
     */
    getReservation(
        ctx: RequestContext,
        order: Order,
        orderLine: OrderLine,
    ): OrderLineStockReservation | undefined | Promise<OrderLineStockReservation | undefined>;
}
