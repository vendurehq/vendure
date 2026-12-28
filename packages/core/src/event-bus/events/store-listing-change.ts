import { StoreListingStatus } from '@vendure/common/lib/generated-types';

/**
 * @description
 * How a {@link Store} lists an entity before and after a change, as reported by
 * {@link ProductStoreEvent} and {@link CollectionStoreEvent}: `LISTED`, `PAUSED` or `NOT_LISTED`.
 * The two values can be equal: assigning an entity which the Store already lists gives `LISTED`
 * for both, and removing one which it does not list gives `NOT_LISTED` for both.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export interface StoreListingChange {
    before: StoreListingStatus;
    after: StoreListingStatus;
}
