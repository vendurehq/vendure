import { Permission } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { RequestContext } from '../../../api/common/request-context';
import type { StoreLink } from '../../../entity/store-link/store-link.entity';

import { InternalServerError } from '../../../common/error/errors';
import { getChannelAssignmentEntities } from '../../../entity/channel-assignment/channel-assignment-registry';
import { restrictToReadPool } from '../utils/pool-scope';

/**
 * Which roots of a kind of {@link StoreLink} a context may see, within its pool:
 *
 * - `all`: every root of the pool, or of every pool, that the context reads.
 * - `linked`: only the roots linked to the given Store.
 * - `none`: no root.
 *
 * @internal
 */
export type StoreLinkVisibility = { kind: 'all' } | { kind: 'linked'; storeId: ID } | { kind: 'none' };

/**
 * The kind of scope of a context, as far as the visibility of linked roots goes.
 *
 * @internal
 */
export type StoreLinkVisibilityScope = 'global' | 'store' | 'seller';

function getVisibilityScope(ctx: RequestContext): StoreLinkVisibilityScope {
    // TODO(v4-channels P4-3): return 'seller' in a Seller context, so that Seller admins see no buyer records.
    return ctx.isGlobal ? 'global' : 'store';
}

/**
 * The one rule for which linked roots a context may see:
 *
 * - A global context sees every root.
 * - A Store context sees the roots linked to the Store. The given permission, held in the Store,
 *   shows every root of the Store's pool.
 * - A Seller context sees none.
 * - Other APIs (the Shop API, a custom API) see every root of the pool: they find one by its owner
 *   or an identifier, not by browsing.
 *
 * @internal
 */
export function getStoreLinkVisibility(
    ctx: RequestContext,
    readPoolPermission: Permission,
    scope: StoreLinkVisibilityScope = getVisibilityScope(ctx),
): StoreLinkVisibility {
    if (scope === 'seller') {
        return { kind: 'none' };
    }
    if (ctx.apiType !== 'admin' || scope === 'global') {
        return { kind: 'all' };
    }
    if (ctx.userHasPermissions([readPoolPermission])) {
        return { kind: 'all' };
    }
    return { kind: 'linked', storeId: ctx.storeId };
}

/**
 * Returns the options with which a StoreLink subclass was registered.
 *
 * @internal
 */
export function getStoreLinkOptions(linkEntity: Type<StoreLink>) {
    const options = getChannelAssignmentEntities().get(linkEntity);
    if (!options || options.scope !== 'store' || options.storage !== 'entity') {
        throw new InternalServerError(
            `${linkEntity.name} is not declared with @StoreAssignmentEntity() and storage: 'entity'`,
        );
    }
    return options;
}

/**
 * Applies a visibility to a query of roots, whose alias is given.
 *
 * @internal
 */
export function applyStoreLinkVisibility<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    rootAlias: string,
    linkEntity: Type<StoreLink>,
    visibility: StoreLinkVisibility,
): SelectQueryBuilder<T> {
    if (visibility.kind === 'none') {
        return qb.andWhere('1 = 0');
    }
    if (visibility.kind === 'all') {
        return qb;
    }
    const { entityProperty } = getStoreLinkOptions(linkEntity);
    const linkAlias = `${rootAlias}__storeLink`;
    const storeIdParameter = `${rootAlias}__linkedStoreId`;
    const linked = qb
        .subQuery()
        .select('1')
        .from(linkEntity, linkAlias)
        .where(`${linkAlias}.${entityProperty}Id = ${rootAlias}.id`)
        .andWhere(`${linkAlias}.storeId = :${storeIdParameter}`)
        .getQuery();
    return qb.andWhere(`EXISTS ${linked}`, { [storeIdParameter]: visibility.storeId });
}

/**
 * @description
 * Options for {@link restrictToVisibleInStore}.
 *
 * @docsCategory data-access
 * @docsPage Store links
 * @since 4.0.0
 */
export interface VisibleInStoreOptions {
    /**
     * @description
     * The {@link StoreLink} subclass which links the roots to Stores.
     */
    linkEntity: Type<StoreLink>;
    /**
     * @description
     * The permission which, held in the Store, shows every root of the Store's pool.
     */
    readPoolPermission: Permission;
}

/**
 * @description
 * Limits a query of a {@link PoolScoped} root entity with Store links, whose alias is given, to
 * the roots which the context may see:
 *
 * - only the context's pool, or every pool in a global context outside the Shop API;
 * - in a Store context of the Admin API, only the roots linked to the Store, unless the
 *   administrator has `readPoolPermission` there.
 *
 * A record which hangs off a root has no scope of its own: join its root and pass the root's alias.
 *
 * @example
 * ```ts
 * const qb = this.connection.getRepository(ctx, BuyerAccount).createQueryBuilder('account');
 * restrictToVisibleInStore(ctx, qb, 'account', {
 *     linkEntity: BuyerAccountStore,
 *     readPoolPermission: readPoolBuyerAccounts.Permission,
 * });
 * ```
 *
 * @docsCategory data-access
 * @docsPage Store links
 * @since 4.0.0
 */
export function restrictToVisibleInStore<T extends ObjectLiteral>(
    ctx: RequestContext,
    qb: SelectQueryBuilder<T>,
    rootAlias: string,
    options: VisibleInStoreOptions,
): SelectQueryBuilder<T> {
    // Checked for every context, so that a misdeclared link entity does not fail for Store administrators only.
    getStoreLinkOptions(options.linkEntity);
    restrictToReadPool(qb, rootAlias, ctx);
    const visibility = getStoreLinkVisibility(ctx, options.readPoolPermission);
    return applyStoreLinkVisibility(qb, rootAlias, options.linkEntity, visibility);
}
