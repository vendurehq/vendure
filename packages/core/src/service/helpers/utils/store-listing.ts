import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import {
    CollectionStore,
    ProductStore,
} from '../../../entity/channel-assignment/channel-assignment.entities';

/**
 * Returns the ids of the given Products or Collections which the Store lists: those with an
 * assignment row in the Store. ProductStoreEvent and CollectionStoreEvent report it before and
 * after a change.
 */
export async function findListedInStore(
    connection: TransactionalConnection,
    ctx: RequestContext,
    assignment:
        | { entity: typeof ProductStore; idProperty: 'productId' }
        | { entity: typeof CollectionStore; idProperty: 'collectionId' },
    entityIds: ID[],
    storeId: ID,
): Promise<Set<string>> {
    if (!entityIds.length) {
        return new Set();
    }
    const rows = (await connection.getRepository(ctx, assignment.entity).find({
        select: { [assignment.idProperty]: true },
        where: { storeId, [assignment.idProperty]: In(entityIds) },
    })) as Array<Partial<Record<typeof assignment.idProperty, ID>>>;
    return new Set(rows.map(row => String(row[assignment.idProperty])));
}
