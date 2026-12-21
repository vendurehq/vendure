import { PermissionScopeKind } from '@/vdb/utils/scope-permissions.js';
import {
    defaultGrantScopes,
    grantableEntityIds,
    GrantOptions,
    grantRefusalAt,
    GrantRefusalReason,
    listedEntityIds,
    RoleScope,
    ScopeKindOption,
    scopeKindOptions,
} from '@/vdb/utils/scope-permissions.js';
import { useCallback, useMemo } from 'react';

import { useAuth } from './use-auth.js';
import { usePermissionScopesByName } from './use-permission-scopes-by-name.js';
import { useRoles } from './use-roles.js';

export type {
    GrantOptions,
    GrantRefusalReason,
    RoleScope,
    ScopeKindOption,
} from '@/vdb/utils/scope-permissions.js';

type EntityScopeKind = Exclude<PermissionScopeKind, 'GLOBAL'>;

/**
 * @description
 * Tells which Roles the active user may grant at which scope (globally, in a Store or for a
 * Seller), to populate the pickers of a new role assignment. The rule is the server's
 * `RoleService.canGrant`, applied to the active user's `me.scopes` (see the `scope-permissions`
 * utils). Existing assignments need no check here: the server filters `User.roleAssignments`
 * through the same rule.
 *
 * Each function takes a Role id and looks the Role up; the logic is in pure functions. Nothing
 * is computed per Store or per Seller in advance, so the cost does not grow with the number of
 * Stores.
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
    const scopesByName = usePermissionScopesByName();
    const { forApiKey } = options;
    const grantOptions = useMemo(() => ({ forApiKey }), [forApiKey]);
    const roleById = useCallback((roleId: string) => roles.find(r => r.id === roleId), [roles]);

    /**
     * Why the Role cannot be granted at the scope, or `undefined` if it can.
     */
    const refusalAt = useCallback(
        (roleId: string, scope: RoleScope): GrantRefusalReason | undefined => {
            const role = roleById(roleId);
            return role
                ? grantRefusalAt(role, scope, scopes, scopesByName, grantOptions)
                : 'MISSING_PERMISSIONS';
        },
        [roleById, scopes, scopesByName, grantOptions],
    );

    /**
     * The Stores or Sellers where the Role can be granted: `'ALL'`, or a list of ids.
     */
    const grantableIds = useCallback(
        (roleId: string, kind: EntityScopeKind): 'ALL' | string[] => {
            const role = roleById(roleId);
            return role ? grantableEntityIds(role, kind, scopes, scopesByName, grantOptions) : [];
        },
        [roleById, scopes, scopesByName, grantOptions],
    );

    /**
     * The Stores or Sellers a picker lists for the Role: `'ALL'`, or a list of ids.
     */
    const listedIds = useCallback(
        (roleId: string, kind: EntityScopeKind): 'ALL' | string[] => {
            const role = roleById(roleId);
            return role ? listedEntityIds(role, kind, scopes, scopesByName, grantOptions) : [];
        },
        [roleById, scopes, scopesByName, grantOptions],
    );

    /**
     * The kinds of scope the Role can be granted at, each with its refusal reason.
     */
    const scopeKindsFor = useCallback(
        (roleId: string): ScopeKindOption[] => {
            const role = roleById(roleId);
            return role ? scopeKindOptions(role, scopes, scopesByName, grantOptions) : [];
        },
        [roleById, scopes, scopesByName, grantOptions],
    );

    /**
     * The scopes picked when the Role is picked (see `defaultGrantScopes`). They never come from
     * the Dashboard's scope.
     */
    const defaultScopesFor = useCallback(
        (roleId: string): RoleScope[] => {
            const role = roleById(roleId);
            return role ? defaultGrantScopes(role, scopes, scopesByName, grantOptions) : [];
        },
        [roleById, scopes, scopesByName, grantOptions],
    );

    /**
     * The ids of the Roles which cannot be granted anywhere, for a RoleSelector's `excludeIds`.
     */
    const nonGrantableRoleIds = useMemo(
        () =>
            roles
                .filter(role =>
                    scopeKindOptions(role, scopes, scopesByName, grantOptions).every(
                        option => option.refusal,
                    ),
                )
                .map(role => role.id),
        [roles, scopes, scopesByName, grantOptions],
    );

    return { refusalAt, grantableIds, listedIds, scopeKindsFor, defaultScopesFor, nonGrantableRoleIds };
}
