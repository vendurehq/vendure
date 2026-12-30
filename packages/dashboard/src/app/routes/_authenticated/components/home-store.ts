import { DashboardScope, isScopeCovered, ScopeCoverage } from '@/vdb/utils/scope.js';

/**
 * True when Home has the table of the Stores: for an administrator with a global role assignment,
 * or one with role assignments in several Stores, when there are several Stores to pick from. In a
 * Seller scope Home shows the orders of the Seller, not of a Store.
 */
export function canShowHomeStoreTable(input: {
    /** The Dashboard's scope. */
    scope: DashboardScope | undefined;
    coverage: ScopeCoverage;
    /** The number of Stores the administrator covers. */
    storeCount: number;
}): boolean {
    const { scope, coverage, storeCount } = input;
    return scope?.kind !== 'SELLER' && (coverage.global || coverage.storeIds.length > 1) && storeCount > 1;
}

/**
 * The scope Home works in. Its widgets show one Store, never all of them: the metrics of several
 * Stores would add up amounts in different currencies, and the setup checklist is a Store's.
 * - The Store picked in the table of the Stores (the `store` search param), when there are several
 *   Stores and the role assignments cover it. In a Seller scope there is nothing to pick.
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
    if (storeCount < 2 || scope?.kind === 'SELLER') {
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
    /** The page where the finding is fixed. */
    route: string;
    /** The Store the checklist checks. */
    homeStoreId: string | undefined;
    /** The Dashboard's scope, outside Home's. */
    dashboardScope: DashboardScope | undefined;
}): { to: string; search?: { store: string } } | undefined {
    const { route, homeStoreId, dashboardScope } = input;
    if (route === '/markets' && homeStoreId) {
        return { to: route, search: { store: homeStoreId } };
    }
    const coversHomeStore =
        dashboardScope?.kind === 'GLOBAL' ||
        (dashboardScope?.kind === 'STORE' && dashboardScope.storeId === homeStoreId);
    if (!homeStoreId || coversHomeStore) {
        return { to: route };
    }
    return undefined;
}
