import { ListingStatus } from '../../entity/listing/listing.entity';

import { ListingApprovalStrategy } from './listing-approval-strategy';

/**
 * @description
 * The default {@link ListingApprovalStrategy} creates every Seller Listing `PENDING`. An
 * administrator with `ApproveListing` in the Store approves it with `setListingStatus`.
 *
 * @docsCategory products & stock
 * @docsPage ListingApprovalStrategy
 * @since 4.0.0
 */
export class DefaultListingApprovalStrategy implements ListingApprovalStrategy {
    getInitialStatus(): ListingStatus.PENDING {
        return ListingStatus.PENDING;
    }
}
