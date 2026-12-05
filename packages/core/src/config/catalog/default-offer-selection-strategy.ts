import { RequestContext } from '../../api/common/request-context';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { OfferSelectionStrategy, ProductVariantOffer } from './offer-selection-strategy';
import { Buyer } from './product-variant-buyer-price-strategy';

/**
 * @description
 * The default {@link OfferSelectionStrategy}: the cheapest offer with stock. When no offer has
 * stock, the cheapest offer. The shop's own offer wins a tie, and then the offer listed first.
 * With a buyer, the offers are compared by their buyer prices, and an offer with no buyer price is
 * not selected. An offer which the buyer can't buy for any reason but its stock (e.g. a price on
 * request) is not selected either.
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
