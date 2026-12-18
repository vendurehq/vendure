import { RequestContext } from '../../api/common/request-context';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';

import { ShippingLineAssignmentStrategy } from './shipping-line-assignment-strategy';

/**
 * @description
 * This is the default {@link ShippingLineAssignmentStrategy}. It assigns to the ShippingLine every
 * OrderLine that its ShippingMethod ships (see {@link ShippingMethod.shipsLine}), which is all of
 * them in an Order without Seller lines. It suits the most common scenario of a single shipping
 * method per Order, and a marketplace whose shipping methods each ship their owner's lines: the
 * shop's own lines and those of each Seller (since 4.0.0).
 *
 * When two selected ShippingMethods ship the same line, such as a Store method marked
 * `availableToSellers` and a Seller's own method, the line goes to the one selected first, and
 * only that one charges for it (since 4.0.0, the later one won).
 *
 * @since 2.0.0
 * @docsCategory shipping
 */
export class DefaultShippingLineAssignmentStrategy implements ShippingLineAssignmentStrategy {
    assignShippingLineToOrderLines(
        ctx: RequestContext,
        shippingLine: ShippingLine,
        order: Order,
    ): OrderLine[] | Promise<OrderLine[]> {
        const { shippingMethod } = shippingLine;
        if (!shippingMethod?.shipsLine) {
            return order.lines;
        }
        return order.lines.filter(line => shippingMethod.shipsLine(line));
    }
}
