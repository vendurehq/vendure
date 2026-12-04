import { Permission } from '@vendure/common/lib/generated-types';

import { getAllPermissionsMetadata } from './constants';
import { PermissionDefinition, PermissionScope } from './permission-definition';

const cache = new WeakMap<PermissionDefinition[], Map<string, PermissionScope[]>>();

/**
 * The scopes at which a permission applies. `customPermissions` is
 * `authOptions.customPermissions`, which must be complete by the first call because the result
 * is cached per array. A permission with no definition applies at every scope, as a definition
 * without `scopes` does.
 */
export function getPermissionScopes(
    permission: Permission | string,
    customPermissions: PermissionDefinition[],
): readonly PermissionScope[] {
    let scopesByName = cache.get(customPermissions);
    if (!scopesByName) {
        scopesByName = new Map();
        for (const { name, scopes } of getAllPermissionsMetadata(customPermissions)) {
            // The first definition wins, so a custom one cannot widen a default permission
            if (!scopesByName.has(name)) {
                scopesByName.set(name, scopes);
            }
        }
        cache.set(customPermissions, scopesByName);
    }
    return scopesByName.get(permission) ?? ['global', 'store', 'seller'];
}

/**
 * Whether an assignment of the given scope kind grants the permission. A global assignment grants
 * every permission, whatever its tags, so the tags only limit Store and Seller assignments.
 */
export function permissionAppliesAt(
    permission: Permission | string,
    kind: PermissionScope,
    customPermissions: PermissionDefinition[],
): boolean {
    return kind === 'global' || getPermissionScopes(permission, customPermissions).includes(kind);
}
