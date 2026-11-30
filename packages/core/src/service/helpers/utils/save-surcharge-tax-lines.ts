import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

/**
 * @description
 * Saves the priced surcharges of an Order. Surcharges are not saved together with the Order, so
 * pricing stores them here: the price, the tax lines with their amounts, the type and the source.
 * The strategy's own (`pricing`) surcharges are replaced: new ones are inserted, and stored ones
 * the Order no longer has are deleted.
 */
export async function saveSurchargePrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    order: Order,
) {
    const repository = connection.getRepository(ctx, Surcharge);
    const surcharges = order.surcharges ?? [];
    const keptIds = new Set(surcharges.filter(s => s.id != null).map(s => String(s.id)));
    const stale = (
        await repository.find({ select: { id: true }, where: { order: { id: order.id }, source: 'pricing' } })
    ).filter(s => !keptIds.has(String(s.id)));
    if (stale.length) {
        await repository.delete(stale.map(s => s.id) as string[]);
    }
    for (const surcharge of surcharges) {
        if (surcharge.id == null) {
            surcharge.order = { id: order.id } as Order;
            const saved = await repository.save(surcharge);
            surcharge.id = saved.id;
            continue;
        }
        await repository.update(surcharge.id, {
            type: surcharge.type,
            source: surcharge.source,
            price: surcharge.price,
            priceWithTax: surcharge.priceWithTax,
            taxLines: surcharge.taxLines,
        });
    }
}
