import type { RequestContext } from '../../api/common/request-context';
import type { Store } from '../../entity/store/store.entity';

/**
 * The `trackInventory` and `outOfStockThreshold` defaults of the context's Store, or the default
 * values when the context has no Store.
 */
export function getStockSettings(ctx: RequestContext): Pick<Store, 'trackInventory' | 'outOfStockThreshold'> {
    return ctx.store ?? { trackInventory: true, outOfStockThreshold: 0 };
}
