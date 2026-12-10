import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { PurchasableStatus } from '../../common/error/errors';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { Buyer } from './product-variant-buyer-price-strategy';

/**
 * @description
 * An offer of a ProductVariant in the Store of the request: the shop's own, or a Seller's through
 * an `APPROVED` {@link Listing}, with its catalog price, stock and buyer price in the active Market.
 *
 * @docsCategory products & stock
 * @docsPage OfferSelectionStrategy
 * @since 4.0.0
 */
export interface ProductVariantOffer {
    /**
     * @description
     * The Seller of the offer, or `null` for the shop's own offer.
     */
    sellerId: ID | null;
    /**
     * @description
     * The Listing of the offer. `null` for a shop offer which the Store lists without a row (see
     * {@link Listing}).
     */
    listingId: ID | null;
    /**
     * @description
     * The catalog price without tax, or `null` when the offer has no price in the Market.
     */
    price: number | null;
    /**
     * @description
     * The catalog price with tax, or `null` when the offer has no price in the Market.
     */
    priceWithTax: number | null;
    /**
     * @description
     * The saleable stock of the offer's stock locations. `Number.MAX_SAFE_INTEGER` when its stock is
     * not tracked.
     */
    saleableStock: number;
    /**
     * @description
     * Whether the buyer can buy the offer and, if not, why.
     */
    purchasable: PurchasableStatus;
    /**
     * @description
     * The unit price for the buyer at a quantity of 1, when the request has a buyer and the
     * {@link ProductVariantBuyerPriceStrategy} gives one.
     */
    buyerPrice?: { price: number; priceWithTax: number };
}

/**
 * @description
 * Selects the default offer (the "buy box") for a ProductVariant among its offers in the Store.
 * For example, a multi-vendor marketplace can rank offers by a combination of price, Seller rating,
 * and fulfillment speed—or prefer the shop's own offer when it is within a small margin of the
 * cheapest third-party Seller—instead of always picking the lowest price.
 *
 * The API exposes the selected offer as `ProductVariant.defaultOffer`. The `price`, `priceWithTax`,
 * `purchasable`, and `stockLevel` fields on ProductVariant remain those of the shop's own offer,
 * which the cart charges.
 *
 * The strategy runs only when a Seller has an `APPROVED` Listing of the variant in the Store, so a
 * Store without Seller offers uses the shop's price without it.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.offerSelectionStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory products & stock
 * @docsPage OfferSelectionStrategy
 * @since 4.0.0
 */
export interface OfferSelectionStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the default offer, or `undefined` for none. `buyer` is given when the request has a
     * buyer: then each offer has its `buyerPrice`. Each offer's `purchasable` is checked for the
     * same buyer, or for an anonymous buyer without one.
     */
    selectOffer(
        ctx: RequestContext,
        variant: ProductVariant,
        offers: ProductVariantOffer[],
        buyer?: Buyer,
    ): ProductVariantOffer | undefined | Promise<ProductVariantOffer | undefined>;
}
