import type { RequestContext } from '../../../api/common/request-context';
import { STORE_STOCK_DEFAULTS } from '../../../entity/store/store-stock-defaults';
import type { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * The `trackInventory` and `outOfStockThreshold` defaults of the context's Store. A global context
 * with several Stores has no Store, and gets the defaults of a new Store. Use it as the `store`
 * input of {@link resolveTrackInventory} and {@link resolveOutOfStockThreshold} when no variant is
 * at hand.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export function getStockSettings(ctx: RequestContext): Pick<Store, 'trackInventory' | 'outOfStockThreshold'> {
    return ctx.store ?? STORE_STOCK_DEFAULTS;
}
