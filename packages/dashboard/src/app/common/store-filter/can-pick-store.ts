import type { DashboardScope, ScopeCoverage } from '@/vdb/utils/scope.js';

/**
 * True when a list of a Store's records lets the administrator pick another Store: with a role
 * assignment in several Stores or a global one. An administrator of one Store has nothing to pick,
 * and a Seller lists their own records.
 */
export function canPickScopeStore(scope: DashboardScope | undefined, coverage: ScopeCoverage): boolean {
    return scope?.kind !== 'SELLER' && (coverage.global || coverage.storeIds.length > 1);
}
