import { getConfig } from '../../config/config-helpers';
import type { OrderLine } from '../../entity/order-line/order-line.entity';
import type { Order } from '../../entity/order/order.entity';
import { idsAreEqual } from '../utils';

import { readWithFrozenPriceInputs } from './frozen-price-reads';
import { pricingRunTotals } from './group-rounded-tax';

/**
 * @description
 * The Order as some of its lines make it up, for a {@link Promotion} or {@link ShippingMethod}
 * that sees only the lines of its owner. A Seller's Promotion, for example, tests and discounts only
 * the lines of that Seller.
 *
 * The view's `lines` are the given lines: the same objects as in the Order, so that a discount
 * added to a line of the view is added to the Order's line. Its `shippingLines` are those whose
 * order lines are all in the view, and it has no Surcharges. Its `subTotal`, `shipping` and
 * `total` fields, with and without tax, are those of its own lines, worked out as the order
 * pricing works out the Order's. Every other field is read from the Order. A field set on the
 * view stays on the view.
 *
 * When `lines` are all the lines of the Order, the Order itself is returned.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export function orderViewOfLines(order: Order, lines: OrderLine[]): Order {
    const allLines = order.lines ?? [];
    if (lines.length === allLines.length && lines.every(line => allLines.includes(line))) {
        return order;
    }
    const view: Order = Object.create(order);
    const shippingLines = (order.shippingLines ?? []).filter(shippingLine => {
        const shipped = allLines.filter(line => idsAreEqual(line.shippingLineId, shippingLine.id));
        return shipped.length > 0 && shipped.every(line => lines.includes(line));
    });
    Object.defineProperties(view, {
        lines: { value: lines, writable: true, enumerable: true },
        shippingLines: { value: shippingLines, writable: true, enumerable: true },
        surcharges: { value: [], writable: true, enumerable: true },
    });
    const { taxRounding } = getConfig().taxOptions.orderTaxCalculationStrategy;
    const totals = readWithFrozenPriceInputs(order, () => pricingRunTotals(view, taxRounding));
    Object.defineProperties(view, {
        subTotal: { value: totals.subTotal, writable: true, enumerable: true },
        subTotalWithTax: { value: totals.subTotalWithTax, writable: true, enumerable: true },
        shipping: { value: totals.shipping, writable: true, enumerable: true },
        shippingWithTax: { value: totals.shippingWithTax, writable: true, enumerable: true },
        total: { value: totals.subTotal + totals.shipping, writable: true, enumerable: true },
        totalWithTax: {
            value: totals.subTotalWithTax + totals.shippingWithTax,
            writable: true,
            enumerable: true,
        },
    });
    return view;
}
