import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans } from '@lingui/react/macro';
import { ReactNode } from 'react';

/**
 * Renders its children in a global scope only, and otherwise says that the page needs one.
 * CustomerPools are read and changed in a global context only.
 */
export function GlobalScopeOnly({ children }: Readonly<{ children: ReactNode }>) {
    const { isGlobal, isLoading } = useScope();
    if (isLoading) {
        return null;
    }
    if (!isGlobal) {
        return (
            <p className="p-6 text-sm text-muted-foreground" data-testid="global-scope-only">
                <Trans>
                    Customer pools are managed in the All Stores scope. Switch to All Stores to see them.
                </Trans>
            </p>
        );
    }
    return children;
}
