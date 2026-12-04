import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { InternalServerError } from '../../../common/error/errors';
import { PriceCalculationResult } from '../../../common/types/common-types';
import { ConfigService } from '../../../config/config.service';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { TaxRate } from '../../../entity/tax-rate/tax-rate.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import {
    PriceListResolutionScope,
    PriceListResolvedPrice,
    PriceListResolver,
} from '../price-list-resolver/price-list-resolver';
import { priceScopeOf } from '../price-list-resolver/price-scope';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

/**
 * @description
 * This helper is used to apply the correct price to a ProductVariant based on the current context
 * including active Channel, any current Order, etc. If you use the {@link TransactionalConnection} to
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
    /**
     * The catalog prices which a variant object carries, per scope: loaded by
     * `preloadChannelPrices()` or by an earlier `applyChannelPriceAndTax()` on the same object. `null`
     * is a variant with no price in the scope.
     */
    private carried = new WeakMap<ProductVariant, Map<string, PriceListResolvedPrice | null>>();

    constructor(
        private configService: ConfigService,
        private taxRateService: TaxRateService,
        private zoneService: ZoneService,
        private requestCache: RequestContextCacheService,
        private priceListResolver: PriceListResolver,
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
        const catalogPrice = await this.getCatalogPrice(ctx, variant);
        const { activeTaxZone, taxRate } = await this.getTaxContext(ctx, variant, order);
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
        variant.currencyCode = ctx.currencyCode;
        return variant;
    }

    /**
     * @description
     * Applies the {@link ProductVariantPriceCalculationStrategy} to a price that the {@link PriceList}s
     * resolved, for example a buyer price, with the tax zone and rate that `applyChannelPriceAndTax()`
     * uses for the variant. The variant must have its `taxCategory` joined.
     *
     * @since 4.0.0
     */
    async calculateResolvedPrice(
        ctx: RequestContext,
        variant: ProductVariant,
        resolvedPrice: PriceListResolvedPrice,
        order?: Order,
    ): Promise<PriceCalculationResult> {
        return this.calculate(ctx, variant, resolvedPrice, await this.getTaxContext(ctx, variant, order));
    }

    /**
     * @description
     * Resolves the catalog prices of the given variants in the scope of `ctx`, in one query, unless
     * a variant already carries its price there. `applyChannelPriceAndTax()` resolves them itself,
     * batched with the variants priced in the same tick, so call this first only when pricing
     * variants one after the other, for example in a loop which awaits each one. A variant carries
     * its prices only on the object, so a price written afterwards is seen by another object of the
     * variant.
     *
     * @since 4.0.0
     */
    async preloadChannelPrices(ctx: RequestContext, variants: ProductVariant[]): Promise<void> {
        await Promise.all(variants.map(variant => this.getCatalogPrice(ctx, variant)));
    }

    /**
     * Gives a copy of a variant object, such as its translation, the catalog prices which the
     * original carries, so that pricing the copy runs no second query.
     *
     * @internal
     */
    carryCatalogPrices(from: ProductVariant, to: ProductVariant): void {
        const carried = this.carried.get(from);
        if (carried) {
            this.carried.set(to, carried);
        }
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
    ): Promise<{ activeTaxZone: Zone; taxRate: TaxRate }> {
        const { taxZoneStrategy } = this.configService.taxOptions;
        const zones = await this.requestCache.get(ctx, CacheKey.AllZones, () =>
            this.zoneService.getAllWithMembers(ctx),
        );
        // TODO(v4-channels P3-3): TaxZoneStrategy.determineTaxZone(ctx, zones, channel, order) takes a Channel; pass ctx.market once it takes a Market.
        const activeTaxZone = await this.requestCache.get(
            ctx,
            CacheKey.ActiveTaxZone_PPA(ctx.marketId, order?.id),
            () => taxZoneStrategy.determineTaxZone(ctx, zones, ctx.channel, order),
        );
        if (!activeTaxZone) {
            throw new InternalServerError('error.no-active-tax-zone');
        }
        // Not cached on the request, see resolveTaxCountryCode().
        const countryCode = await resolveTaxCountryCode(
            taxZoneStrategy,
            ctx,
            // TODO(v4-channels P3-3): resolveTaxCountryCode(strategy, ctx, channel, zone, order) takes a Channel; pass ctx.market once it takes a Market.
            ctx.channel,
            activeTaxZone,
            order,
        );
        const taxRate = await this.requestCache.get(
            ctx,
            `applicableTaxRate-${activeTaxZone.id}-${countryCode ?? ''}-${variant.taxCategory.id}`,
            () =>
                this.taxRateService.getApplicableTaxRate(
                    ctx,
                    { countryCode, zone: activeTaxZone },
                    variant.taxCategory,
                ),
        );
        return { activeTaxZone, taxRate };
    }

    /**
     * The catalog price of the variant in the scope of `ctx`: the one the variant object carries,
     * or else resolved through the loader of the scope, and then carried.
     */
    private async getCatalogPrice(
        ctx: RequestContext,
        variant: ProductVariant,
    ): Promise<PriceListResolvedPrice | undefined> {
        const scope = priceScopeOf(ctx);
        if (!scope) {
            return undefined;
        }
        const key = scopeKey(scope);
        const carried = this.carried.get(variant) ?? new Map<string, PriceListResolvedPrice | null>();
        if (!carried.has(key)) {
            carried.set(key, (await this.getCatalogPriceLoader(ctx, scope, key).load(variant.id)) ?? null);
            this.carried.set(variant, carried);
        }
        return carried.get(key) ?? undefined;
    }

    /**
     * One loader per RequestContext and scope. The search indexer switches the Channel, and with it
     * the Store, Market and currency, of a single RequestContext, so the scope is part of the key,
     * and captured here rather than read from the context when the batch runs. `cache: false`
     * batches without memoizing, as the StockLevelService does, so a price written earlier in the
     * request is not masked.
     */
    private getCatalogPriceLoader(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
        key: string,
    ): DataLoader<ID, PriceListResolvedPrice | undefined> {
        return this.requestCache.get(
            ctx,
            `ProductPriceApplicator.catalogPrices.${key}`,
            () =>
                new DataLoader<ID, PriceListResolvedPrice | undefined>(
                    async variantIds => {
                        const prices = await this.priceListResolver.resolveCatalogPrices(
                            ctx,
                            variantIds as ID[],
                            scope,
                        );
                        return variantIds.map(id => prices.get(String(id)));
                    },
                    { cache: false },
                ),
        );
    }
}

function scopeKey(scope: PriceListResolutionScope): string {
    return `${String(scope.storeId)}:${String(scope.marketId)}:${scope.currencyCode}`;
}
