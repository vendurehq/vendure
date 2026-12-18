/**
 * @description
 * Whether a {@link Store} lists an entity before and after a change, as reported by
 * {@link ProductStoreEvent} and {@link CollectionStoreEvent}. The two values can be equal:
 * assigning an entity which the Store already lists gives `true` for both, and removing one which
 * it does not list gives `false` for both.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export interface StoreListingChange {
    before: boolean;
    after: boolean;
}
