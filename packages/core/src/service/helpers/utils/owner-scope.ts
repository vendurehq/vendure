import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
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
 * @description
 * The owners whose entities can be read in the context: every owner in a global context
 * (`undefined`, so no owner filter is applied), and otherwise the global entities and those of the
 * context's Store.
 *
 * @internal
 */
export function getReadableOwners(ctx: RequestContext): EntityOwner[] | undefined {
    if (ctx.isGlobal) {
        return undefined;
    }
    return [{ kind: 'global' }, { kind: 'store', storeId: ctx.storeId }];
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
export function toOwnerResult(entity: Owned): { kind: 'GLOBAL' | 'STORE'; storeId: ID | null } {
    return entity.ownerStoreId != null
        ? { kind: 'STORE', storeId: entity.ownerStoreId }
        : { kind: 'GLOBAL', storeId: null };
}

/**
 * @description
 * True if the entity can be read in the context, as {@link getReadableOwners} defines it.
 *
 * @internal
 */
export function isReadableOwned(ctx: RequestContext, entity: Owned): boolean {
    if (ctx.isGlobal) {
        return true;
    }
    if (entity.ownerSellerId != null) {
        return false;
    }
    return entity.ownerStoreId == null || idsAreEqual(entity.ownerStoreId, ctx.storeId);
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
