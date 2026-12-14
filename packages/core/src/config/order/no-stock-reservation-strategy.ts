import { StockReservationStrategy } from './stock-reservation-strategy';

/**
 * @description
 * A {@link StockReservationStrategy} which reserves nothing. Stock is not held while an item is
 * in a cart, and the saleable stock is checked when the Order moves to `ArrangingPayment`, as
 * before Vendure v4.0. Holds made with `StockReservationService.holdStock()` still count.
 *
 * @example
 * ```ts
 * import { NoStockReservationStrategy, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   // ...
 *   orderOptions: {
 *     stockReservationStrategy: new NoStockReservationStrategy(),
 *   },
 * };
 * ```
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export class NoStockReservationStrategy implements StockReservationStrategy {
    getReservationExpiry(): undefined {
        return undefined;
    }

    getQuantityToReserve(): number {
        return 0;
    }
}
