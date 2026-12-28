import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { ProductVariantOffer } from '../../../config/catalog/offer-selection-strategy';
import { IN_LIST_CHUNK_SIZE } from '../../../connection/in-list-chunk-size';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { findCatalogGates } from '../store-enabled-checker/catalog-gates';

import { isNoActiveTaxZoneError, MarketOfferResolver } from './market-offer-resolver';

vi.mock('../store-enabled-checker/catalog-gates', () => ({
    findCatalogGates: vi.fn(),
    catalogGateFailsCondition: () => 'in the list',
}));

const ctx = {} as RequestContext;
const SHOP = 'shop';

/** The price and stock of an offer, by the id of its Seller */
type Offers = Record<string, { price: number | null; stock: number }>;

function setup(offers: Offers, idsNotInMarket: number[] = []) {
    const statements: number[][] = [];
    const createQueryBuilder = () => {
        let ids: number[] = [];
        const qb = {
            select: () => qb,
            where: (_: string, { assortmentVariantIds }: { assortmentVariantIds: number[] }) => {
                ids = assortmentVariantIds;
                statements.push(ids);
                return qb;
            },
            andWhere: () => qb,
            getRawMany: () =>
                Promise.resolve(ids.filter(id => idsNotInMarket.includes(id)).map(id => ({ id }))),
        };
        return qb;
    };
    const selectOffer = vi.fn((_ctx: RequestContext, _variant: ProductVariant, all: ProductVariantOffer[]) =>
        all
            .filter(offer => offer.purchasable.isPurchasable)
            .sort((a, b) => (a.price as number) - (b.price as number))
            .at(0),
    );
    const sellers = Object.keys(offers).filter(id => id !== SHOP);
    const resolver = new MarketOfferResolver(
        { getRepository: () => ({ manager: {}, createQueryBuilder }) } as any,
        { catalogOptions: { offerSelectionStrategy: { selectOffer } } } as any,
        {
            preloadStorePrices: () => Promise.resolve(),
            getCatalogOffers: () =>
                Promise.resolve({
                    sellers: new Map(sellers.map(id => [id, { sellerId: id, listingId: `listing-${id}` }])),
                }),
            copyWithOfferPrice: (_ctx: RequestContext, variant: ProductVariant, sellerId: string | null) => {
                const { price } = offers[sellerId ?? SHOP];
                return Promise.resolve({ id: variant.id, listPrice: price, price, priceWithTax: price });
            },
        } as any,
        {
            getSaleableStockLevel: (_ctx: RequestContext, _variant: unknown, offer?: { sellerId: string }) =>
                Promise.resolve(offers[offer?.sellerId ?? SHOP].stock),
        } as any,
        {} as any,
    );
    return { resolver, selectOffer, statements };
}

const variantOf = (id = 1, enabled = true) => ({ id, productId: 10, enabled }) as unknown as ProductVariant;
const products = new Map([['10', { id: 10, enabled: true } as unknown as Product]]);
const listed = { products: new Set(['10']), variants: new Set(['1']) };
const listedBySellersOnly = { products: new Set(['10']), variants: new Set<string>() };

describe('MarketOfferResolver', () => {
    beforeEach(() => {
        vi.mocked(findCatalogGates).mockResolvedValue({ marketId: 1 });
    });

    it('resolves nothing for no variants', async () => {
        const { resolver, statements } = setup({});
        expect(await resolver.resolve(ctx, [], products, listed)).toEqual([]);
        expect(statements).toEqual([]);
    });

    it('shows the offer of the shop when no Seller sells the variant', async () => {
        const { resolver, selectOffer } = setup({ [SHOP]: { price: 100, stock: 5 } });
        const [result] = await resolver.resolve(ctx, [variantOf()], products, listed);
        expect(result).toMatchObject({ enabled: true, inStock: true, notPurchasableReason: null });
        expect(result.shown).toMatchObject({ sellerId: null, price: 100 });
        expect(selectOffer).not.toHaveBeenCalled();
    });

    it('gives the reason of the offer which is shown', async () => {
        const noStock = setup({ [SHOP]: { price: 100, stock: 0 } });
        const [outOfStock] = await noStock.resolver.resolve(ctx, [variantOf()], products, listed);
        expect(outOfStock).toMatchObject({ inStock: false, notPurchasableReason: 'OUT_OF_STOCK' });

        const noPrice = setup({ [SHOP]: { price: null, stock: 5 } });
        const [unpriced] = await noPrice.resolver.resolve(ctx, [variantOf()], products, listed);
        expect(unpriced).toMatchObject({ priced: [], notPurchasableReason: 'PRICE_MISSING' });
    });

    it('selects among the offers of the shop and the Sellers, with the variant unchanged', async () => {
        const { resolver, selectOffer } = setup({
            [SHOP]: { price: 100, stock: 5 },
            s1: { price: 80, stock: 5 },
        });
        const variant = variantOf();
        const [result] = await resolver.resolve(ctx, [variant], products, listed);
        expect(result.shown).toMatchObject({ sellerId: 's1', listingId: 'listing-s1', price: 80 });
        expect(result.priced).toHaveLength(2);
        expect(selectOffer.mock.calls[0][1]).toBe(variant);
        expect(variant).toEqual(variantOf());
    });

    it('leaves the offer of the shop out when only Sellers sell the variant', async () => {
        const { resolver } = setup({ [SHOP]: { price: 50, stock: 5 }, s1: { price: 80, stock: 5 } });
        const [result] = await resolver.resolve(ctx, [variantOf()], products, listedBySellersOnly);
        expect(result).toMatchObject({ enabled: true, notPurchasableReason: null });
        expect(result.priced.map(offer => offer.sellerId)).toEqual(['s1']);
    });

    it('has a missing price when no offer is selected', async () => {
        const { resolver } = setup({ [SHOP]: { price: 50, stock: 5 }, s1: { price: null, stock: 5 } });
        const [result] = await resolver.resolve(ctx, [variantOf()], products, listedBySellersOnly);
        expect(result).toMatchObject({ enabled: true, notPurchasableReason: 'PRICE_MISSING' });
        expect(result.shown).toBeUndefined();
    });

    it('keeps the price of the shop for a disabled variant', async () => {
        const { resolver } = setup({ [SHOP]: { price: 100, stock: 5 } });
        const [result] = await resolver.resolve(ctx, [variantOf(1, false)], products, listed);
        expect(result).toMatchObject({ enabled: false, priced: [], notPurchasableReason: 'NOT_LISTED' });
        expect(result.shown).toMatchObject({ price: 100 });
    });

    it('tells a variant outside the assortment of the Market from one which is not listed', async () => {
        const { resolver } = setup({ [SHOP]: { price: 100, stock: 5 } }, [1]);
        const [result] = await resolver.resolve(ctx, [variantOf()], products, listed);
        expect(result).toMatchObject({ enabled: false, notPurchasableReason: 'NOT_IN_MARKET' });
    });

    it('checks the assortment of many variants in chunks', async () => {
        const last = IN_LIST_CHUNK_SIZE + 1;
        const { resolver, statements } = setup({ [SHOP]: { price: 100, stock: 5 } }, [last]);
        const variants = Array.from({ length: last }, (_, i) => variantOf(i + 1));
        const results = await resolver.resolve(ctx, variants, products, listed);
        expect(statements.map(ids => ids.length)).toEqual([IN_LIST_CHUNK_SIZE, 1]);
        expect(results[last - 1].notPurchasableReason).toBe('NOT_IN_MARKET');
    });

    it('names a Product which was not given', async () => {
        const { resolver } = setup({ [SHOP]: { price: 100, stock: 5 } });
        await expect(resolver.resolve(ctx, [variantOf()], new Map(), listed)).rejects.toThrow(
            'The Product 10 of the ProductVariant 1 was not given',
        );
    });
});

describe('isNoActiveTaxZoneError()', () => {
    it('is true only for the error of a Market without a tax zone', () => {
        expect(isNoActiveTaxZoneError(new InternalServerError('error.no-active-tax-zone'))).toBe(true);
        expect(isNoActiveTaxZoneError(new InternalServerError('error.other'))).toBe(false);
        expect(isNoActiveTaxZoneError(new Error('error.no-active-tax-zone'))).toBe(false);
    });
});
