import { Injectable } from '@nestjs/common';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { InternalServerError } from '../../../common/error/errors';
import { PriceCalculationResult } from '../../../common/types/common-types';
import { ConfigService } from '../../../config/config.service';
import { AddressBasedTaxZoneStrategy } from '../../../config/tax/address-based-tax-zone-strategy';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { TaxOrigin } from '../../../config/tax/tax-zone-strategy';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { TaxRate } from '../../../entity/tax-rate/tax-rate.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { SellerService } from '../../services/seller.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import { carriedCatalogPrices, catalogPriceScopeKey } from '../price-list-resolver/carried-catalog-prices';
import {
    PriceListCatalogOffers,
    PriceListResolutionScope,
    PriceListResolvedPrice,
    PriceListResolver,
} from '../price-list-resolver/price-list-resolver';
import { priceScopeOf } from '../price-list-resolver/price-scope';
import { PreviewTaxUnavailableError, PricePreviewContext } from '../price-preview/preview-context';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

/**
 * @description
 * This helper is used to apply the correct price to a ProductVariant based on the current context
 * including active Store, any current Order, etc. If you use the {@link TransactionalConnection} to
 * directly query ProductVariants, you will find that the `price` and `priceWithTax` properties will
 * always be `null` until you use the `applyChannelPriceAndTax()` method:
 *
 * @example
 * ```ts
 * export class MyCustomService {
 *   constructor(private connection: TransactionalConnection,
 *               private productPriceApplicator: ProductPriceApplicator) {}
 *
 *   getVariant(ctx: RequestContext, id: ID) {
 *     const productVariant = await this.connection
 *       .getRepository(ctx, ProductVariant)
 *       .findOne(id, { relations: ['taxCategory'] });
 *
 *     await this.productPriceApplicator
 *       .applyChannelPriceAndTax(productVariant, ctx);
 *
 *     return productVariant;
 *   }
 * }
 * ```
 *
 * @docsCategory service-helpers
 */
@Injectable()
export class ProductPriceApplicator {
    constructor(
        private configService: ConfigService,
        private taxRateService: TaxRateService,
        private zoneService: ZoneService,
        private requestCache: RequestContextCacheService,
        private priceListResolver: PriceListResolver,
        private sellerService: SellerService,
    ) {}

    /**
     * @description
     * Populates the `price` field with the catalog price in the Store, Market and currency of the
     * context. Make sure that the ProductVariant being passed in has its `taxCategory` relation
     * joined.
     *
     * The catalog price is resolved from the {@link PriceList}s: the public lists of the Store and, for
     * a global Product, the global lists, at a quantity of 1. Variants priced in the same tick are
     * resolved in one query. The price comes with the list's `pricesIncludeTax`, which the
     * {@link ProductVariantPriceCalculationStrategy} receives as `inputPriceIncludesTax`.
     *
     * When the variant has no price in the Store and currency of `ctx`, or `ctx` has no Store or no
     * Market, its `listPrice`, `price` and
     * `priceWithTax` are `null`, never 0, and the {@link ProductVariantPriceCalculationStrategy} is not
     * called. The tax rate and the currency are still applied. Such a variant cannot be bought: the
     * cart gives a `PRICE_MISSING` {@link UnpurchasableVariantError}.
     */
    async applyChannelPriceAndTax(
        variant: ProductVariant,
        ctx: RequestContext,
        order?: Order,
    ): Promise<ProductVariant> {
        const offers = await this.getCatalogOffers(ctx, variant);
        return this.applyResolvedPriceAndTax(variant, ctx, offers?.shop, order);
    }

    /**
     * @description
     * Returns a copy of the variant with the price and tax of an offer in the Store of the context
     * applied, as `applyChannelPriceAndTax()` applies the shop's: for a Seller, the catalog price
     * comes from the Seller's lists, and its base from the Seller's base list. A `sellerId` of `null`
     * is the shop's own offer. A Seller without an `APPROVED` Listing of the variant in the Store has
     * no price. The offers are read from those which the given variant carries, so the variants of a
     * page need no other query. The variant must have its `taxCategory` joined.
     *
     * @since 4.0.0
     */
    async copyWithOfferPrice(
        ctx: RequestContext,
        variant: ProductVariant,
        sellerId: ID | null,
        order?: Order,
    ): Promise<ProductVariant> {
        const offers = await this.getCatalogOffers(ctx, variant);
        const catalogPrice = sellerId == null ? offers?.shop : offers?.sellers.get(String(sellerId))?.price;
        return this.applyResolvedPriceAndTax(
            new ProductVariant(variant),
            ctx,
            catalogPrice,
            order,
            await this.taxOriginOf(ctx, sellerId),
        );
    }

    private async applyResolvedPriceAndTax(
        variant: ProductVariant,
        ctx: RequestContext,
        catalogPrice: PriceListResolvedPrice | undefined,
        order?: Order,
        origin?: TaxOrigin,
    ): Promise<ProductVariant> {
        if (!ctx.market && (ctx.isSellerContext || ctx.isGlobal)) {
            // A Seller context or a global context without a Store has no Market, so no tax zone
            // and no catalog price. A Seller's own Products are in no Store: their prices are those
            // of the Seller's base lists. A Store context always has a Market.
            variant.listPrice = null;
            variant.listPriceIncludesTax = false;
            variant.listPriceList = null;
            return variant;
        }
        const { activeTaxZone, taxRate } = await this.getTaxContext(ctx, variant, order, origin);
        variant.taxRateApplied = taxRate;
        if (catalogPrice) {
            const { price, priceIncludesTax } = await this.calculate(ctx, variant, catalogPrice, {
                activeTaxZone,
                taxRate,
            });
            variant.listPrice = price;
            variant.listPriceIncludesTax = priceIncludesTax;
            variant.listPriceList = { id: catalogPrice.priceListId, code: catalogPrice.priceListCode };
        } else {
            variant.listPrice = null;
            variant.listPriceIncludesTax = false;
            variant.listPriceList = null;
        }
        // A context without a Market (a global context without a Store) has no prices and no currency
        variant.currencyCode = ctx.currencyCode as CurrencyCode;
        return variant;
    }

    /**
     * @description
     * Applies the {@link ProductVariantPriceCalculationStrategy} to a price that the {@link PriceList}s
     * resolved, for example a buyer price, with the tax zone and rate that `applyChannelPriceAndTax()`
     * uses for the variant. The variant must have its `taxCategory` joined. For a price of a
     * Seller's offer, pass the `sellerId`, so that the tax zone and rate are those of the Seller's
     * tax origin, as `copyWithOfferPrice()` uses them.
     *
     * @since 4.0.0
     */
    async calculateResolvedPrice(
        ctx: RequestContext,
        variant: ProductVariant,
        resolvedPrice: PriceListResolvedPrice,
        order?: Order,
        sellerId?: ID | null,
    ): Promise<PriceCalculationResult> {
        const origin = await this.taxOriginOf(ctx, sellerId);
        return this.calculate(
            ctx,
            variant,
            resolvedPrice,
            await this.getTaxContext(ctx, variant, order, origin),
        );
    }

    private async taxOriginOf(ctx: RequestContext, sellerId?: ID | null): Promise<TaxOrigin | undefined> {
        if (sellerId == null) {
            return undefined;
        }
        return this.sellerService.getTaxOrigin(ctx, sellerId);
    }

    /**
     * @description
     * Resolves the catalog prices of the given variants in the scope of `ctx`, in one query, unless
     * a variant already carries its price there. `applyChannelPriceAndTax()` resolves them itself,
     * batched with the variants priced in the same tick, so call this first only when pricing
     * variants one after the other, for example in a loop which awaits each one. A variant carries
     * its prices on the object and on its translated copies, so a price written afterwards is seen
     * by an object of the variant loaded afterwards.
     *
     * @since 4.0.0
     */
    async preloadChannelPrices(ctx: RequestContext, variants: ProductVariant[]): Promise<void> {
        await Promise.all(variants.map(variant => this.getCatalogOffers(ctx, variant)));
    }

    /**
     * @description
     * The catalog prices of the offers of the variant in the scope of `ctx`: the shop's, and those of
     * the Sellers with an `APPROVED` Listing of it in the Store. `undefined` when `ctx` has no Store
     * or no Market. They are loaded with the shop's prices, in the same query when no Seller has a
     * Listing of the variants priced in the same tick.
     *
     * @since 4.0.0
     */
    async getCatalogOffers(
        ctx: RequestContext,
        variant: ProductVariant,
    ): Promise<PriceListCatalogOffers | undefined> {
        const scope = priceScopeOf(ctx);
        if (!scope) {
            return undefined;
        }
        const key = catalogPriceScopeKey(scope);
        const carried = carriedCatalogPrices(variant);
        if (!carried.has(key)) {
            carried.set(key, (await this.getCatalogPriceLoader(ctx, scope, key).load(variant.id)) ?? null);
        }
        return carried.get(key) ?? undefined;
    }

    private async calculate(
        ctx: RequestContext,
        variant: ProductVariant,
        resolvedPrice: PriceListResolvedPrice,
        { activeTaxZone, taxRate }: { activeTaxZone: Zone; taxRate: TaxRate },
    ): Promise<PriceCalculationResult> {
        const { productVariantPriceCalculationStrategy } = this.configService.catalogOptions;
        return productVariantPriceCalculationStrategy.calculate({
            inputPrice: resolvedPrice.price,
            inputPriceIncludesTax: resolvedPrice.pricesIncludeTax ?? undefined,
            priceList: { id: resolvedPrice.priceListId, code: resolvedPrice.priceListCode },
            taxCategory: variant.taxCategory,
            productVariant: variant,
            activeTaxZone,
            ctx,
            taxRate,
        });
    }

    private async getTaxContext(
        ctx: RequestContext,
        variant: ProductVariant,
        order?: Order,
        origin?: TaxOrigin,
    ): Promise<{ activeTaxZone: Zone; taxRate: TaxRate }> {
        const { taxZoneStrategy } = this.configService.taxOptions;
        // The search indexer switches the Store of a single context, and each Store has its own Zones and
        // TaxRates, so the Store is part of the request cache keys
        const storeId = ctx.store?.id ?? '';
        const zones = await this.requestCache.get(ctx, `${CacheKey.AllZones}:${storeId}`, () =>
            this.zoneService.getAllWithMembers(ctx),
        );
        const market = ctx.requireMarket();
        const preview = ctx instanceof PricePreviewContext ? ctx.preview : undefined;
        const destination = preview?.destinationCountryCode;
        if (destination && !order) {
            // Only the built-in strategies have a known address-only contract. A custom
            // strategy may require the full Order, its lines or billing address.
            if (
                taxZoneStrategy.constructor !== AddressBasedTaxZoneStrategy &&
                taxZoneStrategy.constructor !== DefaultTaxZoneStrategy
            ) {
                throw new PreviewTaxUnavailableError();
            }
            // Both the zone and country selectors read shippingAddress.countryCode. This
            // projection stays local to tax resolution and never reaches the buyer strategy.
            order = { shippingAddress: { countryCode: destination } } as Order;
        }
        // The Zone of a Seller's origin is not cached: OrderService clears the cached Zone of an Order
        // by its key when the Order's addresses or Customer change, and a key per Seller would be
        // left with the Zone of the old address
        const activeTaxZone = origin
            ? await taxZoneStrategy.determineTaxZone(ctx, zones, market, order, origin)
            : await this.requestCache.get(ctx, CacheKey.ActiveTaxZone_PPA(ctx, order?.id), () =>
                  taxZoneStrategy.determineTaxZone(ctx, zones, market, order),
              );
        if (!activeTaxZone) {
            if (preview) {
                throw new PreviewTaxUnavailableError();
            }
            throw new InternalServerError('error.no-active-tax-zone');
        }
        // Not cached on the request, see resolveTaxCountryCode().
        const countryCode = await resolveTaxCountryCode(
            taxZoneStrategy,
            ctx,
            market,
            activeTaxZone,
            order,
            origin,
        );
        const taxRate = await this.requestCache.get(
            ctx,
            `applicableTaxRate-${storeId}-${activeTaxZone.id}-${countryCode ?? ''}-${variant.taxCategory.id}`,
            () =>
                this.taxRateService.getApplicableTaxRate(
                    ctx,
                    { countryCode, zone: activeTaxZone },
                    variant.taxCategory,
                ),
        );
        if (preview && (preview.sellerId == null || origin?.sellerId === preview.sellerId)) {
            preview.taxes.set(String(variant.id), { zone: activeTaxZone, countryCode });
        }
        return { activeTaxZone, taxRate };
    }

    /**
     * One loader per RequestContext and scope. The search indexer switches the Store, and with it
     * the Store, Market and currency, of a single RequestContext, so the scope is part of the key,
     * and captured here rather than read from the context when the batch runs. `cache: false`
     * batches without memoizing, as the StockLevelService does, so a price written earlier in the
     * request is not masked.
     */
    private getCatalogPriceLoader(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
        key: string,
    ): DataLoader<ID, PriceListCatalogOffers | undefined> {
        return this.requestCache.get(
            ctx,
            `ProductPriceApplicator.catalogPrices.${key}`,
            () =>
                new DataLoader<ID, PriceListCatalogOffers | undefined>(
                    async variantIds => {
                        const offers = await this.priceListResolver.resolveCatalogOffers(
                            ctx,
                            variantIds as ID[],
                            scope,
                        );
                        return variantIds.map(id => offers.get(String(id)));
                    },
                    { cache: false },
                ),
        );
    }
}
