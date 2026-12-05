import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import type { RequestContext } from '../../../api/common/request-context';
import type { TransactionalConnection } from '../../../connection/transactional-connection';

import { CustomerStore } from '../../../entity/customer-store/customer-store.entity';

/**
 * Which Customers an administrator may see. The pool of the context limits them too, which the
 * callers apply separately (see `pool-scope.ts`):
 *
 * - `all`: every Customer of the pool, or of every pool, that the context reads.
 * - `linked`: only the Customers linked to the given Store (see {@link CustomerStore}).
 * - `none`: no Customer.
 *
 * @internal
 */
export type CustomerVisibility = { kind: 'all' } | { kind: 'linked'; storeId: ID } | { kind: 'none' };

/**
 * The kind of scope of a context, as far as the visibility of Customers goes.
 *
 * @internal
 */
export type CustomerVisibilityScope = 'global' | 'store' | 'seller';

function getVisibilityScope(ctx: RequestContext): CustomerVisibilityScope {
    // TODO(v4-channels P4-3): return 'seller' in a Seller context, so that Seller admins see no Customer records.
    return ctx.isGlobal ? 'global' : 'store';
}

/**
 * The one rule for which Customers an administrator may see:
 *
 * - A global context sees every Customer.
 * - A Store context sees the Customers linked to the Store. The `ReadPoolCustomers` permission,
 *   held in the Store, shows every Customer of the Store's pool.
 * - A Seller context sees no Customer.
 * - Other APIs (the Shop API, a custom API) see every Customer of the pool: they find a Customer
 *   by its User or email address, not by browsing.
 *
 * @internal
 */
export function getCustomerVisibility(
    ctx: RequestContext,
    scope: CustomerVisibilityScope = getVisibilityScope(ctx),
): CustomerVisibility {
    if (scope === 'seller') {
        return { kind: 'none' };
    }
    if (ctx.apiType !== 'admin' || scope === 'global') {
        return { kind: 'all' };
    }
    if (ctx.userHasPermissions([Permission.ReadPoolCustomers])) {
        return { kind: 'all' };
    }
    return { kind: 'linked', storeId: ctx.storeId };
}

/**
 * Limits a query of Customers, whose alias is given, to those the context may see.
 *
 * @internal
 */
export function restrictToVisibleCustomers<T extends ObjectLiteral>(
    ctx: RequestContext,
    qb: SelectQueryBuilder<T>,
    customerAlias: string,
): SelectQueryBuilder<T> {
    const visibility = getCustomerVisibility(ctx);
    if (visibility.kind === 'none') {
        return qb.andWhere('1 = 0');
    }
    if (visibility.kind === 'all') {
        return qb;
    }
    const linkAlias = `${customerAlias}__storeLink`;
    const storeIdParameter = `${customerAlias}__linkedStoreId`;
    const linked = qb
        .subQuery()
        .select('1')
        .from(CustomerStore, linkAlias)
        .where(`${linkAlias}.customerId = ${customerAlias}.id`)
        .andWhere(`${linkAlias}.storeId = :${storeIdParameter}`)
        .getQuery();
    return qb.andWhere(`EXISTS ${linked}`, { [storeIdParameter]: visibility.storeId });
}

/**
 * Whether the context may see the Customer of the given id. The pool is not checked here.
 *
 * @internal
 */
export async function isCustomerVisible(
    ctx: RequestContext,
    connection: TransactionalConnection,
    customerId: ID,
): Promise<boolean> {
    const visibility = getCustomerVisibility(ctx);
    if (visibility.kind !== 'linked') {
        return visibility.kind === 'all';
    }
    return connection
        .getRepository(ctx, CustomerStore)
        .exists({ where: { customerId, storeId: visibility.storeId } });
}

/**
 * Joins the Customers of a query, whose alias is given, to their link to the Store, so that only
 * the Customers linked to the Store remain.
 *
 * @internal
 */
export function joinLinkedToStore<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    customerAlias: string,
    storeId: ID,
): SelectQueryBuilder<T> {
    const linkAlias = `${customerAlias}__linkedStore`;
    const storeIdParameter = `${customerAlias}__linkedStoreId`;
    return qb.innerJoin(
        CustomerStore,
        linkAlias,
        `${linkAlias}.customerId = ${customerAlias}.id AND ${linkAlias}.storeId = :${storeIdParameter}`,
        { [storeIdParameter]: storeId },
    );
}
