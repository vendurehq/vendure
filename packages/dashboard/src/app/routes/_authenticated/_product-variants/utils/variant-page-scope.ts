import type { UserScopes } from '@/vdb/utils/scope-permissions.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

import { getStoreSearchScope } from '../../../../common/store-search.js';

const READ_PERMISSIONS = ['ReadCatalog', 'ReadProduct'];

// What the page can save: the variant with its stock, and the prices in their lists.
const UPDATE_PERMISSIONS = [
    ['UpdateCatalog', 'UpdateProduct'],
    ['UpdateCatalog', 'UpdatePriceList'],
];

function grants(held: readonly string[], permissions: readonly string[]) {
    return permissions.some(permission => held.includes(permission));
}

/**
 * The scope the page of an existing variant works in, or undefined for the Dashboard's scope.
 *
 * An administrator who reads the catalog of every Store works in the global scope, so the page
 * shows the variant in all Stores side by side. The `store` search param of an older link then
 * changes nothing.
 *
 * Everyone else keeps the Store of the `store` search param, or the Dashboard's scope: they read
 * one Store at a time. So does an administrator whose role in some Store can change more than
 * their global role, because the global scope would take that away, and an administrator who works
 * as a Seller.
 */
export function getVariantPageScope(
    store: string | undefined,
    dashboardScope: DashboardScope | undefined,
    scopes: UserScopes | undefined,
): DashboardScope | undefined {
    const requested = getStoreSearchScope(store);
    if (!scopes || (!requested && dashboardScope?.kind === 'SELLER')) {
        return requested;
    }
    const readsEveryStore = grants(scopes.global, READ_PERMISSIONS);
    const canDoMoreInAStore = UPDATE_PERMISSIONS.some(
        permissions =>
            !grants(scopes.global, permissions) &&
            scopes.stores.some(entry => grants(entry.permissions, permissions)),
    );
    return readsEveryStore && !canDoMoreInAStore ? { kind: 'GLOBAL' } : requested;
}
