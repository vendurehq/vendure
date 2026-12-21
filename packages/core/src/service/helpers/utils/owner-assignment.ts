import { OwnerInput, Permission } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { FindOneOptions, In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { toTypeOrmFindOptions } from '../../../connection/to-typeorm-find-options';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureFindManyOptions, VendureFindOneOptions } from '../../../connection/types';
import { VendureEntity } from '../../../entity/base/base.entity';
import { OwnerAccessChecker, STORE_OR_SELLER_OWNED } from '../owner-access-checker/owner-access-checker';

import {
    getCatalogStoreIdOfRead,
    getOwnerOf,
    isSameOwner,
    isReadableOwned,
    OwnerColumnValues,
    readableOrUndefined,
} from './owner-scope';

/**
 * Moves an entity which a Store or Seller owns to the owner given in an update input. Returns the
 * previous owner if it changed, and `undefined` otherwise.
 *
 * @internal
 */
export async function changeOwner<T extends Owned & VendureEntity>(
    ctx: RequestContext,
    deps: {
        connection: TransactionalConnection;
        ownerAccessChecker: OwnerAccessChecker;
    },
    entityType: Type<T>,
    entity: T,
    input: OwnerInput | null | undefined,
    permissions: Permission[],
): Promise<OwnerColumnValues | undefined> {
    if (!input) {
        return;
    }
    const previous = { ownerStoreId: entity.ownerStoreId, ownerSellerId: entity.ownerSellerId };
    const owner = await deps.ownerAccessChecker.resolveCreateOwner(
        ctx,
        input,
        permissions,
        STORE_OR_SELLER_OWNED,
    );
    if (isSameOwner(getOwnerOf(previous), getOwnerOf(owner))) {
        return;
    }
    await deps.connection.getRepository(ctx, entityType).update(entity.id, owner as any);
    return previous;
}

/**
 * @description
 * The {@link Owned} entity with the id, if the context can read it: its owner decides, as
 * {@link isReadableOwned} defines it. No Store assignment is checked.
 *
 * @internal
 */
export async function findOneReadableOwned<T extends Owned & VendureEntity>(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entityType: Type<T>,
    id: ID,
    options: VendureFindOneOptions<T> = {},
): Promise<T | undefined> {
    const entity = await connection.getRepository(ctx, entityType).findOne({
        ...toTypeOrmFindOptions(options),
        where: { ...(options.where ?? {}), id },
    } as FindOneOptions<T>);
    return readableOrUndefined(ctx, entity);
}

/**
 * @description
 * The {@link Owned} entities with the ids which the context can read, as
 * {@link findOneReadableOwned} finds one. They are in the order of the ids, unless the options
 * give an order.
 *
 * @internal
 */
export async function findReadableOwnedByIds<T extends Owned & VendureEntity>(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entityType: Type<T>,
    ids: ID[],
    options: VendureFindManyOptions<T> = {},
): Promise<T[]> {
    if (!ids.length) {
        return [];
    }
    const entities = await connection.getRepository(ctx, entityType).find({
        ...toTypeOrmFindOptions(options),
        where: { ...(options.where ?? {}), id: In(ids) },
    } as any);
    const readable = entities.filter(entity => isReadableOwned(ctx, entity));
    if (options.order) {
        return readable;
    }
    const position = new Map(ids.map((id, index) => [String(id), index]));
    return readable.sort((a, b) => (position.get(String(a.id)) ?? 0) - (position.get(String(b.id)) ?? 0));
}

/**
 * @description
 * The Products, ProductVariants or Collections with the ids which are in the catalog the context
 * reads (see {@link getCatalogStoreIdOfRead}): the members of the context's Store, the Seller's
 * own rows in a Seller context, and every row in a global context without a Store.
 *
 * @internal
 */
export async function findInCatalogOfRead<T extends VendureEntity>(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entityType: Type<T>,
    ids: ID[],
    options: VendureFindManyOptions<T> = {},
): Promise<T[]> {
    if (!ids.length) {
        return [];
    }
    const findOptions = {
        ...options,
        where: { ...(options.where ?? {}), id: In(ids) },
    } as VendureFindManyOptions<T>;
    const storeId = getCatalogStoreIdOfRead(ctx);
    if (storeId == null && !ctx.isSellerContext) {
        return connection.getRepository(ctx, entityType).find(toTypeOrmFindOptions(findOptions));
    }
    return connection.findInStore(ctx, entityType, storeId, findOptions);
}
