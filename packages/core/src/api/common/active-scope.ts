import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';

/**
 * The scope of an Admin API request, as the ActiveScope type returns it.
 */
export interface ActiveScope {
    isGlobal: boolean;
    store?: Store;
    market?: Market;
    salesChannel?: SalesChannel;
    seller?: Seller;
}
