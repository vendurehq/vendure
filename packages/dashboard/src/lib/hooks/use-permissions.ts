import {
    hasAllowedPermissionInStore,
    PermissionScopeKind,
    PermissionScopesByName,
} from '@/vdb/utils/permissions-in-store.js';
import { useCallback, useMemo } from 'react';

import { useAuth } from './use-auth.js';
import { useChannel } from './use-channel.js';
import { useServerConfig } from './use-server-config.js';

/**
 * @description
 * Returns a `hasPermissions` function that can be used to determine whether the active user
 * has one of the given permissions on the active channel: through a global role assignment, or one
 * in the Store of the active channel.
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
    const { activeChannel } = useChannel();
    const serverPermissions = useServerConfig()?.permissions;
    const scopesByName: PermissionScopesByName = useMemo(
        () =>
            new Map((serverPermissions ?? []).map(p => [p.name, p.scopes as readonly PermissionScopeKind[]])),
        [serverPermissions],
    );

    const hasPermissions = useCallback(
        (permissions: string[]) => {
            if (permissions.length === 0) {
                return true;
            }
            // Use the selected channel instead of settings.activeChannelId
            return hasAllowedPermissionInStore(scopes, activeChannel?.id, permissions, scopesByName);
        },
        [scopes, activeChannel?.id, scopesByName],
    );

    return { hasPermissions };
}
