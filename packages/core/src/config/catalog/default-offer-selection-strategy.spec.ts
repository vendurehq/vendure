import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { NotPurchasableCause } from '../../common/error/errors';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { DefaultOfferSelectionStrategy } from './default-offer-selection-strategy';
import { ProductVariantOffer } from './offer-selection-strategy';
import { Buyer } from './product-variant-buyer-price-strategy';

const ctx = {} as RequestContext;
const variant = {} as ProductVariant;
const buyer = {} as Buyer;

function offer(
    sellerId: string | null,
    priceWithTax: number | null,
    saleableStock = 10,
    buyerPrice?: number,
    reason?: NotPurchasableCause,
): ProductVariantOffer {
    return {
        sellerId,
        listingId: null,
        price: priceWithTax,
        priceWithTax,
        saleableStock,
        purchasable: reason
            ? { isPurchasable: false, reason }
            : saleableStock > 0
              ? { isPurchasable: true }
              : { isPurchasable: false, reason: 'OUT_OF_STOCK' },
        buyerPrice: buyerPrice == null ? undefined : { price: buyerPrice, priceWithTax: buyerPrice },
    };
}

describe('DefaultOfferSelectionStrategy', () => {
    const strategy = new DefaultOfferSelectionStrategy();
    const select = (offers: ProductVariantOffer[], withBuyer = false) =>
        strategy.selectOffer(ctx, variant, offers, withBuyer ? buyer : undefined)?.sellerId;

    it('selects the cheapest offer', () => {
        expect(select([offer(null, 3000), offer('1', 2700), offer('2', 2900)])).toBe('1');
    });

    it('prefers an offer with stock', () => {
        expect(select([offer(null, 3000), offer('1', 2700, 0), offer('2', 2900)])).toBe('2');
    });

    it('selects the cheapest offer when none has stock', () => {
        expect(select([offer(null, 3000, 0), offer('1', 2700, 0)])).toBe('1');
    });

    it('gives the shop a tie, wherever it is listed', () => {
        expect(select([offer('1', 3000), offer(null, 3000)])).toBeNull();
        expect(select([offer(null, 3000), offer('1', 3000)])).toBeNull();
    });

    it('keeps the first of two Sellers on a tie', () => {
        expect(select([offer('2', 3000), offer('1', 3000)])).toBe('2');
    });

    it('skips an offer with no price', () => {
        expect(select([offer(null, null), offer('1', 2900)])).toBe('1');
        expect(select([offer(null, null)])).toBeUndefined();
    });

    it('skips an offer the buyer cannot buy, but for its stock', () => {
        expect(select([offer(null, 3000), offer('1', 2700, 10, undefined, 'PRICE_ON_REQUEST')])).toBeNull();
        expect(select([offer(null, 3000, 0), offer('1', 2700, 0, undefined, 'PRICE_ON_REQUEST')])).toBeNull();
    });

    it('compares the buyer prices for a buyer, and skips an offer with none', () => {
        const offers = [offer(null, 10000, 10, 10000), offer('1', 9500, 10, 8000), offer('2', 9000)];
        expect(select(offers, true)).toBe('1');
        expect(select(offers)).toBe('2');
    });
});
