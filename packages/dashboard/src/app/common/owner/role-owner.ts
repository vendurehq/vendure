import {
    hasAllowedPermissionInScope,
    type PermissionScopesByName,
    type UserScopes,
} from '@/vdb/utils/scope-permissions.js';
import { permissionAppliesAt, RoleScope, toRoleScope } from '@/vdb/utils/scope-permissions.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * The owner kinds a new Role can have: shared (global), a Store, or a Seller.
 */
export type RoleOwnerKind = RoleScope['kind'];

/**
 * The owners the active user may give a new Role: shared, and the Stores and Sellers, each
 * `'ALL'` or a list of ids.
 */
export interface RoleOwnerChoices {
    shared: boolean;
    storeIds: 'ALL' | string[];
    sellerIds: 'ALL' | string[];
}

const CREATE_ROLE = ['CreateRole'];

/**
 * The owners the active user may give a new Role, by the server's rule: the user holds
 * `CreateRole` at the owner's scope. A global `CreateRole` allows every owner.
 */
export function getRoleOwnerChoices(
    scopes: UserScopes | undefined,
    scopesByName: PermissionScopesByName,
): RoleOwnerChoices {
    if (hasAllowedPermissionInScope(scopes, { kind: 'GLOBAL' }, CREATE_ROLE, scopesByName)) {
        return { shared: true, storeIds: 'ALL', sellerIds: 'ALL' };
    }
    const mayCreateAt = (scope: DashboardScope) =>
        hasAllowedPermissionInScope(scopes, scope, CREATE_ROLE, scopesByName);
    return {
        shared: false,
        storeIds: (scopes?.stores ?? [])
            .map(entry => entry.storeId)
            .filter(storeId => mayCreateAt({ kind: 'STORE', storeId })),
        sellerIds: (scopes?.sellers ?? [])
            .map(entry => entry.sellerId)
            .filter(sellerId => mayCreateAt({ kind: 'SELLER', sellerId })),
    };
}

/**
 * The owner kinds offered for a new Role, in the picker's order.
 */
export function roleOwnerKinds(choices: RoleOwnerChoices): RoleOwnerKind[] {
    const has = (ids: 'ALL' | string[]) => ids === 'ALL' || ids.length > 0;
    return [
        ...(choices.shared ? (['GLOBAL'] as const) : []),
        ...(has(choices.storeIds) ? (['STORE'] as const) : []),
        ...(has(choices.sellerIds) ? (['SELLER'] as const) : []),
    ];
}

/**
 * True when the active user has more than one owner to choose from.
 */
export function canChooseRoleOwner(choices: RoleOwnerChoices): boolean {
    if (choices.shared || choices.storeIds === 'ALL' || choices.sellerIds === 'ALL') {
        return true;
    }
    return choices.storeIds.length + choices.sellerIds.length > 1;
}

/**
 * The owner a new Role starts with. It never comes from the Dashboard's scope:
 * - shared, for a user who may create shared Roles;
 * - the only Store or Seller where the user may create Roles;
 * - otherwise none: the user picks the Store or Seller.
 */
export function getDefaultRoleOwner(choices: RoleOwnerChoices): RoleScope | undefined {
    if (choices.shared) {
        return { kind: 'GLOBAL' };
    }
    if (canChooseRoleOwner(choices)) {
        return undefined;
    }
    const [storeId] = choices.storeIds === 'ALL' ? [] : choices.storeIds;
    const [sellerId] = choices.sellerIds === 'ALL' ? [] : choices.sellerIds;
    if (storeId) {
        return { kind: 'STORE', storeId };
    }
    return sellerId ? { kind: 'SELLER', sellerId } : undefined;
}

/**
 * The owner a new Role gets from the active scope, as the server picks it: a global Role in a
 * global context, else the Seller or Store of the scope.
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
 * The owner picked when the owner kind is switched. `undefined` means "use the default owner",
 * which is returned when the default owner is of that kind. Otherwise it is a Store or Seller
 * still to be picked.
 */
export function ownerForKind(
    kind: RoleOwnerKind,
    defaultOwner: RoleScope | undefined,
): RoleScope | undefined {
    return defaultOwner?.kind === kind ? undefined : { kind };
}
