import { getPermissionsInStore } from '@/vdb/utils/permissions-in-store.js';
import { useCallback, useMemo } from 'react';

import { useAuth } from './use-auth.js';
import { useRoles } from './use-roles.js';

/**
 * Determines which Roles the active user may grant on which Channels, to populate the role
 * and channel selectors for a new assignment. The rule mirrors the server's
 * `RoleService.canGrant`: a Role may be granted on a Channel only if it is a shared Role
 * (a global owner) or owned by that Channel's Store (a Store has the id of its Channel), and the
 * active user holds every one of that Role's permissions on that Channel, globally or in its
 * Store. Existing assignments need no client-side check: the server filters
 * `User.roleAssignments` through the same rule.
 *
 * The server does not require a permission which grants nothing in a Store, such as one which
 * applies only globally. This check requires every permission, so it may hide a Role the server
 * would let the user grant, but never offers one it refuses.
 */
export function useGrantableRoles() {
    const { channels, scopes } = useAuth();
    const { roles } = useRoles();

    // The Channels are those of the switcher; the permissions come from the scopes
    const permissionsByChannelId = useMemo(() => {
        const map = new Map<string, Set<string>>();
        for (const channel of channels ?? []) {
            map.set(channel.id, getPermissionsInStore(scopes, channel.id));
        }
        return map;
    }, [channels, scopes]);

    const isRoleGrantableOnChannel = useCallback(
        (roleId: string, channelId: string) => {
            const role = roles.find(r => r.id === roleId);
            const heldPermissions = permissionsByChannelId.get(channelId);
            if (!role?.owner || !heldPermissions) {
                return false;
            }
            if (role.owner.kind === 'SELLER') {
                return false;
            }
            if (role.owner.kind === 'STORE' && role.owner.storeId !== channelId) {
                return false;
            }
            return role.permissions.every(permission => heldPermissions.has(permission));
        },
        [roles, permissionsByChannelId],
    );

    /**
     * The ids of the Roles which cannot be granted on every one of the given Channels, for
     * passing to a RoleSelector as `excludeIds`.
     */
    const nonGrantableRoleIds = useCallback(
        (channelIds: string[]) =>
            roles
                .filter(role => !channelIds.every(channelId => isRoleGrantableOnChannel(role.id, channelId)))
                .map(role => role.id),
        [roles, isRoleGrantableOnChannel],
    );

    /**
     * The ids of the Channels on which the given Role can be granted, for passing to a
     * ChannelSelector as `includeIds`. Without a Role, the Channels on which the active user
     * holds anything at all, since nothing can be granted on the others.
     */
    const grantableChannelIds = useCallback(
        (roleId?: string) => {
            const channelIds = Array.from(permissionsByChannelId.keys());
            if (!roleId) {
                return channelIds;
            }
            return channelIds.filter(channelId => isRoleGrantableOnChannel(roleId, channelId));
        },
        [permissionsByChannelId, isRoleGrantableOnChannel],
    );

    return { isRoleGrantableOnChannel, nonGrantableRoleIds, grantableChannelIds };
}
