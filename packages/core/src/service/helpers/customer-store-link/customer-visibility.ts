import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import type { RequestContext } from '../../../api/common/request-context';
import type { TransactionalConnection } from '../../../connection/transactional-connection';
import type { EntityOwner } from '../../../connection/types';
import { CustomerStore } from '../../../entity/customer-store/customer-store.entity';
import {
    applyStoreLinkVisibility,
    getStoreLinkVisibility,
    StoreLinkVisibility,
} from '../store-link/store-link-visibility';

/**
 * Which Customers an administrator may see. The pool of the context limits them too, which the
 * callers apply separately (see `pool-scope.ts`). See {@link StoreLinkVisibility}.
 *
 * @internal
 */
export type CustomerVisibility = StoreLinkVisibility;

/**
 * The visibility rule of {@link getStoreLinkVisibility} for Customers, which the
 * `ReadPoolCustomers` permission opens to the whole pool.
 *
 * @internal
 */
export function getCustomerVisibility(ctx: RequestContext, scope?: EntityOwner['kind']): CustomerVisibility {
    return getStoreLinkVisibility(ctx, Permission.ReadPoolCustomers, scope);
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
    return applyStoreLinkVisibility(qb, customerAlias, CustomerStore, getCustomerVisibility(ctx));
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
