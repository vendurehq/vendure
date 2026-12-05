import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError, UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Store } from '../../../entity/store/store.entity';

/**
 * True if the context may read and write the rows of the Store: those of its own Store, or of any
 * Store in a global context.
 *
 * @internal
 */
export function canAccessStore(ctx: RequestContext, storeId: ID): boolean {
    return ctx.isGlobal || (ctx.store != null && idsAreEqual(ctx.store.id, storeId));
}

/**
 * The Store a row of a Store, such as a Market or a SalesChannel, is read or created in: the given
 * Store, which must be the context's own unless the context is global, or else the context's
 * Store. Without either, throws the given error.
 *
 * @internal
 */
export async function resolveStoreOfInput(
    connection: TransactionalConnection,
    ctx: RequestContext,
    storeId: ID | null | undefined,
    storeRequiredError: string,
): Promise<ID> {
    if (storeId == null) {
        if (!ctx.store) {
            throw new UserInputError(storeRequiredError);
        }
        return ctx.store.id;
    }
    if (!canAccessStore(ctx, storeId)) {
        throw new ForbiddenError();
    }
    await connection.getEntityOrThrow(ctx, Store, storeId);
    return storeId;
}
