import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

/**
 * @description
 * Saves the Surcharges of the Order, which are not saved together with it: the stored prices of
 * the saved ones, and a new row for each one without an ID (a Surcharge that was priced before it
 * was saved, or a part that the {@link OrderPricingStrategy} returned).
 * The strategy's parts from an earlier run that the Order no longer has are deleted. An Order
 * loaded without its Surcharges is left as it is.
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
            await repository.update(surcharge.id, {
                type: surcharge.type,
                price: surcharge.price,
                priceWithTax: surcharge.priceWithTax,
                taxLines: surcharge.taxLines,
            });
        } else {
            surcharge.order = { id: order.id } as Order;
            await repository.save(surcharge);
        }
    }
    const stale = await repository.find({
        select: { id: true },
        where: { order: { id: order.id }, source: 'pricing' },
    });
    const staleIds = stale.map(s => s.id).filter(id => !order.surcharges.some(s => idsAreEqual(s.id, id)));
    if (staleIds.length) {
        await repository.delete({ id: In(staleIds) });
    }
}
