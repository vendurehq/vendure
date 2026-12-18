import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import { isPromotionAdjustment } from '../../common/order-pricing/promotion-adjustments';
import { Logger } from '../logger/vendure-logger';
import { StrategyLayer } from '../strategy-layer/strategy-layer';
import { DefaultTaxLineCalculationStrategy } from '../tax/default-tax-line-calculation-strategy';

import { DefaultOrderItemPriceCalculationStrategy } from './default-order-item-price-calculation-strategy';
import { DefaultOrderPricingStrategy } from './default-order-pricing-strategy';
import {
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingProblemCode,
    OrderPricingStrategy,
} from './order-pricing-strategy';

const UNAVAILABLE_MESSAGE = 'The prices are an estimate, because the price service is unavailable';

/**
 * @description
 * Options of {@link EstimateOnErrorLayer}.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface EstimateOnErrorLayerOptions {
    /**
     * @description
     * Whether an error of the strategy inside gives an estimate, for example a timeout or a
     * network error of the price service. Any other error is thrown, so a bug in the strategy
     * doesn't look like the service being down. Return `true` to estimate on every error.
     */
    shouldEstimate: (error: unknown) => boolean;
}

/**
 * @description
 * Prices an active Order with Vendure's own steps when the strategy inside it throws an error that
 * `shouldEstimate` accepts, for example because an external price service is down. The result is
 * an `estimate` with a `PRICING_UNAVAILABLE` pricing problem. The problem has a fixed message,
 * because the Shop API shows it, and the error is logged. The customer sees prices, and the
 * default {@link OrderProcess} refuses the move to `ArrangingPayment` while
 * `arrangingPaymentRequiresFinalPrices` is on. The next pricing run that succeeds replaces the
 * estimate.
 *
 * The estimate uses {@link DefaultOrderItemPriceCalculationStrategy},
 * {@link DefaultTaxLineCalculationStrategy}, the Order's promotions and its shipping. The discounts
 * and charges that the strategy inside put on the lines are dropped, and the stored `pricingMeta`
 * is kept, so the strategy can pick up where it was. A line the strategy owns, one with a
 * `pricingKey` such as a free gift, keeps its stored price, discounts and charges.
 *
 * A placed Order is never estimated: the error is thrown, so a modification fails and the paid
 * prices stay.
 *
 * It is added with `with()`, because it needs its options. Its priority of 100 puts it outside
 * the usual layers, so it catches their errors too.
 *
 * @example
 * ```ts
 * import { composeStrategy, DefaultOrderPricingStrategy, EstimateOnErrorLayer } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *     orderOptions: {
 *         orderPricingStrategy: composeStrategy(
 *             EstimateOnErrorLayer.with({ shouldEstimate: error => error instanceof ErpUnavailableError }),
 *             ErpPricingLayer,
 *             new DefaultOrderPricingStrategy(),
 *         ),
 *     },
 * };
 * ```
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export class EstimateOnErrorLayer extends StrategyLayer.passThrough<
    OrderPricingStrategy,
    EstimateOnErrorLayerOptions
>() {
    static priority = 100;
    private fallback: DefaultOrderPricingStrategy;

    async init(injector: Injector) {
        this.fallback = new DefaultOrderPricingStrategy({
            stepStrategies: {
                orderItemPriceCalculationStrategy: new DefaultOrderItemPriceCalculationStrategy(),
                taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
            },
        });
        await this.fallback.init(injector);
    }

    async destroy() {
        await this.fallback?.destroy();
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        try {
            return await this.inner.priceOrder(ctx, input);
        } catch (error) {
            const { order } = input;
            if (order.orderPlacedAt || !this.options.shouldEstimate(error)) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            Logger.warn(`Order ${order.code} is priced as an estimate: ${message}`, 'EstimateOnErrorLayer');
            // The strategy inside may have left its own parts on the working copy. The promotions
            // step puts the promotion discounts back. A line the strategy owns (one with a
            // `pricingKey`, such as a free gift) keeps its stored price and parts, so a free gift
            // stays free in the estimate.
            const customerLines = order.lines.filter(line => line.pricingKey == null);
            for (const line of customerLines) {
                line.adjustments = (line.adjustments ?? []).filter(isPromotionAdjustment);
                line.charges = [];
            }
            const result = await this.fallback.priceOrder(ctx, {
                ...input,
                priceLines: true,
                changedLineIds: customerLines.map(line => line.id),
            });
            return {
                ...result,
                status: 'estimate',
                meta: { ...(order.pricingMeta ?? {}), ...(result.meta ?? {}) },
                problems: [
                    ...(result.problems ?? []),
                    // The error can name internal systems, and the problems reach the Shop API
                    { code: OrderPricingProblemCode.PRICING_UNAVAILABLE, message: UNAVAILABLE_MESSAGE },
                ],
            };
        }
    }
}
