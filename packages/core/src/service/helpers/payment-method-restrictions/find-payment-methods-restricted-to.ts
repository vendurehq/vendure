import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { PaymentMethod } from '../../../entity/payment-method/payment-method.entity';

/**
 * Finds the PaymentMethods restricted to each of the given Markets or SalesChannels, keyed by
 * the id of the Market or SalesChannel and ordered by code. Deleting one of them would drop its
 * join rows and widen each such method to every Market or SalesChannel of the Store, so a
 * deletion checks this first.
 *
 * @internal
 */
export async function findPaymentMethodsRestrictedTo(
    ctx: RequestContext,
    connection: TransactionalConnection,
    restriction: 'markets' | 'salesChannels',
    ids: ID[],
): Promise<Map<string, Array<{ id: ID; code: string }>>> {
    const result = new Map<string, Array<{ id: ID; code: string }>>(ids.map(id => [String(id), []]));
    if (!ids.length) {
        return result;
    }
    const rows = await connection
        .getRepository(ctx, PaymentMethod)
        .createQueryBuilder('paymentMethod')
        .innerJoin(`paymentMethod.${restriction}`, 'restriction', 'restriction.id IN (:...ids)', { ids })
        .select('paymentMethod.id', 'id')
        .addSelect('paymentMethod.code', 'code')
        .addSelect('restriction.id', 'restrictionId')
        .orderBy('paymentMethod.code', 'ASC')
        .getRawMany<{ id: ID; code: string; restrictionId: ID }>();
    for (const row of rows) {
        result.get(String(row.restrictionId))?.push({ id: row.id, code: row.code });
    }
    return result;
}
