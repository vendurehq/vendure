import { OwnerInput, OwnerKind, RoleAssignmentInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { EntityOwner } from '../../../connection/types';

import { getOwnerOf, isSameOwner } from './owner-scope';

/**
 * @description
 * A Role and the scope it is granted at, as {@link RoleAssignmentService} takes and the
 * {@link RoleAssignmentEvent} reports them.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface RoleAssignmentPair {
    roleId: ID;
    /** The scope of the assignment: global, a Store or a Seller */
    scope: EntityOwner;
}

/**
 * @description
 * The scope an `OwnerInput` names. Throws a `UserInputError` when the ids do not match the kind:
 * a Store scope needs `storeId` only, a Seller scope `sellerId` only, and a global scope neither.
 *
 * @internal
 */
export function scopeFromInput(input: OwnerInput): EntityOwner {
    const { kind, storeId, sellerId } = input;
    if (kind === OwnerKind.GLOBAL && storeId == null && sellerId == null) {
        return { kind: 'global' };
    }
    if (kind === OwnerKind.STORE && storeId != null && sellerId == null) {
        return { kind: 'store', storeId };
    }
    if (kind === OwnerKind.SELLER && sellerId != null && storeId == null) {
        return { kind: 'seller', sellerId };
    }
    throw new UserInputError('error.role-assignment-scope-invalid', { kind });
}

/**
 * @description
 * The pair of a `RoleAssignmentInput`, see {@link scopeFromInput}.
 *
 * @internal
 */
export function pairFromInput(input: RoleAssignmentInput): RoleAssignmentPair {
    return { roleId: input.roleId, scope: scopeFromInput(input.scope) };
}

/**
 * @description
 * The pair a deprecated input which names no scope makes for a Role: the `roleIds` inputs,
 * `assignRoleToAdministrator`, and the global Roles in the `roles` an external authentication
 * strategy returns. In a global context the Role is assigned globally. In a request in a Store it is assigned
 * in that Store, and in a Seller context for its Seller. The SuperAdmin Role is always assigned
 * globally, the only scope it may be assigned at. A Role owned by a Store can only be assigned in
 * that Store, so in a global context it needs the explicit `scope` input.
 *
 * @internal
 */
export function getDeprecatedInputPair(
    ctx: RequestContext,
    roleId: ID,
    superAdminRoleId: ID,
): RoleAssignmentPair {
    if (ctx.isGlobal || idsAreEqual(roleId, superAdminRoleId)) {
        return { roleId, scope: { kind: 'global' } };
    }
    if (ctx.isSellerContext) {
        return { roleId, scope: { kind: 'seller', sellerId: ctx.sellerId } };
    }
    return { roleId, scope: { kind: 'store', storeId: ctx.storeId } };
}

/**
 * @description
 * Whether a Role with the given owner may be assigned at the scope at all, whoever assigns it: a
 * global Role at every scope, a Role owned by a Store or Seller at that scope only.
 *
 * @internal
 */
export function ownerAllowsScope(role: Owned, scope: EntityOwner): boolean {
    const owner = getOwnerOf(role);
    return owner.kind === 'global' || isSameOwner(owner, scope);
}

/**
 * @description
 * The scope of a role assignment, from its `storeId` and `sellerId` columns.
 *
 * @internal
 */
export function getAssignmentScope(assignment: { storeId?: ID | null; sellerId?: ID | null }): EntityOwner {
    return getOwnerOf({
        ownerStoreId: assignment.storeId ?? null,
        ownerSellerId: assignment.sellerId ?? null,
    });
}

/**
 * @description
 * The pairs with duplicates removed.
 *
 * @internal
 */
export function dedupePairs(pairs: RoleAssignmentPair[]): RoleAssignmentPair[] {
    return pairs.filter(
        (pair, index) =>
            pairs.findIndex(
                other => idsAreEqual(other.roleId, pair.roleId) && isSameOwner(other.scope, pair.scope),
            ) === index,
    );
}
