import { Permission } from '@vendure/common/lib/generated-types';

import type { EntityOwner } from '../connection/types';

import { getAllPermissionsMetadata } from './constants';
import { ALL_PERMISSION_SCOPES, PermissionDefinition } from './permission-definition';

/**
 * Each of these stands in for a number of specific permissions in `@Allow()` lists.
 */
const AGGREGATE_PERMISSION = /^(Create|Read|Update|Delete)(Catalog|Settings)$/;

/**
 * Permissions which say who the user is rather than which operation is guarded.
 */
const NON_OPERATION_PERMISSIONS: string[] = ['Authenticated', 'SuperAdmin', 'Owner', 'Public'];

/**
 * @description
 * The scopes at which a permission applies. `customPermissions` is
 * `authOptions.customPermissions`. A permission with no definition applies at every scope, as a
 * definition without `scopes` does.
 *
 * @internal
 */
export function getPermissionScopes(
    permission: Permission | string,
    customPermissions: PermissionDefinition[],
): ReadonlyArray<EntityOwner['kind']> {
    return getScopesByName(customPermissions).get(permission) ?? ALL_PERMISSION_SCOPES;
}

/**
 * The scopes of every permission by name, cached per `customPermissions` array: the permission
 * checks of every request read them. The array's length is part of the key, because plugins add
 * their permissions to it while the config is being built.
 */
const scopesByNameCache = new WeakMap<
    PermissionDefinition[],
    { length: number; scopes: Map<string, ReadonlyArray<EntityOwner['kind']>> }
>();

function getScopesByName(
    customPermissions: PermissionDefinition[],
): Map<string, ReadonlyArray<EntityOwner['kind']>> {
    const cached = scopesByNameCache.get(customPermissions);
    if (cached && cached.length === customPermissions.length) {
        return cached.scopes;
    }
    const scopes = new Map(
        getAllPermissionsMetadata(customPermissions).map(m => [m.name, m.scopes] as const),
    );
    scopesByNameCache.set(customPermissions, { length: customPermissions.length, scopes });
    return scopes;
}

/**
 * @description
 * Whether an assignment of the given scope kind grants the permission. A global assignment grants
 * every permission, whatever its tags, so the tags only limit Store and Seller assignments.
 *
 * @internal
 */
export function permissionAppliesAt(
    permission: Permission | string,
    kind: EntityOwner['kind'],
    customPermissions: PermissionDefinition[],
): boolean {
    return kind === 'global' || getPermissionScopes(permission, customPermissions).includes(kind);
}

/**
 * @description
 * The permissions of an `@Allow()` list which grant the operation to an assignment of the given
 * scope kind. An aggregate permission (`Catalog`, `Settings`) which is listed together with specific
 * permissions only grants the operation where all of those apply. For example,
 * `[UpdateSettings, UpdateGlobalSettings]` gives a Store assignment nothing.
 *
 * An aggregate which is listed alone is limited only by its own tags.
 *
 * @internal
 */
export function allowedPermissionsAt(
    allowList: Permission[],
    kind: EntityOwner['kind'],
    customPermissions: PermissionDefinition[],
): Permission[] {
    const appliesAt = (permission: Permission) => permissionAppliesAt(permission, kind, customPermissions);
    const specificPermissionsApply = allowList
        .filter(p => !AGGREGATE_PERMISSION.test(p) && !NON_OPERATION_PERMISSIONS.includes(p))
        .every(appliesAt);
    return allowList.filter(p => appliesAt(p) && (specificPermissionsApply || !AGGREGATE_PERMISSION.test(p)));
}
