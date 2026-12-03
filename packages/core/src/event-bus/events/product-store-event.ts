import { RequestContext } from '../../api/common/request-context';
import { Product } from '../../entity/product/product.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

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

/**
 * @description
 * This event is fired when a {@link Product} is assigned to a {@link Store}, or removed from it.
 * `listed` says whether the Store lists the Product before and after the change (see
 * {@link StoreListingChange}). It is fired for every Product in the request, also when nothing
 * changes: assigning a Product which the Store already lists gives `{ before: true, after: true }`,
 * and removing one which it does not list gives `{ before: false, after: false }`.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class ProductStoreEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public product: Product,
        public store: Store,
        public listed: StoreListingChange,
    ) {
        super();
    }
}
