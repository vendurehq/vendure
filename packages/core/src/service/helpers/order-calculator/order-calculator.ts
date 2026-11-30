import { Injectable } from '@nestjs/common';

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
import { OrderLine } from '../../../entity';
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
export interface ApplyPriceAdjustmentsOptions {
    /**
     * @description
     * Whether the shipping method & rate should be re-evaluated — which may swap the Order's
     * shipping method to a different eligible one. Defaults to `true`.
     */
    recalculateShipping?: boolean;
    /**
     * @description
     * When `recalculateShipping` is `false` (the chosen shipping method & rate are left
     * untouched), this controls whether shipping *promotions* are still re-tested and their
     * adjustments cleared/re-applied. Defaults to the value of `recalculateShipping`, so
     * callers that freeze shipping entirely (e.g. order modification) are unaffected, while
     * read-time recalculation can drop a now-inactive shipping promotion's discount without
     * re-selecting the method.
     */
    recalculateShippingPromotions?: boolean;
    /**
     * @description
     * When `true`, the Promotions already applied to the Order are frozen: their conditions are
     * not re-tested, the existing Adjustments on the OrderLines and ShippingLines are left in
     * place, and `Order.promotions` is not re-built. Only taxes, prices and (unless
     * `recalculateShipping` is `false`) the shipping rate are re-calculated.
     *
     * This is what `modifyOrder` uses to keep the discounts an Order was paid with, see
     * {@link PromotionFreezeStrategy}. The caller is responsible for the Order's `promotions`
     * relation being loaded, since it is kept rather than re-built.
     *
     * The OrderLines keep their discount amounts, so units added to an existing OrderLine get no
     * discount. The shipping discounts are capped at the new shipping price, so a cheaper rate
     * cannot make shipping negative.
     *
     * @default false
     * @since 4.0.0
     */
    freezePromotions?: boolean;
    /**
     * @description
     * Asks the TaxLineCalculationStrategy again for the tax of every OrderLine, ShippingLine and
     * Surcharge, and replaces the absolute tax amounts of a placed Order even where the item did not
     * change. Use it when the
     * tax may differ for an unchanged line, for example after a change of address. Defaults to
     * `false`, so a placed Order keeps the tax amounts that were paid.
     *
     * @since 3.9.0
     */
    recalculateTax?: boolean;
}

/**
 * @description
 * This helper is used when making changes to an Order, to apply all applicable price adjustments to that Order,
 * including:
 *
 * - Promotions
 * - Taxes
 * - Shipping
 *
 * @docsCategory service-helpers
 */
@Injectable()
@Instrument()
export class OrderCalculator {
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
     * Prices the Order with the configured {@link OrderPricingStrategy}, without the line price
     * step: the caller has set the line prices. `updatedOrderLines` are the lines whose tax rates
     * are looked up again on a placed Order. Mutates the Order: the pricing inputs and the snapshot
     * are written to it, and an {@link OrderPricingValidationError} is thrown when the result
     * breaks an invariant.
     *
     * @since 4.0.0 runs the {@link OrderPricingStrategy}
     */
    async applyPriceAdjustments(
        ctx: RequestContext,
        order: Order,
        promotions: Promotion[],
        updatedOrderLines: OrderLine[] = [],
        options?: ApplyPriceAdjustmentsOptions,
    ): Promise<Order> {
        const strategy =
            this.configService.orderOptions?.orderPricingStrategy ?? (await this.getDefaultPricingStrategy());
        await new OrderPricingRunner(this.configService).priceOrder(
            ctx,
            order,
            {
                changedLineIds: updatedOrderLines.map(line => line.id),
                priceLines: false,
                reason: 'recalculation',
                options: options ?? {},
                promotions,
            },
            strategy,
        );
        return order;
    }

    private defaultPricingStrategy: DefaultOrderPricingStrategy | undefined;

    /**
     * A {@link DefaultOrderPricingStrategy} that uses this helper's own dependencies, for when no
     * strategy is configured (unit tests).
     */
    private async getDefaultPricingStrategy(): Promise<DefaultOrderPricingStrategy> {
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
     */
    private taxTargetChanged(order: Order, zone: Zone, countryCode: string | undefined): boolean {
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
}
