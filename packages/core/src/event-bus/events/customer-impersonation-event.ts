import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * The ids which a {@link CustomerImpersonationEvent} carries.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export interface CustomerImpersonationEventInput {
    /**
     * @description
     * The id of the impersonation session.
     */
    sessionId: ID;
    /**
     * @description
     * The id of the Administrator who logged in as the Customer.
     */
    administratorId: ID;
    /**
     * @description
     * The id of the Customer.
     */
    customerId: ID;
}

/**
 * @description
 * This event is fired when an Administrator logs in to the storefront as a Customer (`started`),
 * and when that session ends (`ended`). The `reason` of an `ended` event is:
 *
 * - `logout`: the storefront called the `logout` mutation in the session.
 * - `ended-by-administrator`: an administrator called the `endCustomerImpersonationSession` mutation.
 * - `expired`: the session reached its time limit and the clean-sessions job removed it. The
 *   event is fired when the job runs, so it can come later than the end of the session.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class CustomerImpersonationEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public type: 'started' | 'ended',
        public input: CustomerImpersonationEventInput,
        public reason?: 'logout' | 'ended-by-administrator' | 'expired',
    ) {
        super();
    }
}
