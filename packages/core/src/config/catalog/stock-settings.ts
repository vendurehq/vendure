import type { RequestContext } from '../../api/common/request-context';
import type { Store } from '../../entity/store/store.entity';

/**
 * The `trackInventory` and `outOfStockThreshold` defaults of the context's Store.
 */
export function getStockSettings(ctx: RequestContext): Pick<Store, 'trackInventory' | 'outOfStockThreshold'> {
    // TODO(v4-channels P11-2): a context without a Store reads the Channel's values until Channel goes.
    return ctx.store ?? ctx.channel;
}
