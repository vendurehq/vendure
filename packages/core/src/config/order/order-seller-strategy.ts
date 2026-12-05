import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { OrderState } from '../../service/helpers/order-state-machine/order-state';

/**
 * @description
 * The contents of the aggregate Order which make up a single seller Order.
 *
 * @since 2.0.0
 * @docsCategory orders
 * @docsPage OrderSellerStrategy
 */
export interface SplitOrderContents {
    /**
     * @description
     * The {@link Seller} of the seller Order. The seller Order belongs to the Store and Market of
     * the aggregate Order.
     *
     * @since 4.0.0
     */
    sellerId: ID;
    state: OrderState;
    lines: OrderLine[];
    shippingLines: ShippingLine[];
}

/**
 * @description
 * This strategy defines how an Order can be split into multiple sub-orders for the use-case of
 * a multivendor application.
 *
 * :::info
 *
 * This is configured via the `orderOptions.orderSellerStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @since 2.0.0
 * @docsCategory orders
 * @docsPage OrderSellerStrategy
 * @docsWeight 0
 */
export interface OrderSellerStrategy extends InjectableStrategy {
    /**
     * @description
     * Upon checkout (by default, when the Order moves from "active" to "inactive" according to the {@link OrderPlacedStrategy}),
     * this method will be called in order to split the Order into multiple Orders, one for each Seller.
     *
     * Each {@link OrderLine} records the Seller whose offer it is in its `sellerId`, which the
     * customer chose when adding the line. The {@link DefaultOrderSellerStrategy} splits by it.
     */
    splitOrder?(ctx: RequestContext, order: Order): SplitOrderContents[] | Promise<SplitOrderContents[]>;

    /**
     * @description
     * This method is called after splitting the orders, including calculating the totals for each of the seller Orders.
     * This method can be used to set platform fee surcharges on the seller Orders as well as perform any payment processing
     * needed.
     */
    afterSellerOrdersCreated?(
        ctx: RequestContext,
        aggregateOrder: Order,
        sellerOrders: Order[],
    ): void | Promise<void>;
}
