import { RequestContext } from '../../api/common/request-context';
import { PriceListEntry } from '../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired whenever entries of a {@link PriceList} are created, updated (`upserted`)
 * or deleted, once per call, with all of the entries.
 *
 * It extends {@link VendureEvent} rather than {@link VendureEntityEvent}, because one call writes
 * many entries, and a list may have thousands: one event per call carries them all, where an
 * entity event would carry one entity.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class PriceListEntryEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public priceList: PriceList,
        public entries: PriceListEntry[],
        public type: 'upserted' | 'deleted',
    ) {
        super();
    }
}
