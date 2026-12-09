import type { PermissionScopesByName } from '@/vdb/utils/permissions-in-store.js';
import { permissionAppliesAt, RoleScope, toRoleScope } from '@/vdb/utils/role-grants.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The owner kinds a new Role can have: shared (global), a Store, or a Seller.
 */
export type RoleOwnerKind = RoleScope['kind'];

/**
 * The owner a new Role gets from the active scope, as the server picks it: a global Role in a
 * global context (while Channel exists, also in the default Store), else the Seller or Store of
 * the scope.
 */
export function ownerFromActiveScope(
    scope: DashboardScope | undefined,
    isGlobal: boolean,
): RoleScope | undefined {
    return isGlobal ? { kind: 'GLOBAL' } : toRoleScope(scope);
}

/**
 * The scope a Role is created in so that it gets the owner: the global scope, the Store, or the
 * Seller (without a Store). Undefined while a Store or Seller owner is not picked yet.
 */
export function creationScopeForOwner(owner: RoleScope): DashboardScope | undefined {
    if (owner.kind === 'GLOBAL') {
        return { kind: 'GLOBAL' };
    }
    if (owner.kind === 'STORE') {
        return owner.storeId ? { kind: 'STORE', storeId: owner.storeId } : undefined;
    }
    return owner.sellerId ? { kind: 'SELLER', sellerId: owner.sellerId } : undefined;
}

/**
 * True when the owner names its Store or Seller, so the Role can be created.
 */
export function isCompleteOwner(owner: RoleScope | undefined): owner is RoleScope {
    return !!owner && !!creationScopeForOwner(owner);
}

/**
 * The permissions which apply for the owner kind. A permission ticked for another owner kind and
 * then hidden by the grid would make the server refuse the Role.
 */
export function permissionsForOwner(
    permissions: readonly string[],
    kind: RoleOwnerKind,
    scopesByName: PermissionScopesByName,
): string[] {
    return permissions.filter(permission => permissionAppliesAt(permission, kind, scopesByName));
}

/**
 * The owner picked when the owner kind is switched: the active scope's owner when it is of that
 * kind, otherwise a Store or Seller still to be picked.
 */
export function ownerForKind(kind: RoleOwnerKind, activeOwner: RoleScope | undefined): RoleScope | undefined {
    return activeOwner?.kind === kind ? undefined : { kind };
}
