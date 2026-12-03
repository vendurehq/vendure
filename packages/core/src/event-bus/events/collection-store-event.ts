import { RequestContext } from '../../api/common/request-context';
import { Collection } from '../../entity/collection/collection.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when a {@link Collection} is assigned to a {@link Store}, or removed from
 * it. `listed` says whether the Store lists the Collection before and after the change. Assigning
 * a Collection which the Store already lists fires the event too, with both values `true`.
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
        public listed: { before: boolean; after: boolean },
    ) {
        super();
    }
}
