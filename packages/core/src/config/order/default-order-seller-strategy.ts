import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Order } from '../../entity/order/order.entity';
import { OrderState } from '../../service/helpers/order-state-machine/order-state';

import { OrderSellerStrategy, SplitOrderContents } from './order-seller-strategy';

/**
 * @description
 * Groups the lines of an Order by their Seller (`OrderLine.sellerId`), with the ShippingLines
 * their lines are assigned to. Lines of the shop's own offer, with no Seller, are in no group: they
 * stay on the aggregate Order only. Returns no groups when no line has a Seller.
 *
 * @docsCategory orders
 * @docsPage OrderSellerStrategy
 * @since 4.0.0
 */
export function splitOrderBySeller(order: Order, state: OrderState): SplitOrderContents[] {
    const partialOrders = new Map<string, SplitOrderContents>();
    for (const line of order.lines) {
        const sellerId: ID | null | undefined = line.sellerId;
        if (sellerId == null) {
            continue;
        }
        const key = String(sellerId);
        let partialOrder = partialOrders.get(key);
        if (!partialOrder) {
            partialOrder = { sellerId, state, lines: [], shippingLines: [] };
            partialOrders.set(key, partialOrder);
        }
        partialOrder.lines.push(line);
    }
    for (const partialOrder of partialOrders.values()) {
        const shippingLineIds = new Set(partialOrder.lines.map(line => String(line.shippingLineId)));
        partialOrder.shippingLines = order.shippingLines.filter(shippingLine =>
            shippingLineIds.has(String(shippingLine.id)),
        );
    }
    return [...partialOrders.values()];
}

/**
 * @description
 * The DefaultOrderSellerStrategy splits an Order with lines of a {@link Seller}'s offer into one
 * seller Order for each Seller (see {@link splitOrderBySeller}), in the state the aggregate Order is
 * placed in. An Order with only the shop's own lines is not split.
 *
 * @since 2.0.0
 * @docsCategory orders
 * @docsPage OrderSellerStrategy
 */
export class DefaultOrderSellerStrategy implements OrderSellerStrategy {
    splitOrder(ctx: RequestContext, order: Order): SplitOrderContents[] {
        return splitOrderBySeller(order, order.state);
    }
}
