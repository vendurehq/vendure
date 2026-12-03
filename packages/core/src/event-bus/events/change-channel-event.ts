import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api';
import { ChannelAware } from '../../common/types/common-types';
import { ProductVariant, VendureEntity } from '../../entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired whenever an {@link ChannelAware} entity, or a {@link ProductVariant}, is
 * assigned or removed from a channel. The entity property contains the value before updating the
 * channels. A ProductVariant is assigned to the Store of the Channel with a {@link Listing}, which
 * {@link ListingEvent} reports too.
 *
 * @deprecated Channel is being replaced by Store, Market and SalesChannel. Subscribe to the
 * {@link StoreAssignmentEvent} for entities which are assigned to Stores.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 1.4
 */
export class ChangeChannelEvent<
    T extends (ChannelAware | ProductVariant) & VendureEntity,
> extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public entity: T,
        public channelIds: ID[],
        public type: 'assigned' | 'removed',
        public entityType?: Type<T>,
    ) {
        super();
    }
}
