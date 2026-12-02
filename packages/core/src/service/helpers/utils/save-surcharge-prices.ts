import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

/**
 * @description
 * Saves the stored prices of the given Surcharges, which are not saved together with the Order.
 */
export async function saveSurchargePrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    surcharges: Surcharge[] | undefined,
) {
    for (const surcharge of surcharges ?? []) {
        if (surcharge.id != null) {
            await connection.getRepository(ctx, Surcharge).update(surcharge.id, {
                type: surcharge.type,
                price: surcharge.price,
                priceWithTax: surcharge.priceWithTax,
                taxLines: surcharge.taxLines,
            });
        }
    }
}
