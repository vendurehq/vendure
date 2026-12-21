import { CreateListingInput, ListingStatus } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Listing } from '../../entity/listing/listing.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

/**
 * @description
 * The status of a {@link Listing} before and after a change, as reported by {@link ListingEvent}.
 * `null` means that the Store does not list the variant. A variant which the Store lists without a
 * row (see {@link Listing}) has the status `LISTED`. The two values can be equal: assigning a
 * variant which the Store already lists gives `LISTED` for both.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export interface ListingStatusChange {
    before: ListingStatus | null;
    after: ListingStatus | null;
}

/**
 * @description
 * This event is fired when the {@link Listing} of a {@link ProductVariant} in a {@link Store} is
 * written: when the variant is created, assigned to the Store or removed from it, or when its
 * Store listing status is set (`setProductVariantsStoreListing`), and when a Seller's Listing is
 * created, its status is set or it is deleted (`ListingService`). `seller` is the Seller of the
 * Listing, or `null` for the shop's own. `status` gives the Listing's status before and after the
 * change (see {@link ListingStatusChange}). It is fired for every variant in the request, also when
 * nothing changes.
 *
 * The `type` follows the listing rather than the row: `created` when the Store starts to list the
 * variant (listed or paused), `deleted` when it no longer does, and `updated` otherwise. A Store
 * lists some variants without a row (see {@link Listing}): for those, `entity` is an unsaved
 * Listing, whose `id` is undefined, with the status after the change, or before it when the
 * Store no longer lists the variant.
 *
 * `variantCreated` is `true` when the Listing is written as the variant is created. Creating a
 * variant publishes it only for the Stores in which the variant gets a Listing row: the active
 * Store, the default Store, the other Stores of its Product and the Product's owner Store. It is not
 * published for the `ALL_EXCEPT` Stores which list a new global variant without a row. The
 * {@link ProductVariantEvent} of type `created` covers the variant in all its Stores, so a
 * subscriber which reacts to both can skip these.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class ListingEvent extends VendureEntityEvent<Listing, CreateListingInput | ID> {
    constructor(
        ctx: RequestContext,
        entity: Listing,
        public productVariant: ProductVariant,
        public store: Store,
        public seller: Seller | null,
        public status: ListingStatusChange,
        public variantCreated = false,
        input?: CreateListingInput | ID,
    ) {
        super(entity, listingEventType(status), ctx, input);
    }
}

function listingEventType({ before, after }: ListingStatusChange): 'created' | 'updated' | 'deleted' {
    if (after == null) {
        return 'deleted';
    }
    return before == null ? 'created' : 'updated';
}
