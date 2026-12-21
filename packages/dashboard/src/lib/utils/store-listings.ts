import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import type { introspection } from '@/vdb/graphql/graphql-env.d.ts';

/**
 * @description
 * Status of a Product or ProductVariant in a Store: the Admin API `StoreListingStatus` enum.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type StoreListingStatus = introspection['types']['StoreListingStatus']['enumValues'];

/**
 * @description
 * Status of a Seller's Listing in a Store: the Admin API `ListingStatus` enum.
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type SellerListingStatus = introspection['types']['ListingStatus']['enumValues'];

/**
 * @description
 * Row actions available for a Store listing row based on its current status and whether it is
 * implicitly listed (owned by the Store or global with `globalCatalog: ALL_EXCEPT`).
 *
 * @docsCategory hooks
 * @docsPage useStoreListings
 * @since 4.0.0
 */
export type StoreListingAction = 'list' | 'pause' | 'resume' | 'unlist';

export const STORE_LISTINGS_PAGE_SIZE = 10;

/**
 * Returns the row actions available for a Product or ProductVariant in a Store.
 * An implicit listing (owned by the Store or via `globalCatalog: ALL_EXCEPT`) can be paused or resumed,
 * not unlisted, because unlisting an implicit listing pauses it.
 */
export function getStoreListingActions(status: StoreListingStatus, implicit: boolean): StoreListingAction[] {
    switch (status) {
        case 'NOT_LISTED':
            return ['list'];
        case 'LISTED':
            return implicit ? ['pause'] : ['pause', 'unlist'];
        case 'PAUSED':
            return implicit ? ['resume'] : ['resume', 'unlist'];
    }
}

/**
 * Maps a row action to the target `StoreListingStatus` sent to the mutation.
 */
export function getTargetStatusForAction(action: StoreListingAction): StoreListingStatus {
    switch (action) {
        case 'list':
        case 'resume':
            return 'LISTED';
        case 'pause':
            return 'PAUSED';
        case 'unlist':
            return 'NOT_LISTED';
    }
}

/**
 * Formats a Store code for display, substituting `defaultStoreLabel` for the default channel code.
 */
export function formatStoreLabel(storeCode: string, defaultStoreLabel: string): string {
    return storeCode === V3_DEFAULT_CHANNEL_CODE ? defaultStoreLabel : storeCode;
}

/**
 * Filters a list of Store listing rows to the active Store when the Dashboard is in a Store scope,
 * so Store-scoped views show only that Store even while the default Store is still global on the server.
 */
export function filterRowsForActiveScope<T extends { storeId: string }>(
    items: readonly T[],
    totalItems: number,
    activeStoreId: string | undefined,
): { items: T[]; totalItems: number } {
    if (!activeStoreId) {
        return { items: [...items], totalItems };
    }
    const matching = items.filter(item => item.storeId === activeStoreId);
    return { items: matching, totalItems: matching.length };
}
