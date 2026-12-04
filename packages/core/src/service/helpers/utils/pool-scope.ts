import { ID } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { RequestContext } from '../../../api/common/request-context';
import type { TransactionalConnection } from '../../../connection/transactional-connection';

import { InternalServerError } from '../../../common/error/errors';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { getPoolScopedEntities } from '../../../entity/pool/pool-scoped-registry';
import { Store } from '../../../entity/store/store.entity';

/**
 * Whether the entity of the given metadata is {@link PoolScoped}, that is, declared with
 * {@link PoolScopedColumn} (or a subclass of one which is).
 *
 * @internal
 */
export function isPoolScoped(metadata: EntityMetadata): boolean {
    const poolScopedEntities = getPoolScopedEntities();
    return metadata.inheritanceTree.some(target => poolScopedEntities.has(target as any));
}

/**
 * Limits the query to the rows of the given alias which belong to the given pool.
 *
 * @internal
 */
export function restrictToPool<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    poolId: ID,
): SelectQueryBuilder<T> {
    const parameter = `${alias}__poolId`;
    return qb.andWhere(`${alias}.poolId = :${parameter}`, { [parameter]: poolId });
}

/**
 * Where the pool of a context comes from. The one rule behind {@link getActivePoolId},
 * {@link getReadPoolId} and {@link restrictToReadPool}:
 *
 * - `every`: a global context outside the Shop API reads every pool (only for reads).
 * - `pool`: the pool of the context's Store is known.
 * - `store`: the context has a Store which was loaded without its pool, such as a context built
 *   from a Channel alone, so the pool is read from the Store.
 * - `only`: the context has no Store, so it uses the only pool, if there is exactly one.
 */
type PoolSource =
    | { kind: 'every' }
    | { kind: 'pool'; poolId: ID }
    | { kind: 'store'; storeId: ID }
    | { kind: 'only' };

function poolSource(ctx: RequestContext, forRead: boolean): PoolSource {
    if (forRead && ctx.isGlobal && ctx.apiType !== 'shop') {
        return { kind: 'every' };
    }
    const poolId = ctx.pool?.id ?? ctx.store?.poolId;
    if (poolId != null) {
        return { kind: 'pool', poolId };
    }
    const storeId = ctx.store?.id;
    return storeId != null ? { kind: 'store', storeId } : { kind: 'only' };
}

/**
 * Limits the query to the rows of the given alias in the pool which a read in the given context
 * sees, by the same rule as {@link getReadPoolId}, but without a query of its own: a pool which
 * the context doesn't hold is read by a subquery. Where getReadPoolId throws, because the context
 * has no Store and there are several pools, the query finds no rows.
 *
 * @internal
 */
export function restrictToReadPool<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    ctx: RequestContext,
): SelectQueryBuilder<T> {
    const source = poolSource(ctx, true);
    switch (source.kind) {
        case 'every':
            return qb;
        case 'pool':
            return restrictToPool(qb, alias, source.poolId);
        case 'store': {
            const storeAlias = `${alias}__poolStore`;
            const parameter = `${alias}__poolStoreId`;
            const storePool = qb
                .subQuery()
                .select(`${storeAlias}.poolId`)
                .from(Store, storeAlias)
                .where(`${storeAlias}.id = :${parameter}`)
                .getQuery();
            return qb.andWhere(`${alias}.poolId = ${storePool}`, { [parameter]: source.storeId });
        }
        case 'only': {
            const poolAlias = `${alias}__onlyPool`;
            const countAlias = `${alias}__poolCount`;
            const poolCount = qb.subQuery().select('COUNT(*)').from(CustomerPool, countAlias).getQuery();
            const onlyPool = qb
                .subQuery()
                .select(`${poolAlias}.id`)
                .from(CustomerPool, poolAlias)
                .where(`${poolCount} = 1`)
                .getQuery();
            return qb.andWhere(`${alias}.poolId IN ${onlyPool}`);
        }
    }
}

const resolvedPoolIds = new WeakMap<RequestContext, Promise<ID>>();

/**
 * @description
 * The id of the {@link CustomerPool} whose accounts the given context acts on: the pool of its
 * Store. Every lookup of a Customer or a customer User by email address, every login, and every
 * new Customer uses this pool.
 *
 * The pool of a context built by the `RequestContextService` is loaded with its Store. A context
 * built another way, for example from a Channel alone, may have a Store without its pool, which is
 * then read from the database. A context without a Store, such as a global context in an
 * installation with several Stores or `RequestContext.empty()`, uses the only pool when there is
 * exactly one, and throws otherwise.
 *
 * Code which saves a Customer, or another {@link PoolScoped} entity, without the CustomerService
 * sets its pool with this:
 *
 * @example
 * ```ts
 * const customer = new Customer({ ...input, poolId: await getActivePoolId(ctx, this.connection) });
 * ```
 *
 * @docsCategory data-access
 * @docsPage Pool scope
 * @since 4.0.0
 */
export function getActivePoolId(ctx: RequestContext, connection: TransactionalConnection): Promise<ID> {
    const source = poolSource(ctx, false);
    if (source.kind === 'pool') {
        return Promise.resolve(source.poolId);
    }
    let resolved = resolvedPoolIds.get(ctx);
    if (!resolved) {
        resolved = resolvePoolId(ctx, connection, source);
        resolvedPoolIds.set(ctx, resolved);
        // A failed lookup is not cached, so a later call in the same context tries again.
        resolved.catch(() => resolvedPoolIds.delete(ctx));
    }
    return resolved;
}

/**
 * @description
 * The pool whose pool-scoped entities a read in the given context sees, or `undefined` for every
 * pool. A global context outside the Shop API reads every pool: a global administrator, or a job
 * working on global data. Any other context reads its own Store's pool, as
 * {@link getActivePoolId} gives it.
 *
 * @docsCategory data-access
 * @docsPage Pool scope
 * @since 4.0.0
 */
export async function getReadPoolId(
    ctx: RequestContext,
    connection: TransactionalConnection,
): Promise<ID | undefined> {
    if (poolSource(ctx, true).kind === 'every') {
        return undefined;
    }
    return getActivePoolId(ctx, connection);
}

async function resolvePoolId(
    ctx: RequestContext,
    connection: TransactionalConnection,
    source: PoolSource,
): Promise<ID> {
    if (source.kind === 'store') {
        const store = await connection
            .getRepository(ctx, Store)
            .findOne({ where: { id: source.storeId }, select: { id: true, poolId: true } });
        if (store?.poolId != null) {
            return store.poolId;
        }
    } else {
        // Two at most: only "exactly one" matters.
        const pools = await connection
            .getRepository(ctx, CustomerPool)
            .find({ select: { id: true }, take: 2 });
        if (pools.length === 1) {
            return pools[0].id;
        }
    }
    throw new InternalServerError('error.request-context-without-pool');
}

/**
 * @description
 * Whether the given pool-scoped entity is in the pool which a read in the given context sees (see
 * {@link getReadPoolId}).
 *
 * @docsCategory data-access
 * @docsPage Pool scope
 * @since 4.0.0
 */
export async function isInReadPool(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entity: { poolId: ID },
): Promise<boolean> {
    const poolId = await getReadPoolId(ctx, connection);
    return poolId == null || String(poolId) === String(entity.poolId);
}
