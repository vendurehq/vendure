import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { takeRemovedSurcharges } from '../order-pricing/order-price-snapshot';

/**
 * @description
 * Saves the Surcharges of a priced Order, which are not saved together with the Order: the
 * stored prices of the saved ones, a new row for each one without an ID (a Surcharge that was
 * priced before it was saved, or a new part of the {@link OrderPricingStrategy}), and the
 * deletion of the strategy's surcharges that the run removed. An Order loaded without its
 * Surcharges is left as it is.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export async function saveSurchargePrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    order: Order,
) {
    if (!order.surcharges) {
        return;
    }
    const repository = connection.getRepository(ctx, Surcharge);
    for (const surcharge of order.surcharges) {
        if (surcharge.id != null) {
            await connection.bulkUpdate(
                ctx,
                Surcharge,
                { id: surcharge.id },
                {
                    source: surcharge.source,
                    type: surcharge.type,
                    description: surcharge.description,
                    sku: surcharge.sku,
                    listPrice: surcharge.listPrice,
                    listPriceIncludesTax: surcharge.listPriceIncludesTax,
                    price: surcharge.price,
                    priceWithTax: surcharge.priceWithTax,
                    taxLines: surcharge.taxLines,
                },
            );
        } else {
            surcharge.order = { id: order.id } as Order;
            await repository.save(surcharge);
        }
    }
    const removedIds = takeRemovedSurcharges(order)
        .map(s => s.id)
        .filter(id => id != null && !order.surcharges.some(s => idsAreEqual(s.id, id)));
    if (removedIds.length) {
        await connection.bulkDelete(ctx, Surcharge, { id: In(removedIds) });
    }
}
