import { RequestContext } from '../../api/common/request-context';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { OfferSelectionStrategy, ProductVariantOffer } from './offer-selection-strategy';
import { Buyer } from './product-variant-buyer-price-strategy';

/**
 * @description
 * The default {@link OfferSelectionStrategy} selects the cheapest in-stock offer, or the cheapest
 * offer overall when no offer has stock. The shop's own offer wins a tie, followed by the first
 * offer in the list. When a buyer is present, offers are compared by their buyer prices, and an
 * offer with no buyer price is excluded. Any offer the buyer cannot buy for a reason other than
 * stock (such as price on request) is also excluded.
 *
 * @docsCategory products & stock
 * @docsPage OfferSelectionStrategy
 * @since 4.0.0
 */
export class DefaultOfferSelectionStrategy implements OfferSelectionStrategy {
    selectOffer(
        _ctx: RequestContext,
        _variant: ProductVariant,
        offers: ProductVariantOffer[],
        buyer?: Buyer,
    ): ProductVariantOffer | undefined {
        const priceOf = (offer: ProductVariantOffer) =>
            buyer ? offer.buyerPrice?.priceWithTax : (offer.priceWithTax ?? undefined);
        const priced = offers.filter(
            offer =>
                priceOf(offer) != null &&
                (offer.purchasable.isPurchasable || offer.purchasable.reason === 'OUT_OF_STOCK'),
        );
        const inStock = priced.filter(offer => offer.saleableStock > 0);
        const candidates = inStock.length ? inStock : priced;
        let selected: ProductVariantOffer | undefined;
        for (const offer of candidates) {
            if (!selected) {
                selected = offer;
                continue;
            }
            const price = priceOf(offer) as number;
            const selectedPrice = priceOf(selected) as number;
            if (price < selectedPrice || (price === selectedPrice && offer.sellerId == null)) {
                selected = offer;
            }
        }
        return selected;
    }
}
