import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Store } from '../../../entity/store/store.entity';
import type { RoleService } from '../../services/role.service';
import type { StoreService } from '../../services/store.service';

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
    ctx: RequestContext,
    connection: TransactionalConnection,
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

/**
 * The Stores which a list of rows of a Store takes: that of {@link resolveStoreOfInput}, or with
 * `allStores` in a global context every Store which the active user covers. `undefined` stands for
 * every Store, as in `StoreService.getCoveredStoreIds()`. A context which is not global never gets
 * more Stores for `allStores`: it only has its own.
 *
 * @internal
 */
export async function resolveStoresOfListInput(
    ctx: RequestContext,
    connection: TransactionalConnection,
    storeService: StoreService,
    input: { storeId?: ID | null; allStores?: boolean | null },
    storeRequiredError: string,
): Promise<ID[] | undefined> {
    assertNotAllStoresOfOneStore(input);
    if (input.allStores && ctx.isGlobal) {
        return storeService.getCoveredStoreIds(ctx, { contextStoreOnly: true });
    }
    return [await resolveStoreOfInput(ctx, connection, input.storeId, storeRequiredError)];
}

/**
 * Throws a {@link UserInputError} if the input of a list names one Store and asks for all of them.
 *
 * @internal
 */
export function assertNotAllStoresOfOneStore(input: {
    storeId?: ID | null;
    allStores?: boolean | null;
}): void {
    if (input.allStores && input.storeId != null) {
        throw new UserInputError('error.all-stores-with-store-id');
    }
}

/**
 * The Stores with the given ids, once each. Throws a {@link ForbiddenError} unless the active user
 * has one of the permissions in every Store, and an {@link EntityNotFoundError} for an id with no
 * Store. A write to several Stores calls it before it writes anything, so it writes to all of them
 * or to none. The caller passes its RoleService, which this helper must not import, as the
 * services import it.
 *
 * @internal
 */
export async function getStoresOrThrow(
    ctx: RequestContext,
    connection: TransactionalConnection,
    roleService: Pick<RoleService, 'userHasPermissionsFresh'>,
    storeIds: ID[],
    permissions: Permission[],
): Promise<Store[]> {
    const ids = unique(storeIds);
    if (!ids.length) {
        return [];
    }
    for (const storeId of ids) {
        if (!(await roleService.userHasPermissionsFresh(ctx, permissions, { kind: 'store', storeId }))) {
            throw new ForbiddenError();
        }
    }
    const stores = await connection.getRepository(ctx, Store).find({ where: { id: In(ids) } });
    const missing = ids.find(id => !stores.some(store => idsAreEqual(store.id, id)));
    if (missing != null) {
        throw new EntityNotFoundError('Store', missing);
    }
    return ids.map(id => stores.find(store => idsAreEqual(store.id, id)) as Store);
}
