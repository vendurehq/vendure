import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { hasAllowedPermissionInScope, type UserScopes } from '@/vdb/utils/permissions-in-store.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { ReactNode } from 'react';

/** The scope of the customer pool pages: CustomerPools are read and changed in a global context only. */
export const CUSTOMER_POOL_SCOPE: DashboardScope = { kind: 'GLOBAL' };

/**
 * The permission which reads CustomerPools. The server checks it in a global context, so only a
 * global role assignment grants it. The Customer pools nav item asks for it too.
 */
const READ_CUSTOMER_POOL = ['ReadCustomerPool'];

/**
 * True when a global role assignment of the administrator reads CustomerPools. A route loader,
 * which can't call {@link usePermissions}, checks it with the role assignments of its context.
 */
export function canReadCustomerPools(scopes: UserScopes | undefined): boolean {
    // A global check reads only the global role assignments, so it needs no permission scopes
    return hasAllowedPermissionInScope(scopes, undefined, READ_CUSTOMER_POOL, new Map());
}

/**
 * Runs the customer pool pages in the global scope, whatever the Dashboard's scope, for an
 * administrator whose global role assignment reads CustomerPools. Anyone else gets a note instead
 * of the page.
 */
export function CustomerPoolsGlobalScope({ children }: Readonly<{ children: ReactNode }>) {
    const { hasGlobalPermissions, permissionsLoaded } = usePermissions();
    if (!permissionsLoaded) {
        return null;
    }
    if (!hasGlobalPermissions(READ_CUSTOMER_POOL)) {
        return (
            <p className="p-6 text-sm text-muted-foreground" data-testid="customer-pools-global-scope">
                <Trans>Only an administrator of all Stores can manage customer pools.</Trans>
            </p>
        );
    }
    return <LocalScopeProvider scope={CUSTOMER_POOL_SCOPE}>{children}</LocalScopeProvider>;
}
