import { RequestContext } from '../../api/common/request-context';
import { Collection } from '../../entity/collection/collection.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

import { StoreListingChange } from './store-listing-change';

/**
 * @description
 * This event is fired when a {@link Collection} is assigned to a {@link Store}, or removed from
 * it, or listed or paused there. `status` says how the Store lists the Collection before and after
 * the change (see {@link StoreListingChange}). It is fired for every Collection in the request,
 * also when nothing changes.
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
        public status: StoreListingChange,
    ) {
        super();
    }
}
