import { AssortmentMode } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when the `globalCatalog` setting of a {@link Store} changes. The setting
 * decides which global Products the Store lists without a row of its own: all of them (`ALL_EXCEPT`), or
 * only those it has a row for (`ONLY`). So the change can list or unlist every global Product
 * in the Store at once, and no {@link ListingEvent} or {@link ProductStoreEvent} is fired for
 * them. Search plugins subscribe to it to reindex the Store.
 *
 * It is only fired when the value actually changes. `store` holds the new value, and `previous`
 * the old one.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class StoreGlobalCatalogEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public store: Store,
        public previous: AssortmentMode,
    ) {
        super();
    }
}
