import ms, { type StringValue } from 'ms';

import { RequestContext } from '../../api/common/request-context';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

import { OrderLineStockReservation, StockReservationStrategy } from './stock-reservation-strategy';

/**
 * @description
 * Options for the {@link CartHoldStockReservationStrategy}.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface CartHoldStockReservationStrategyOptions {
    /**
     * @description
     * How long the cart of a guest holds its stock after the last change to the cart. A number of
     * milliseconds, or a value for [ms](https://github.com/vercel/ms), e.g. `'5m'`.
     *
     * @default '5m'
     */
    guestHoldTime?: string | number;
    /**
     * @description
     * How long the cart of a signed-in Customer (a Customer with a User) holds its stock after the
     * last change to the cart. A number of milliseconds, or a value for
     * [ms](https://github.com/vercel/ms), e.g. `'15m'`.
     *
     * @default '15m'
     */
    customerHoldTime?: string | number;
    /**
     * @description
     * The most units one OrderLine reserves. A line with a larger quantity is accepted, and only
     * this many of its units are reserved.
     *
     * @default no limit
     */
    maxReservedQuantityPerOrderLine?: number;
}

/**
 * @description
 * The default {@link StockReservationStrategy}. Each line of an active Order reserves its stock
 * for a limited time after the last change to the cart: a shorter time for guests than for
 * signed-in Customers, since a guest cart costs nothing to create. A Customer with a User is
 * signed in. A guest who has only given an email address is still a guest.
 *
 * Reserving stock makes the add-to-cart requests for the same ProductVariant wait for each other:
 * the saleable stock check and the reservation happen under the same lock of the StockLevel rows.
 * Set the {@link NoStockReservationStrategy} if your shop does not need reservations.
 *
 * @example
 * ```ts
 * import { CartHoldStockReservationStrategy, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   // ...
 *   orderOptions: {
 *     stockReservationStrategy: new CartHoldStockReservationStrategy({
 *       guestHoldTime: '10m',
 *       customerHoldTime: '30m',
 *       maxReservedQuantityPerOrderLine: 20,
 *     }),
 *   },
 * };
 * ```
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export class CartHoldStockReservationStrategy implements StockReservationStrategy {
    private readonly guestHoldTimeMs: number;
    private readonly customerHoldTimeMs: number;
    private readonly maxReservedQuantityPerOrderLine: number;

    constructor(options: CartHoldStockReservationStrategyOptions = {}) {
        this.guestHoldTimeMs = toMs(options.guestHoldTime ?? '5m');
        this.customerHoldTimeMs = toMs(options.customerHoldTime ?? '15m');
        this.maxReservedQuantityPerOrderLine = options.maxReservedQuantityPerOrderLine ?? Infinity;
    }

    getReservation(ctx: RequestContext, order: Order, orderLine: OrderLine): OrderLineStockReservation {
        const holdTimeMs = order.customer?.user ? this.customerHoldTimeMs : this.guestHoldTimeMs;
        return {
            quantity: Math.min(orderLine.quantity, this.maxReservedQuantityPerOrderLine),
            expiresAt: new Date(Date.now() + holdTimeMs),
        };
    }
}

function toMs(value: string | number): number {
    return typeof value === 'number' ? value : ms(value as StringValue);
}
