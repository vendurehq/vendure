import { getPermissionsInStore } from '@/vdb/utils/permissions-in-store.js';
import { useCallback } from 'react';

import { useAuth } from './use-auth.js';
import { useChannel } from './use-channel.js';

/**
 * @description
 * Returns a `hasPermissions` function that can be used to determine whether the active user
 * has the given permissions on the active channel: through a global role assignment, or one in
 * the Store of the active channel.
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

    const hasPermissions = useCallback(
        (permissions: string[]) => {
            if (permissions.length === 0) {
                return true;
            }
            // Use the selected channel instead of settings.activeChannelId
            const held = getPermissionsInStore(scopes, activeChannel?.id);
            return permissions.some(permission => held.has(permission));
        },
        [scopes, activeChannel?.id],
    );

    return { hasPermissions };
}
