import type { DashboardScope } from '@/vdb/utils/scope.js';

/**
 * Only the unfiltered list of Stores the user covers can identify a sole Store. The
 * settings table itself may show just one row for an admin with several Stores.
 */
export function soleStoreId(
    stores: { totalItems: number; items: { id: string }[] },
    scope: DashboardScope | undefined,
) {
    if (!scope || scope.kind === 'SELLER' || stores.totalItems !== 1 || stores.items.length !== 1) {
        return;
    }
    const id = stores.items[0].id;
    return scope.kind === 'GLOBAL' || scope.storeId === id ? id : undefined;
}
