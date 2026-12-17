import { DashboardScope, ScopeCoverage } from '@/vdb/utils/scope.js';

/**
 * True when Home offers a Store select: for an administrator with a global role assignment, or
 * one with role assignments in several Stores. The admin of one Store has nothing to pick.
 */
export function canPickHomeStore(coverage: ScopeCoverage): boolean {
    return coverage.global || coverage.storeIds.length > 1;
}

/**
 * The scope Home works in. Home shows one Store, never all of them: the metrics of several Stores
 * would add up amounts in different currencies, and the setup checklist is a Store's.
 * - The Store picked on Home (the `store` search param).
 * - Else, in the All Stores scope, the first Store.
 * - Else undefined: Home works in the Dashboard's scope, a Store or a Seller.
 */
export function resolveHomeScope(input: {
    /** The Dashboard's scope. */
    scope: DashboardScope | undefined;
    /** The Store of the `store` search param. */
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
}): DashboardScope | undefined {
    const { scope, pickedStoreId, firstStoreId } = input;
    if (pickedStoreId) {
        return { kind: 'STORE', storeId: pickedStoreId };
    }
    if (scope?.kind === 'GLOBAL' && firstStoreId) {
        return { kind: 'STORE', storeId: firstStoreId };
    }
    return undefined;
}
