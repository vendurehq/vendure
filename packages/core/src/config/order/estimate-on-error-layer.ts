import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import { Logger } from '../logger/vendure-logger';
import { StrategyLayer } from '../strategy-layer/strategy-layer';
import { DefaultTaxLineCalculationStrategy } from '../tax/default-tax-line-calculation-strategy';

import { DefaultOrderItemPriceCalculationStrategy } from './default-order-item-price-calculation-strategy';
import { DefaultOrderPricingStrategy } from './default-order-pricing-strategy';
import { OrderPriceResult, OrderPricingInput, OrderPricingStrategy } from './order-pricing-strategy';

/**
 * @description
 * Options of {@link EstimateOnErrorLayer}.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface EstimateOnErrorLayerOptions {
    /**
     * Whether the error should give an estimate. By default every error does.
     */
    shouldEstimate?: (error: unknown) => boolean;
}

/**
 * @description
 * Prices a cart with Vendure's own steps when the strategy inside fails, for example because the
 * ERP is down (RFC OSS-1571, 6.3; SAP-17). The result has the status `estimate` and a
 * `PRICING_UNAVAILABLE` problem, so the cart shows prices but checkout is refused while
 * `arrangingPaymentRequiresFinalPrices` is on. A placed order never gets an estimate: the error is
 * thrown, so a modification fails and the paid prices stay.
 *
 * The estimate uses the built-in line price and tax strategies, the configured promotions and
 * shipping. The stored `pricingMeta` is kept, so the strategy can pick up again where it was.
 *
 * Place it outermost, which its priority of 100 does with the usual layers.
 *
 * @example
 * ```ts
 * orderOptions: {
 *     orderPricingStrategy: composeStrategy(EstimateOnErrorLayer, ErpLayer, new DefaultOrderPricingStrategy()),
 * }
 * ```
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export class EstimateOnErrorLayer extends StrategyLayer.passThrough<
    OrderPricingStrategy,
    EstimateOnErrorLayerOptions | undefined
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

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        try {
            return await this.inner.priceOrder(ctx, input);
        } catch (error) {
            const { order } = input;
            if (order.orderPlacedAt || this.options?.shouldEstimate?.(error) === false) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            Logger.warn(`Order ${order.code} priced as an estimate: ${message}`, 'EstimateOnErrorLayer');
            // The inner strategy may have left its prices on the working copy: price every line again.
            const result = await this.fallback.priceOrder(ctx, {
                ...input,
                priceLines: true,
                changedLineIds: order.lines.map(line => line.id),
            });
            return {
                ...result,
                status: 'estimate',
                meta: { ...(order.pricingMeta ?? {}), ...(result.meta ?? {}) },
                problems: [...(result.problems ?? []), { code: 'PRICING_UNAVAILABLE', message }],
            };
        }
    }
}
