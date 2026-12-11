import { hasAllowedPermissionInScope } from '@/vdb/utils/permissions-in-store.js';
import { useCallback } from 'react';

import { useAuth } from './use-auth.js';
import { usePermissionScopesByName } from './use-permission-scopes-by-name.js';
import { useScope } from './use-scope.js';

/**
 * @description
 * The return value of {@link usePermissions}.
 *
 * @docsCategory hooks
 * @docsPage usePermissions
 * @since 4.0.0
 */
export interface UsePermissionsResult {
    /**
     * @description
     * Whether the active user has any of the given permissions in the active scope.
     * Answers `false` until the permissions have loaded.
     */
    hasPermissions: (permissions: string[]) => boolean;
    /**
     * @description
     * `false` until the permissions of the active user are known. Use it to tell a
     * missing permission from one that has not loaded yet, e.g. to keep the place of a
     * control that may appear.
     *
     * @since 4.0.0
     */
    permissionsLoaded: boolean;
    /**
     * @description
     * Whether the active user has any of the given permissions through a global role assignment,
     * whatever the active scope. Use it for a control which changes something every Store shares,
     * such as a settings store field with the `global` scope, which a Store or Seller role
     * assignment may not write. Answers `false` until the permissions have loaded.
     *
     * @since 4.0.0
     */
    hasGlobalPermissions: (permissions: string[]) => boolean;
}

/**
 * @description
 * Returns a `hasPermissions` function that can be used to determine whether the active user
 * has one of the given permissions in the active scope (see {@link useScope}): through a global
 * role assignment, or one in the Store of a Store scope, or for the Seller of a Seller scope. A
 * global scope checks only the global role assignments. `permissionsLoaded` tells whether the
 * permissions have loaded.
 *
 * The list is read as the server reads the permissions of an operation. An aggregate permission
 * such as `UpdateSettings`, listed together with specific permissions, counts in the Store only if
 * all of those apply to a Store. So `['UpdateSettings', 'UpdateGlobalSettings']` needs a global
 * role assignment, because `UpdateGlobalSettings` only applies globally.
 *
 * @example
 * ```tsx
 * const { hasPermissions, permissionsLoaded } = usePermissions();
 *
 * const canReadStore = hasPermissions(['ReadStore']);
 * // false while loading, then the answer
 * const showSkeleton = !permissionsLoaded;
 * ```
 *
 * @docsCategory hooks
 * @docsPage usePermissions
 * @docsWeight 0
 * @since 3.3.0
 */
export function usePermissions(): UsePermissionsResult {
    const { scopes } = useAuth();
    const { scope } = useScope();
    const scopesByName = usePermissionScopesByName();
    const kind = scope?.kind;
    const storeId = scope?.storeId;
    const sellerId = scope?.sellerId;

    const hasPermissions = useCallback(
        (permissions: string[]) => {
            if (permissions.length === 0) {
                return true;
            }
            const checkScope = kind ? { kind, storeId, sellerId } : undefined;
            return hasAllowedPermissionInScope(scopes, checkScope, permissions, scopesByName);
        },
        [scopes, kind, storeId, sellerId, scopesByName],
    );

    // `hasPermissions` answers false until the scopes of the administrator have loaded.
    // This tells that apart from a missing permission.
    const permissionsLoaded = scopes !== undefined;

    const hasGlobalPermissions = useCallback(
        (permissions: string[]) =>
            permissions.length === 0 ||
            hasAllowedPermissionInScope(scopes, undefined, permissions, scopesByName),
        [scopes, scopesByName],
    );

    return { hasPermissions, permissionsLoaded, hasGlobalPermissions };
}
