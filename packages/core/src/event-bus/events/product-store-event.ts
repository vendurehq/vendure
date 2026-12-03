import { RequestContext } from '../../api/common/request-context';
import { Product } from '../../entity/product/product.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when a {@link Product} is assigned to a {@link Store}, or removed from it.
 * `listed` says whether the Store lists the Product before and after the change. Assigning a
 * Product which the Store already lists fires the event too, with both values `true`.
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
        public listed: { before: boolean; after: boolean },
    ) {
        super();
    }
}
