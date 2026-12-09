import { RequestContext } from '../../api';
import { Store } from '../../entity/store/store.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * The Store settings which decide which of its ProductVariants are in stock, as reported by
 * {@link StoreStockSettingsEvent}.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export type StoreStockSetting = 'trackInventory' | 'outOfStockThreshold';

/**
 * @description
 * This event is fired when the `trackInventory` or `outOfStockThreshold` setting of a
 * {@link Store} changes. `trackInventory` is the default for every ProductVariant and StockLevel
 * set to `INHERIT`, and `outOfStockThreshold` is used by every ProductVariant with
 * `useGlobalOutOfStockThreshold`, so which of the Store's variants are in stock can change.
 * Search plugins subscribe to it to reindex the Store.
 *
 * It is only fired when a value actually changes. `changed` lists the settings which changed;
 * `store` holds the new values.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class StoreStockSettingsEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public store: Store,
        public changed: StoreStockSetting[],
    ) {
        super();
    }
}
