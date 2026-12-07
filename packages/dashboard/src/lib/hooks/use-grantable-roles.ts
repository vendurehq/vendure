import { PermissionScopeKind, PermissionScopesByName } from '@/vdb/utils/permissions-in-store.js';
import {
    GrantOptions,
    GrantRefusalReason,
    RoleScope,
    grantRefusalAt,
    grantableEntityIds,
} from '@/vdb/utils/role-grants.js';
import { useCallback, useMemo } from 'react';

import { useAuth } from './use-auth.js';
import { useRoles } from './use-roles.js';
import { useServerConfig } from './use-server-config.js';

/**
 * @description
 * Tells which Roles the active user may grant at which scope (globally, in a Store or for a
 * Seller), to populate the pickers of a new role assignment. The rule is the server's
 * `RoleService.canGrant`, applied to the active user's `me.scopes` (see {@link grantRefusalAt}).
 * Existing assignments need no check here: the server filters `User.roleAssignments` through
 * the same rule.
 *
 * Nothing is computed per Store or per Seller in advance, so the cost does not grow with the
 * number of Stores.
 *
 * @example
 * ```tsx
 * const { refusalAt, grantableIds } = useGrantableRoles();
 *
 * const reason = refusalAt(roleId, { kind: 'STORE', storeId });
 * const stores = grantableIds(roleId, 'STORE'); // 'ALL' or a list of Store ids
 * ```
 *
 * @docsCategory hooks
 * @docsPage useGrantableRoles
 * @since 4.0.0
 */
export function useGrantableRoles(options: GrantOptions = {}) {
    const { scopes } = useAuth();
    const { roles } = useRoles();
    const serverPermissions = useServerConfig()?.permissions;
    const scopesByName: PermissionScopesByName = useMemo(
        () =>
            new Map((serverPermissions ?? []).map(p => [p.name, p.scopes as readonly PermissionScopeKind[]])),
        [serverPermissions],
    );
    const { forApiKey } = options;

    /**
     * Why the Role cannot be granted at the scope, or `undefined` if it can.
     */
    const refusalAt = useCallback(
        (roleId: string, scope: RoleScope): GrantRefusalReason | undefined => {
            const role = roles.find(r => r.id === roleId);
            if (!role) {
                return 'MISSING_PERMISSIONS';
            }
            return grantRefusalAt(role, scope, scopes, scopesByName, { forApiKey });
        },
        [roles, scopes, scopesByName, forApiKey],
    );

    /**
     * The Stores or Sellers where the Role can be granted: `'ALL'`, or a list of ids.
     */
    const grantableIds = useCallback(
        (roleId: string, kind: Exclude<PermissionScopeKind, 'GLOBAL'>): 'ALL' | string[] => {
            const role = roles.find(r => r.id === roleId);
            return role ? grantableEntityIds(role, kind, scopes, scopesByName, { forApiKey }) : [];
        },
        [roles, scopes, scopesByName, forApiKey],
    );

    /**
     * The ids of the Roles which cannot be granted anywhere, for a RoleSelector's `excludeIds`.
     */
    const nonGrantableRoleIds = useMemo(
        () =>
            roles
                .filter(
                    role =>
                        refusalAt(role.id, { kind: 'GLOBAL' }) !== undefined &&
                        isEmpty(grantableIds(role.id, 'STORE')) &&
                        isEmpty(grantableIds(role.id, 'SELLER')),
                )
                .map(role => role.id),
        [roles, refusalAt, grantableIds],
    );

    return { refusalAt, grantableIds, nonGrantableRoleIds };
}

function isEmpty(ids: 'ALL' | string[]) {
    return ids !== 'ALL' && ids.length === 0;
}
