import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { ReactNode } from 'react';

/** The scope of the customer pool pages: CustomerPools are read and changed in a global context only. */
export const CUSTOMER_POOL_SCOPE: DashboardScope = { kind: 'GLOBAL' };

/**
 * Renders its children in the global scope, whatever the Dashboard's scope is, for an administrator
 * with a global role assignment. Anyone else can't manage CustomerPools, and gets a note instead.
 */
export function GlobalScopeOnly({ children }: Readonly<{ children: ReactNode }>) {
    const { canUseGlobal, isLoading } = useScope();
    if (isLoading) {
        return null;
    }
    if (!canUseGlobal) {
        return (
            <p className="p-6 text-sm text-muted-foreground" data-testid="global-scope-only">
                <Trans>Only an administrator of all Stores can manage customer pools.</Trans>
            </p>
        );
    }
    return <LocalScopeProvider scope={CUSTOMER_POOL_SCOPE}>{children}</LocalScopeProvider>;
}
