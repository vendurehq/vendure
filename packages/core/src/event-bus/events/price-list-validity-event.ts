import { RequestContext } from '../../api/common/request-context';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when the validity of {@link PriceList}s has started or ended since the last
 * run of the {@link priceListValidityTask}. Nothing is written to a list when its validity starts
 * or ends, so no {@link PriceListEvent} is fired for it. Subscribe to this event to update anything
 * which stores prices, such as a search index.
 *
 * Each list carries its owner, its `currencyCode` and its `markets`. An empty `markets` array means
 * every Market of the currency within the owner's reach. A list whose validity both started and
 * ended since the last run is in both arrays. Disabled lists are left out.
 *
 * Delivery is at least once, so the same change may be reported again.
 *
 * The task, and so this event, needs a scheduler strategy, such as that of the
 * {@link DefaultSchedulerPlugin}. The default strategy runs no tasks.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class PriceListValidityEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public started: PriceList[],
        public ended: PriceList[],
    ) {
        super();
    }
}
