import { DashboardScope, isScopeCovered, ScopeCoverage } from '@/vdb/utils/scope.js';

/**
 * True when Home offers a Store select: for an administrator with a global role assignment, or
 * one with role assignments in several Stores, when there are several Stores to pick from.
 */
export function canPickHomeStore(input: {
    coverage: ScopeCoverage;
    /** The number of Stores the administrator covers. */
    storeCount: number;
}): boolean {
    const { coverage, storeCount } = input;
    return (coverage.global || coverage.storeIds.length > 1) && storeCount > 1;
}

/**
 * The scope Home works in. Home shows one Store, never all of them: the metrics of several Stores
 * would add up amounts in different currencies, and the setup checklist is a Store's.
 * - The Store picked on Home (the `store` search param), when there are several Stores and the
 *   role assignments cover it.
 * - Else, in the All Stores scope with several Stores, the first Store.
 * - Else undefined: Home works in the Dashboard's scope, a Store or a Seller, or the global scope
 *   of an installation with one Store, where the server works in that Store.
 */
export function resolveHomeScope(input: {
    /** The Dashboard's scope. */
    scope: DashboardScope | undefined;
    coverage: ScopeCoverage;
    /** The Store of the `store` search param. */
    pickedStoreId: string | undefined;
    firstStoreId: string | undefined;
    /** The number of Stores the administrator covers. */
    storeCount: number;
}): DashboardScope | undefined {
    const { scope, coverage, pickedStoreId, firstStoreId, storeCount } = input;
    if (storeCount < 2) {
        return undefined;
    }
    const picked: DashboardScope | undefined = pickedStoreId
        ? { kind: 'STORE', storeId: pickedStoreId }
        : undefined;
    if (picked && isScopeCovered(picked, coverage)) {
        return picked;
    }
    if (scope?.kind === 'GLOBAL' && firstStoreId) {
        return { kind: 'STORE', storeId: firstStoreId };
    }
    return undefined;
}

/**
 * The link of the button of a setup finding, which opens the page that fixes it for the Store
 * Home shows. The Markets page takes the Store. The other pages work in the Dashboard's scope, so
 * their link is given only when that scope covers Home's Store: the All Stores scope, or the same
 * Store. Otherwise the finding has no button, as the page would open in another Store.
 */
export function getFindingLink(input: {
    /** The page the server names for the finding. */
    dashboardUrl: string;
    /** The Store the checklist checks. */
    homeStoreId: string | undefined;
    /** The Dashboard's scope, outside Home's. */
    dashboardScope: DashboardScope | undefined;
}): { to: string; search?: { storeId: string } } | undefined {
    const { dashboardUrl, homeStoreId, dashboardScope } = input;
    if (dashboardUrl === '/markets' && homeStoreId) {
        return { to: dashboardUrl, search: { storeId: homeStoreId } };
    }
    const coversHomeStore =
        dashboardScope?.kind === 'GLOBAL' ||
        (dashboardScope?.kind === 'STORE' && dashboardScope.storeId === homeStoreId);
    if (!homeStoreId || coversHomeStore) {
        return { to: dashboardUrl };
    }
    return undefined;
}
