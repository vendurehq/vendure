import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { VendureEntity } from '../../entity/base/base.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when an entity which is assigned to Stores, such as a {@link StoreAware}
 * entity, is assigned to Stores or removed from them. `storeIds` holds only the Stores whose
 * assignment changed, and `entity` is the entity as it was loaded before the change.
 *
 * The {@link StoreAssignmentService} publishes it. While Channel still exists, `ChannelService`
 * also publishes it when it assigns a Product or Collection, whose `channels` relation is keyed by
 * Store, alongside the deprecated {@link ChangeChannelEvent}.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class StoreAssignmentEvent<T extends VendureEntity = VendureEntity> extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public entity: T,
        public entityType: Type<T>,
        public storeIds: ID[],
        public type: 'assigned' | 'removed',
    ) {
        super();
    }
}
