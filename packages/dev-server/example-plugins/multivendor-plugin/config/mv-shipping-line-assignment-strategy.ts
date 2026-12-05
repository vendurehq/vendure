import { Order, RequestContext, ShippingLine, ShippingLineAssignmentStrategy } from '@vendure/core';

import { isOfSeller } from './is-of-seller';

/**
 * @description
 * Assigns a Seller's shipping method to the OrderLines of that Seller, and a method of the Store to
 * the lines of the shop's own offer. The customer chose the Seller of each line when adding it,
 * which is recorded in `OrderLine.sellerId`, and the Seller of a method is its owner.
 */
export class MultivendorShippingLineAssignmentStrategy implements ShippingLineAssignmentStrategy {
    assignShippingLineToOrderLines(ctx: RequestContext, shippingLine: ShippingLine, order: Order) {
        const sellerId = shippingLine.shippingMethod?.ownerSellerId;
        return order.lines.filter(line => isOfSeller(line, sellerId));
    }
}
