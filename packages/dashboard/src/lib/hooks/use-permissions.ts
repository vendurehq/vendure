import { hasAllowedPermissionInScope } from '@/vdb/utils/permissions-in-store.js';
import { useCallback } from 'react';

import { useAuth } from './use-auth.js';
import { usePermissionScopesByName } from './use-permission-scopes-by-name.js';
import { useScope } from './use-scope.js';

/**
 * @description
 * Returns a `hasPermissions` function that can be used to determine whether the active user
 * has one of the given permissions in the active scope (see {@link useScope}): through a global
 * role assignment, or one in the Store of a Store scope, or for the Seller of a Seller scope. A
 * global scope checks only the global role assignments.
 *
 * The list is read as the server reads the permissions of an operation. An aggregate permission
 * such as `UpdateSettings`, listed together with specific permissions, counts in the Store only if
 * all of those apply to a Store. So `['UpdateSettings', 'UpdateGlobalSettings']` needs a global
 * role assignment, because `UpdateGlobalSettings` only applies globally.
 *
 * @example
 * ```tsx
 * const { hasPermissions } = usePermissions();
 *
 * const canReadChannel = hasPermissions(['ReadChannel']);
 * ```
 *
 * @docsCategory hooks
 * @docsPage usePermissions
 * @docsWeight 0
 * @since 3.3.0
 */
export function usePermissions() {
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

    return { hasPermissions };
}
