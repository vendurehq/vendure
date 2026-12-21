import { StoreSelector } from '@/vdb/components/shared/store-selector.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { DashboardScope, ScopeCoverage } from '@/vdb/utils/scope.js';
import type { ReactNode } from 'react';

/**
 * True when a list of a Store's records offers its {@link ScopeStorePicker}: to an administrator of
 * several Stores or with a global role assignment. An administrator of one Store has nothing to
 * pick, and a Seller lists their own records.
 */
export function canPickScopeStore(scope: DashboardScope | undefined, coverage: ScopeCoverage): boolean {
    return scope?.kind !== 'SELLER' && (coverage.global || coverage.storeIds.length > 1);
}

/**
 * Picks the Store of the page's scope, such as the Store of a list page in its
 * `LocalScopeProvider`, with "All Stores" for an administrator with a global role assignment.
 * `label` names the picked Store, such as "Sold in" on a list of products. Renders nothing when
 * there is no Store to pick: see {@link canPickScopeStore}.
 */
export function ScopeStorePicker({ label }: Readonly<{ label?: ReactNode }>) {
    const { scope, coverage, canUseGlobal, setScope } = useScope();
    if (!canPickScopeStore(scope, coverage)) {
        return null;
    }
    return (
        <StoreSelector
            value={scope?.kind === 'STORE' ? scope.storeId : undefined}
            onChange={storeId => setScope({ kind: 'STORE', storeId })}
            label={label}
            allStores={
                canUseGlobal
                    ? { selected: scope?.kind === 'GLOBAL', onSelect: () => setScope({ kind: 'GLOBAL' }) }
                    : undefined
            }
        />
    );
}
