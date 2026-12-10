import { OwnerInput, OwnerKind, RoleAssignmentInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';

/**
 * @description
 * The scope of a {@link RoleAssignment} as its column values: both null for a global
 * assignment, `storeId` for a Store assignment, and `sellerId` for a Seller assignment.
 *
 * @docsCategory auth
 * @since 4.0.0
 */
export interface RoleAssignmentScope {
    storeId: ID | null;
    sellerId: ID | null;
}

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
    scope: RoleAssignmentScope;
}

/**
 * @description
 * The global scope: an assignment with neither a Store nor a Seller.
 *
 * @internal
 */
export const GLOBAL_SCOPE: Readonly<RoleAssignmentScope> = Object.freeze({ storeId: null, sellerId: null });

/**
 * @description
 * The scope an `OwnerInput` names. Throws a `UserInputError` when the ids do not match the kind:
 * a Store scope needs `storeId` only, a Seller scope `sellerId` only, and a global scope neither.
 *
 * @internal
 */
export function scopeFromInput(input: OwnerInput): RoleAssignmentScope {
    const { kind, storeId, sellerId } = input;
    if (kind === OwnerKind.GLOBAL && storeId == null && sellerId == null) {
        return { ...GLOBAL_SCOPE };
    }
    if (kind === OwnerKind.STORE && storeId != null && sellerId == null) {
        return { storeId, sellerId: null };
    }
    if (kind === OwnerKind.SELLER && sellerId != null && storeId == null) {
        return { storeId: null, sellerId };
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
 * The scope as the Admin API `Owner` type describes it.
 *
 * @internal
 */
export function scopeToOwner(scope: RoleAssignmentScope): {
    kind: OwnerKind;
    storeId: ID | null;
    sellerId: ID | null;
} {
    if (scope.sellerId != null) {
        return { kind: OwnerKind.SELLER, storeId: null, sellerId: scope.sellerId };
    }
    if (scope.storeId != null) {
        return { kind: OwnerKind.STORE, storeId: scope.storeId, sellerId: null };
    }
    return { kind: OwnerKind.GLOBAL, storeId: null, sellerId: null };
}

/**
 * @description
 * The pair a deprecated input which names no scope makes for a Role: the `roleIds` inputs,
 * `assignRoleToAdministrator`, and the global Roles in the `roles` an external authentication
 * strategy returns. In a request to the default Channel the Role is assigned globally, as
 * `migrateRoleAssignmentData()` migrates the v3 grants on the default Channel by default: in v3 those
 * applied to everything the default Channel saw. In a request to any other Channel it is assigned
 * in that Channel's Store, as in v3, and in a Seller context for its Seller. The SuperAdmin Role is always assigned globally, the only scope
 * it may be assigned at, as it applied everywhere in v3. A Role owned by a Store can only be
 * assigned in that Store, so in the default Channel it needs the explicit `scope` input.
 *
 * @internal
 */
export function getDeprecatedInputPair(
    ctx: RequestContext,
    roleId: ID,
    superAdminRoleId: ID,
): RoleAssignmentPair {
    if (ctx.isGlobal || idsAreEqual(roleId, superAdminRoleId)) {
        return { roleId, scope: { ...GLOBAL_SCOPE } };
    }
    if (ctx.isSellerContext) {
        return { roleId, scope: { storeId: null, sellerId: ctx.sellerId } };
    }
    return { roleId, scope: { storeId: ctx.storeId, sellerId: null } };
}

/**
 * @description
 * True if both scopes are the same: both global, the same Store, or the same Seller.
 *
 * @internal
 */
export function scopesAreEqual(a: RoleAssignmentScope, b: RoleAssignmentScope): boolean {
    const same = (x: ID | null, y: ID | null) => (x == null ? y == null : y != null && idsAreEqual(x, y));
    return same(a.storeId, b.storeId) && same(a.sellerId, b.sellerId);
}

/**
 * @description
 * True if the scope is global.
 *
 * @internal
 */
export function isGlobalScope(scope: RoleAssignmentScope): boolean {
    return scope.storeId == null && scope.sellerId == null;
}

/**
 * @description
 * Whether a Role with the given owner may be assigned at the scope at all, whoever assigns it: a
 * global Role at every scope, a Role owned by a Store or Seller at that scope only.
 *
 * @internal
 */
export function ownerAllowsScope(role: Owned, scope: RoleAssignmentScope): boolean {
    if (role.ownerStoreId == null && role.ownerSellerId == null) {
        return true;
    }
    return scopesAreEqual({ storeId: role.ownerStoreId, sellerId: role.ownerSellerId }, scope);
}

/**
 * @description
 * The owner of a Role as a scope: the scope at which the Role CRUD permissions gate reading,
 * updating and deleting it.
 *
 * @internal
 */
export function getRoleOwnerScope(role: Owned): RoleAssignmentScope {
    return { storeId: role.ownerStoreId, sellerId: role.ownerSellerId };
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
                other => idsAreEqual(other.roleId, pair.roleId) && scopesAreEqual(other.scope, pair.scope),
            ) === index,
    );
}
