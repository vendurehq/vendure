import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import type { StoreLink } from '../../entity/store-link/store-link.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired by the {@link StoreLinkService} whenever a root, such as a Customer, is linked to a
 * {@link Store}, or unlinked from it. `linkEntity` is the {@link StoreLink} subclass, which tells
 * the kinds of root apart: a Customer's link is a {@link CustomerStore}.
 *
 * It can be published twice for one change, by two concurrent requests, so subscribers must
 * tolerate a repeat.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class StoreLinkEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public linkEntity: Type<StoreLink>,
        public rootId: ID,
        public storeId: ID,
        public type: 'linked' | 'unlinked',
    ) {
        super();
    }
}
