import { RequestContext } from '../../api/common/request-context';
import { Collection } from '../../entity/collection/collection.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

import { StoreListingChange } from './store-listing-change';

/**
 * @description
 * This event is fired when a {@link Collection} is assigned to a {@link Store}, or removed from
 * it. `listed` says whether the Store lists the Collection before and after the change (see
 * {@link StoreListingChange}). It is fired for every Collection in the request, also when nothing
 * changes: assigning a Collection which the Store already lists gives
 * `{ before: true, after: true }`, and removing one which it does not list gives
 * `{ before: false, after: false }`.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class CollectionStoreEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public collection: Collection,
        public store: Store,
        public listed: StoreListingChange,
    ) {
        super();
    }
}
