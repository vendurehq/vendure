import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when `BuyerVisibilityService.invalidate()` clears cached buyer visibility:
 * for some Customers, for a Store, or for everyone when neither is given. Vendure calls it when a
 * Customer's groups or Store links change, and a plugin that implements a {@link BuyerVisibilityStrategy}
 * calls it when its own data changes.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class BuyerVisibilityChangeEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public customerIds: ID[] | undefined,
        public storeId: ID | undefined,
    ) {
        super();
    }
}
