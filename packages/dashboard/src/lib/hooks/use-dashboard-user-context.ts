import {
    buildDashboardUserContext,
    DashboardUserContext,
    DashboardUserRole,
} from '@/vdb/framework/user-context/dashboard-user-context.js';
import { useAdminCustomFields } from '@/vdb/hooks/use-admin-custom-fields.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { DashboardScopeKind } from '@/vdb/utils/scope.js';
import { useMemo } from 'react';

/**
 * @description
 * Options for {@link useDashboardUserContext}.
 *
 * @docsCategory hooks
 * @docsPage useDashboardUserContext
 * @since 3.8.0
 */
export interface DashboardUserContextOptions {
    /**
     * @description
     * Whether to load the administrator's custom fields. Pass false when your rules only
     * read roles, scope or permissions: it saves an Admin API request, and
     * `ctx.administrator.customFields` is then undefined while `ready` is true immediately.
     *
     * @default true
     */
    includeCustomFields?: boolean;
}

/**
 * @description
 * Returns the {@link DashboardUserContext} for the logged-in administrator, plus a
 * `ready` flag which is false while Administrator custom fields are still loading.
 *
 * Callers must not evaluate user-dependent rules until `ready` is true, otherwise
 * rules that read `customFields` will briefly see them absent.
 *
 * Must be called inside `ScopeProvider`, which sits inside `AuthProvider`. Login
 * extensions render outside both and cannot use this hook.
 *
 * @docsCategory hooks
 * @docsPage useDashboardUserContext
 * @docsWeight 0
 * @since 3.8.0
 */
export function useDashboardUserContext(options?: DashboardUserContextOptions): {
    ctx: DashboardUserContext;
    ready: boolean;
} {
    // Read the flag out of `options` rather than passing the object down: callers
    // construct it inline, so its identity changes on every render.
    const includeCustomFields = options?.includeCustomFields ?? true;
    const { user } = useAuth();
    const { scope, store, market, seller } = useScope();
    const { hasPermissions } = usePermissions();
    const { customFields, ready } = useAdminCustomFields({ enabled: includeCustomFields });

    // Group the administrator's RoleAssignments by Role, keeping each assignment's scope.
    const administrator = useMemo(() => {
        if (!user) {
            return undefined;
        }
        const roles = new Map<string, DashboardUserRole>();
        for (const { scope: assignmentScope, role } of user.user.roleAssignments) {
            const entry = roles.get(role.id) ?? { ...role, scopes: [] };
            entry.scopes.push({
                kind: assignmentScope.kind as DashboardScopeKind,
                ...(assignmentScope.storeId ? { storeId: assignmentScope.storeId } : {}),
                ...(assignmentScope.sellerId ? { sellerId: assignmentScope.sellerId } : {}),
            });
            roles.set(role.id, entry);
        }
        return { ...user, user: { ...user.user, roles: [...roles.values()] } };
    }, [user]);

    // Memoize on leaf values, not on the hook return objects. AuthProvider returns a
    // fresh object literal on every render, so depending on it directly would produce
    // a new context every render and re-run every visibility rule.
    const ctx = useMemo(
        () =>
            buildDashboardUserContext({
                administrator,
                scope,
                store,
                market,
                seller,
                customFields,
                hasPermissions,
            }),
        [administrator, scope, store, market, seller, customFields, hasPermissions],
    );

    return { ctx, ready };
}
