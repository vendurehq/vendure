import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { InternalServerError } from '../../../common/error/errors';
import { Injector } from '../../../common/injector';
import { Instrument } from '../../../common/instrument-decorator';
import { roundMoney } from '../../../common/round-money';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { DefaultOrderPricingStrategy } from '../../../config/order/default-order-pricing-strategy';
import { OrderPricingOptions, OrderPricingStrategy } from '../../../config/order/order-pricing-strategy';
import { OrderLine, TaxRate } from '../../../entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import { OrderPricingRunner } from '../order-pricing/order-pricing-runner';
import { ShippingCalculator } from '../shipping-calculator/shipping-calculator';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

/**
 * @description
 * Options passed to {@link OrderService.applyPriceAdjustments} and {@link OrderCalculator.applyPriceAdjustments}.
 *
 * @docsCategory orders
 * @docsPage OrderRecalculationStrategy
 * @since 3.8.0
 */
export type ApplyPriceAdjustmentsOptions = OrderPricingOptions;

/**
 * @description
 * Prices an Order with the configured {@link OrderPricingStrategy}, and resolves the tax target
 * that pricing uses.
 *
 * @docsCategory service-helpers
 */
@Injectable()
@Instrument()
export class OrderCalculator {
    private defaultPricingStrategy: DefaultOrderPricingStrategy | undefined;

    constructor(
        private configService: ConfigService,
        private zoneService: ZoneService,
        private taxRateService: TaxRateService,
        private shippingMethodService: ShippingMethodService,
        private shippingCalculator: ShippingCalculator,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Prices the Order with the configured {@link OrderPricingStrategy} and writes the prices to
     * the Order and its parts. The list prices of the lines are kept as they are: only the
     * `updatedOrderLines` are rated again. Mutates the order object; nothing is saved.
     */
    async applyPriceAdjustments(
        ctx: RequestContext,
        order: Order,
        promotions: Promotion[],
        updatedOrderLines: OrderLine[] = [],
        options?: ApplyPriceAdjustmentsOptions,
    ): Promise<Order> {
        await new OrderPricingRunner(this.configService).priceAndStore(
            ctx,
            order,
            {
                changedLineIds: updatedOrderLines.map(line => line.id),
                priceLines: false,
                reason: 'recalculation',
                options: options ?? {},
                promotions,
            },
            await this.getPricingStrategy(),
        );
        return order;
    }

    /**
     * The configured strategy. A test setup with a partial config gets the default one.
     */
    private async getPricingStrategy(): Promise<OrderPricingStrategy> {
        const configured = this.configService.orderOptions?.orderPricingStrategy;
        if (configured) {
            return configured;
        }
        if (!this.defaultPricingStrategy) {
            const strategy = new DefaultOrderPricingStrategy();
            const deps: Record<string, unknown> = {
                ConfigService: this.configService,
                OrderCalculator: this,
                TaxRateService: this.taxRateService,
                ShippingMethodService: this.shippingMethodService,
                ShippingCalculator: this.shippingCalculator,
            };
            await strategy.init({ get: (type: { name: string }) => deps[type.name] } as unknown as Injector);
            this.defaultPricingStrategy = strategy;
        }
        return this.defaultPricingStrategy;
    }

    /**
     * @description
     * Returns the active tax Zone and the tax country of the Order, from the configured
     * {@link TaxZoneStrategy}. The country is resolved on every call, so that it always reflects
     * the current state of the Order.
     *
     * @internal
     */
    async determineTaxTarget(
        ctx: RequestContext,
        order: Order,
    ): Promise<{ zone: Zone; countryCode: string | undefined }> {
        const { taxZoneStrategy } = this.configService.taxOptions;
        const zones = await this.zoneService.getAllWithMembers(ctx);
        const zone = await this.requestContextCache.get(
            ctx,
            CacheKey.ActiveTaxZone(ctx.channelId, order.id),
            () => taxZoneStrategy.determineTaxZone(ctx, zones, ctx.channel, order),
        );
        if (!zone) {
            throw new InternalServerError('error.no-active-tax-zone');
        }
        const countryCode = await resolveTaxCountryCode(taxZoneStrategy, ctx, ctx.channel, zone, order);
        return { zone, countryCode };
    }

    /**
     * @description
     * Whether the tax Zone or the tax country differs from the one the Order was last calculated
     * with. An Order whose `taxCountryCode` is still `null` was calculated before the field existed,
     * so only its Zone is compared.
     *
     * @internal
     */
    taxTargetChanged(order: Order, zone: Zone, countryCode: string | undefined): boolean {
        if (!order.taxZoneId || !idsAreEqual(order.taxZoneId, zone.id)) {
            return true;
        }
        return order.taxCountryCode != null && order.taxCountryCode !== (countryCode ?? '');
    }

    /**
     * @description
     * Whether the tax Zone or the tax country of an Order which has been calculated before has
     * changed since then, so that every OrderLine must be priced again. An Order which has not been
     * calculated yet, such as a new seller Order, keeps the prices of its lines.
     *
     * @internal
     */
    async taxTargetChangedSinceLastCalculation(ctx: RequestContext, order: Order): Promise<boolean> {
        if (order.taxZoneId == null) {
            return false;
        }
        const { zone, countryCode } = await this.determineTaxTarget(ctx, order);
        return this.taxTargetChanged(order, zone, countryCode);
    }

    /**
     * @description
     * Converts the `initialListPrice` of a line to the form of its new price, when a change of the
     * tax Zone or country turns a tax-inclusive price into a net price, or back. The net price is
     * taken out at the rate that the Channel's prices include, as
     * {@link DefaultProductVariantPriceCalculationStrategy} does. A gross price which nets out to
     * the recorded net price is unchanged, so rounding does not count as a price change. When the
     * merchant has changed the price, converting a net price back to gross can differ from the
     * gross price the line was added at by one unit of rounding.
     *
     * A custom {@link ProductVariantPriceCalculationStrategy} that takes the net out at another
     * rate makes the converted price differ from the new one, so the
     * {@link ChangedPriceHandlingStrategy} is called for the line as for a price change.
     *
     * @internal
     */
    async convertInitialListPrice(
        ctx: RequestContext,
        line: OrderLine,
        newPrice: { price: number; priceIncludesTax: boolean },
    ): Promise<void> {
        const initialListPrice = line.initialListPrice;
        if (initialListPrice == null || line.listPriceIncludesTax === newPrice.priceIncludesTax) {
            return;
        }
        const includedRate = await this.taxRateService.findIncludedTaxRate(
            ctx,
            ctx.channel,
            line.taxCategoryId,
        );
        if (!includedRate) {
            // No tax is taken out, so the price has the same value in both forms
            return;
        }
        if (newPrice.priceIncludesTax) {
            const unchanged = roundMoney(includedRate.netPriceOf(newPrice.price)) === initialListPrice;
            line.initialListPrice = unchanged
                ? newPrice.price
                : roundMoney(includedRate.grossPriceOf(initialListPrice));
        } else {
            line.initialListPrice = roundMoney(includedRate.netPriceOf(initialListPrice));
        }
    }

    /**
     * @description
     * Returns a memoized function for performing an efficient
     * lookup of the correct TaxRate for a given TaxCategory.
     *
     * @internal
     */
    createTaxRateGetter(
        ctx: RequestContext,
        activeZone: Zone,
        countryCode?: string,
    ): (taxCategoryId: ID) => Promise<TaxRate> {
        const taxRateCache = new Map<ID, TaxRate>();

        return async (taxCategoryId: ID): Promise<TaxRate> => {
            const cached = taxRateCache.get(taxCategoryId);
            if (cached) {
                return cached;
            }
            const rate = await this.taxRateService.getApplicableTaxRate(
                ctx,
                { countryCode, zone: activeZone },
                taxCategoryId,
            );
            taxRateCache.set(taxCategoryId, rate);
            return rate;
        };
    }
}
