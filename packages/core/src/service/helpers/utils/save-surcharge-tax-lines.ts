import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

/**
 * @description
 * Saves the priced values of the given Surcharges: the price, the tax lines with their amounts and
 * the type. Surcharges are not saved together with the Order, so pricing stores them here.
 */
export async function saveSurchargePrices(
    ctx: RequestContext,
    connection: TransactionalConnection,
    surcharges: Surcharge[] | undefined,
) {
    for (const surcharge of surcharges ?? []) {
        if (surcharge.id == null) {
            continue;
        }
        await connection.getRepository(ctx, Surcharge).update(surcharge.id, {
            type: surcharge.type,
            price: surcharge.price,
            priceWithTax: surcharge.priceWithTax,
            taxLines: surcharge.taxLines,
        });
    }
}
