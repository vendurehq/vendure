import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired whenever a {@link Customer} is linked to a {@link Store}, or unlinked from
 * it. See {@link CustomerStore}.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class CustomerStoreEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public customerId: ID,
        public storeId: ID,
        public type: 'linked' | 'unlinked',
    ) {
        super();
    }
}
