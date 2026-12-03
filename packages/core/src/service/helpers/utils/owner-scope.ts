import { OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { EntityOwner } from '../../../connection/types';

/**
 * The owner columns of an {@link Owned} entity.
 */
export interface OwnerColumnValues {
    ownerStoreId: ID | null;
    ownerSellerId: ID | null;
}

/**
 * True if the context reads the entities of every owner: a global context on the Admin API. A Shop
 * API request in the default Channel is the default Store's shop, so it does not.
 */
function readsEveryOwner(ctx: RequestContext): boolean {
    return ctx.isGlobal && ctx.apiType !== 'shop';
}

/**
 * @description
 * The owners whose entities can be read in the context: every owner in a global Admin API context
 * (`undefined`, so no owner filter is applied), and otherwise the global entities and those of the
 * context's Store, if it has one.
 *
 * @internal
 */
export function getReadableOwners(ctx: RequestContext): EntityOwner[] | undefined {
    if (readsEveryOwner(ctx)) {
        return undefined;
    }
    const storeId = ctx.store?.id;
    return storeId == null ? [{ kind: 'global' }] : [{ kind: 'global' }, { kind: 'store', storeId }];
}

/**
 * @description
 * The owner of an entity created in the context, when no owner is given: global in a global
 * context, and the context's Store otherwise.
 *
 * @internal
 */
export function getDefaultCreateOwner(ctx: RequestContext): OwnerColumnValues {
    return {
        ownerStoreId: ctx.isGlobal ? null : ctx.storeId,
        ownerSellerId: null,
    };
}

/**
 * @description
 * True if the entity's base data may be edited in the context without a global permission: in a
 * global context, or when the context's Store owns the entity.
 *
 * @internal
 */
export function canEditOwned(ctx: RequestContext, entity: Owned): boolean {
    if (ctx.isGlobal) {
        return true;
    }
    return (
        entity.ownerSellerId == null &&
        entity.ownerStoreId != null &&
        idsAreEqual(entity.ownerStoreId, ctx.storeId)
    );
}

/**
 * @description
 * The owner of an entity as the Admin API `Owner` type returns it.
 *
 * @internal
 */
export function toOwnerResult(entity: Owned): { kind: OwnerKind; storeId: ID | null } {
    // TODO(v4-channels P4-1): add a SELLER owner kind to the Admin API once Seller contexts can create rows.
    if (entity.ownerSellerId != null) {
        throw new InternalServerError('error.seller-owner-not-supported');
    }
    return entity.ownerStoreId != null
        ? { kind: OwnerKind.STORE, storeId: entity.ownerStoreId }
        : { kind: OwnerKind.GLOBAL, storeId: null };
}

/**
 * @description
 * True if the entity can be read in the context, as {@link getReadableOwners} defines it.
 *
 * @internal
 */
export function isReadableOwned(ctx: RequestContext, entity: Owned): boolean {
    if (readsEveryOwner(ctx)) {
        return true;
    }
    if (entity.ownerSellerId != null) {
        return false;
    }
    if (entity.ownerStoreId == null) {
        return true;
    }
    const storeId = ctx.store?.id;
    return storeId != null && idsAreEqual(entity.ownerStoreId, storeId);
}

/**
 * @description
 * True if the entity is owned globally, or by the owner of the other entity. For example, a
 * Product uses global option groups or those of its own owner.
 *
 * @internal
 */
export function isOwnedBySameOwnerOrGlobal(entity: Owned, other: Owned): boolean {
    if (entity.ownerStoreId == null && entity.ownerSellerId == null) {
        return true;
    }
    const sameId = (a: ID | null, b: ID | null) => (a == null ? b == null : b != null && idsAreEqual(a, b));
    return (
        sameId(entity.ownerStoreId, other.ownerStoreId) && sameId(entity.ownerSellerId, other.ownerSellerId)
    );
}
