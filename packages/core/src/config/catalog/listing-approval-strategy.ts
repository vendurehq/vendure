import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { ListingStatus } from '../../entity/listing/listing.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Seller } from '../../entity/seller/seller.entity';

/**
 * @description
 * The Listing which a {@link ListingApprovalStrategy} gets the initial status for.
 *
 * @docsCategory products & stock
 * @docsPage ListingApprovalStrategy
 * @since 4.0.0
 */
export interface ListingApprovalInput {
    /**
     * @description
     * The ProductVariant which the Seller offers, with its Product.
     */
    productVariant: ProductVariant;
    /**
     * @description
     * The Store in which the Seller offers the variant.
     */
    storeId: ID;
    /**
     * @description
     * The Seller of the Listing.
     */
    seller: Seller;
}

/**
 * @description
 * Decides the status of a Seller's {@link Listing} when it is created with `createListing`. The
 * default, {@link DefaultListingApprovalStrategy}, creates every Listing `PENDING`, and an
 * administrator of the Store approves it. A marketplace can approve the Listings of trusted Sellers
 * at once instead.
 *
 * The strategy is the marketplace's approval policy, so a Listing it creates `APPROVED` needs no
 * permission of the Store. Approving a Listing later, with `setListingStatus`, still needs
 * `ApproveListing` in its Store.
 *
 * A Listing which is created `APPROVED` is checked as an approval with `setListingStatus` is: it
 * fails when the variant's Product is not yet in the Store and one of its slugs is taken there.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.listingApprovalStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @example
 * ```ts
 * import {
 *     ListingApprovalInput,
 *     ListingApprovalStrategy,
 *     ListingStatus,
 *     RequestContext,
 * } from '\@vendure/core';
 *
 * // Approves the Listings of the Sellers whose `trusted` custom field is set. The field is a
 * // `boolean` custom field of the Seller, declared in `CustomSellerFields`.
 * export class TrustedSellerListingApprovalStrategy implements ListingApprovalStrategy {
 *     getInitialStatus(ctx: RequestContext, input: ListingApprovalInput) {
 *         return input.seller.customFields.trusted ? ListingStatus.APPROVED : ListingStatus.PENDING;
 *     }
 * }
 * ```
 *
 * @docsCategory products & stock
 * @docsPage ListingApprovalStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface ListingApprovalStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the status of the new Listing: `PENDING`, to wait for an administrator of the Store,
     * or `APPROVED`, to put the Seller's offer on sale at once.
     */
    getInitialStatus(
        ctx: RequestContext,
        input: ListingApprovalInput,
    ):
        | ListingStatus.PENDING
        | ListingStatus.APPROVED
        | Promise<ListingStatus.PENDING | ListingStatus.APPROVED>;
}
