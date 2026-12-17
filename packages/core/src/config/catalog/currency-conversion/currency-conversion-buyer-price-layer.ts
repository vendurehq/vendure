import { CurrencyCode } from '@vendure/common/lib/generated-types';

import type { RequestContext } from '../../../api/common/request-context';
import type { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { UserInputError } from '../../../common/error/errors';
import type { Injector } from '../../../common/injector';
import { roundMoney } from '../../../common/round-money';
import type { PriceCalculationResult } from '../../../common/types/common-types';
import type { Order } from '../../../entity/order/order.entity';
import type { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import type { ProductPriceApplicator } from '../../../service/helpers/product-price-applicator/product-price-applicator';
import type { RequestContextService } from '../../../service/helpers/request-context/request-context.service';
import { StrategyLayer } from '../../strategy-layer/strategy-layer';
import type {
    ProductVariantBuyerPriceArgs,
    ProductVariantBuyerPriceStrategy,
} from '../product-variant-buyer-price-strategy';

import type { ExchangeRateProvider } from './exchange-rate-provider';

/**
 * @description
 * The options of the {@link CurrencyConversionBuyerPriceLayer}.
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @since 4.0.0
 */
export interface CurrencyConversionBuyerPriceLayerOptions {
    /**
     * @description
     * The currency to convert from. A Store converts only if it has a Market in this currency.
     */
    sourceCurrencyCode: CurrencyCode;
    /**
     * @description
     * Gives the exchange rates.
     */
    exchangeRateProvider: ExchangeRateProvider;
}

/**
 * @description
 * A {@link StrategyLayer} over the {@link ProductVariantBuyerPriceStrategy} that converts the buyer
 * price from another currency when a variant has no price in the Market's currency. For example, a
 * European merchant maintaining prices in EUR can launch in Switzerland (CHF) or Norway (NOK) by
 * converting EUR prices on the fly, while still overriding specific SKUs with explicit local
 * PriceList entries. This layer is inactive unless you add it to the strategy.
 *
 * The layer converts only when the variant has no catalog price in the currency and the inner
 * strategy gives no price either. So a price list in the Market's currency always wins, and a
 * variant with "price on request" stays so. To convert, the layer runs the inner strategy again in
 * a Market of the Store in the `sourceCurrencyCode` (see `RequestContextService.forCurrency()`), so
 * the price lists of that Market apply, at the same quantity and for the same buyer. It then
 * multiplies the price by the rate of the {@link ExchangeRateProvider} and rounds it with the
 * {@link MoneyStrategy}. A tax-inclusive price whose tax rate differs from that of the request is
 * converted without its tax, so that the tax of the request applies.
 *
 * The result's `metadata` contains `convertedFrom` (the source currency) and `rate`. The result
 * omits `appliedPriceList` because the price was converted rather than taken directly from a
 * PriceList.
 *
 * A converted price is a buyer price only. The catalog price (`ProductVariant.price`, the prices of
 * offers and the search index) stays empty, so a storefront reads `buyerPrice` or `buyerPrices`.
 *
 * @example
 * ```ts
 * import {
 *     composeStrategy,
 *     CurrencyCode,
 *     CurrencyConversionBuyerPriceLayer,
 *     DefaultProductVariantBuyerPriceStrategy,
 *     FixedExchangeRateProvider,
 *     VendureConfig,
 * } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *     catalogOptions: {
 *         productVariantBuyerPriceStrategy: composeStrategy(
 *             CurrencyConversionBuyerPriceLayer.with({
 *                 sourceCurrencyCode: CurrencyCode.EUR,
 *                 exchangeRateProvider: new FixedExchangeRateProvider({ EUR: { CHF: 0.95 } }),
 *             }),
 *             new DefaultProductVariantBuyerPriceStrategy(),
 *         ),
 *     },
 * };
 * ```
 *
 * @docsCategory products & stock
 * @docsPage CurrencyConversionBuyerPriceLayer
 * @docsWeight 0
 * @since 4.0.0
 */
export class CurrencyConversionBuyerPriceLayer
    extends StrategyLayer<ProductVariantBuyerPriceStrategy, CurrencyConversionBuyerPriceLayerOptions>
    implements ProductVariantBuyerPriceStrategy
{
    // Close to the base strategy, so that layers such as packaging units work on the converted price
    static priority = 900;

    private requestCache: RequestContextCacheService;
    private requestContextService: RequestContextService;
    private productPriceApplicator: ProductPriceApplicator;

    async init(injector: Injector) {
        // Dynamic import breaks a circular dependency with VendureConfig.
        const { RequestContextCacheService } =
            await import('../../../cache/request-context-cache.service.js');
        const { RequestContextService } =
            await import('../../../service/helpers/request-context/request-context.service.js');
        const { ProductPriceApplicator } =
            await import('../../../service/helpers/product-price-applicator/product-price-applicator.js');
        this.requestCache = injector.get(RequestContextCacheService);
        this.requestContextService = injector.get(RequestContextService);
        this.productPriceApplicator = injector.get(ProductPriceApplicator);
        await this.options.exchangeRateProvider.init?.(injector);
    }

    async destroy() {
        await this.options.exchangeRateProvider.destroy?.();
    }

    async calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        args: ProductVariantBuyerPriceArgs,
    ): Promise<PriceCalculationResult | undefined> {
        const result = await this.inner.calculateUnitPrice(ctx, productVariant, args);
        const from = this.options.sourceCurrencyCode;
        const to = productVariant.currencyCode;
        // A context without a Market has no currency to convert to
        if (result || productVariant.listPrice != null || to == null || to === from) {
            return result;
        }
        const sourceCtx = await this.getSourceContext(ctx, args.order);
        if (!sourceCtx) {
            return undefined;
        }
        const sourceVariant = await this.productPriceApplicator.copyWithOfferPrice(
            sourceCtx,
            productVariant,
            args.sellerId ?? null,
            args.order,
        );
        const source = await this.inner.calculateUnitPrice(sourceCtx, sourceVariant, args);
        if (!source) {
            return undefined;
        }
        const rate = await this.options.exchangeRateProvider.getRate(ctx, { from, to });
        if (rate == null || !Number.isFinite(rate) || rate <= 0) {
            return undefined;
        }
        let { price, priceIncludesTax } = source;
        if (priceIncludesTax && sourceVariant.taxRateApplied.value !== productVariant.taxRateApplied.value) {
            price = sourceVariant.taxRateApplied.netPriceOf(price);
            priceIncludesTax = false;
        }
        const { appliedPriceList, ...metadata } = source.metadata ?? {};
        return {
            price: roundMoney(price * rate),
            priceIncludesTax,
            metadata: { ...metadata, convertedFrom: from, rate },
        };
    }

    /**
     * The context in the source currency. Without an Order, it is made once per request, so that the
     * prices of the request are resolved in batches. With an Order it is made each time: the tax Zone
     * of the Order is cached on the context, and OrderService clears it on `ctx` only, when the
     * addresses or the Customer change. `undefined` for a Store without a Market in the currency.
     */
    private getSourceContext(ctx: RequestContext, order?: Order): Promise<RequestContext | undefined> {
        const currencyCode = this.options.sourceCurrencyCode;
        const create = async () => {
            try {
                return await this.requestContextService.forCurrency(ctx, currencyCode);
            } catch (e) {
                if (e instanceof UserInputError) {
                    return undefined;
                }
                throw e;
            }
        };
        return order
            ? create()
            : this.requestCache.get(ctx, `CurrencyConversionBuyerPriceLayer.context.${currencyCode}`, create);
    }
}
