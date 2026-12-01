import { Injectable } from '@nestjs/common';
import { TaxLine } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { InternalServerError } from '../../../common/error/errors';
import { Instrument } from '../../../common/instrument-decorator';
import { roundMoney } from '../../../common/round-money';
import { hasTaxAmounts, StoredTaxLine, taxAmountsApply, withoutTaxAmounts } from '../../../common/tax-utils';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { OrderLine, TaxRate } from '../../../entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import {
    applyPromotions,
    applyShipping,
    applyShippingPromotions,
    capShippingDiscounts,
    OrderPricingStepDeps,
    removeIneffectivePromotions,
} from '../order-pricing/order-pricing-steps';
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
     * Applies taxes and promotions to an Order. Mutates the order object.
     * Returns an array of any OrderItems which had new adjustments
     * applied, either tax or promotions.
     */
    async applyPriceAdjustments(
        ctx: RequestContext,
        order: Order,
        promotions: Promotion[],
        updatedOrderLines: OrderLine[] = [],
        options?: ApplyPriceAdjustmentsOptions,
    ): Promise<Order> {
        const freezePromotions = options?.freezePromotions === true;
        if (!freezePromotions) {
            // We reset the promotions array as all promotions
            // must be revalidated on any changes to an Order.
            order.promotions = [];
        }
        const { zone: activeTaxZone, countryCode } = await this.determineTaxTarget(ctx, order);
        const taxTargetChanged = this.taxTargetChanged(order, activeTaxZone, countryCode);
        if (order.taxCountryCode == null && !taxTargetChanged) {
            // The Order has not been calculated since taxCountryCode was added: record the country
            // and keep the taxes it was placed with.
            order.taxCountryCode = countryCode ?? '';
        }
        if (taxTargetChanged) {
            order.taxZoneId = activeTaxZone.id;
            order.taxCountryCode = countryCode ?? '';
        }
        // Absolute tax amounts from the TaxLineCalculationStrategy are held aside while promotions
        // are tested and applied, so that promotions always judge the Order on the tax that the
        // rates give. Otherwise a promotion could see a total that depends on whether it applied
        // in the previous calculation, and turn on and off on every recalculation.
        const recalculateTax = options?.recalculateTax === true;
        const settledTaxAmounts = this.detachTaxAmounts(order.lines);
        const linesWithTaxAmounts = new Set(settledTaxAmounts.keys());
        const settledItemTaxAmounts = this.detachTaxAmounts([
            ...(order.shippingLines ?? []),
            ...(order.surcharges ?? []),
        ]);
        if (recalculateTax || taxTargetChanged) {
            settledTaxAmounts.clear();
            settledItemTaxAmounts.clear();
        }
        const providedTaxAmounts = new Map<OrderLine, TaxLine[] | null>();
        const getTaxRate = this.createTaxRateGetter(ctx, activeTaxZone, countryCode);
        for (const updatedOrderLine of updatedOrderLines) {
            await this.applyTaxesToOrderLine(ctx, order, updatedOrderLine, getTaxRate, providedTaxAmounts);
        }
        this.calculateOrderTotals(order);
        if (order.lines.length) {
            if (taxTargetChanged || recalculateTax) {
                // First apply taxes to the non-discounted prices
                await this.applyTaxes(ctx, order, activeTaxZone, countryCode, providedTaxAmounts);
            }

            if (!freezePromotions) {
                // Then test and apply promotions
                const totalBeforePromotions = order.subTotal;
                await this.applyPromotions(ctx, order, promotions);

                if (order.subTotal !== totalBeforePromotions) {
                    // Finally, re-calculate taxes because the promotions may have
                    // altered the unit prices, which in turn will alter the tax payable.
                    await this.applyTaxes(ctx, order, activeTaxZone, countryCode, providedTaxAmounts);
                }
            }
            // An external system may spread rounding differences across the lines of an order, so in
            // a cart whose lines changed, the amounts of the unchanged lines are not kept either.
            const keepSettled =
                !!order.orderPlacedAt || !this.orderLinesChanged(order, updatedOrderLines, settledTaxAmounts);
            if (!keepSettled) {
                settledTaxAmounts.clear();
                settledItemTaxAmounts.clear();
            }
            // Shipping is judged on the final tax, as are the eligibility checks outside this method.
            await this.attachTaxAmounts(
                ctx,
                order,
                settledTaxAmounts,
                providedTaxAmounts,
                getTaxRate,
                linesWithTaxAmounts,
            );
            this.calculateOrderTotals(order);
        }
        const recalculateShipping = options?.recalculateShipping !== false;
        // Shipping promotions default to following `recalculateShipping`, but can be re-tested
        // independently: read-time recalculation freezes the chosen method/rate yet must still
        // clear a now-inactive shipping promotion's adjustment (clearAdjustments() only runs
        // inside applyShippingPromotions).
        const recalculateShippingPromotions = options?.recalculateShippingPromotions ?? recalculateShipping;
        if (recalculateShipping) {
            await this.applyShipping(ctx, order);
        }
        if (freezePromotions) {
            this.capShippingDiscounts(order);
        } else if (recalculateShippingPromotions) {
            await this.applyShippingPromotions(ctx, order, promotions);
        }
        await this.applyItemTaxAmounts(ctx, order, settledItemTaxAmounts);
        this.calculateOrderTotals(order);
        this.removeIneffectivePromotions(order);
        return order;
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

    /**
     * @description
     * Applies the correct TaxRate to each OrderLine in the order.
     */
    private async applyTaxes(
        ctx: RequestContext,
        order: Order,
        activeZone: Zone,
        countryCode?: string,
        providedTaxAmounts?: Map<OrderLine, TaxLine[] | null>,
    ) {
        const getTaxRate = this.createTaxRateGetter(ctx, activeZone, countryCode);
        for (const line of order.lines) {
            await this.applyTaxesToOrderLine(ctx, order, line, getTaxRate, providedTaxAmounts);
        }
        this.calculateOrderTotals(order);
    }

    /**
     * Whether lines were added to, removed from or repriced in the Order since the stored tax amounts
     * were given.
     */
    private orderLinesChanged(
        order: Order,
        updatedOrderLines: OrderLine[],
        settled: ReadonlyMap<OrderLine, StoredTaxLine[]>,
    ): boolean {
        if (updatedOrderLines.length) {
            return true;
        }
        return order.lines.some(line => {
            const stored = settled.get(line);
            return (
                !!stored &&
                (stored[0].taxBase !== line.getTaxableLineTotal() ||
                    (stored[0].orderLineCount != null && stored[0].orderLineCount !== order.lines.length))
            );
        });
    }

    /**
     * Removes the absolute tax amounts from the OrderLines, so that their tax is derived from the
     * rates, and returns the TaxLines with the amounts.
     */
    private detachTaxAmounts<T extends { taxLines: TaxLine[] }>(lines: T[]): Map<T, TaxLine[]> {
        const detached = new Map<T, TaxLine[]>();
        for (const line of lines) {
            if (hasTaxAmounts(line.taxLines)) {
                detached.set(line, line.taxLines);
                line.taxLines = withoutTaxAmounts(line.taxLines);
            }
        }
        return detached;
    }

    /**
     * Gives each OrderLine back its absolute tax amounts, if they apply to its final taxable total:
     * the amounts the TaxLineCalculationStrategy returned in this calculation, or the ones the line
     * had before it. A placed Order prefers the amounts it had, which are the ones that were paid,
     * so a strategy that answers differently today does not change an unchanged line. A line whose
     * amounts no longer apply is asked again for its final total.
     */
    private async attachTaxAmounts(
        ctx: RequestContext,
        order: Order,
        settled: Map<OrderLine, TaxLine[]>,
        provided: Map<OrderLine, TaxLine[] | null>,
        getTaxRate: (taxCategoryId: ID) => Promise<TaxRate>,
        hadTaxAmounts: ReadonlySet<OrderLine>,
    ) {
        for (const line of order.lines) {
            const candidates = order.orderPlacedAt
                ? [settled.get(line), provided.get(line)]
                : [provided.get(line), settled.get(line)];
            if (!candidates.some(candidate => candidate) && !hadTaxAmounts.has(line)) {
                continue;
            }
            const taxableTotal = line.getTaxableLineTotal();
            const applicable = candidates.find(
                candidate => candidate && taxAmountsApply(candidate, taxableTotal, line.taxLines),
            );
            if (applicable) {
                line.taxLines = applicable;
            } else if (provided.get(line) !== null) {
                await this.applyTaxesToOrderLine(ctx, order, line, getTaxRate);
            }
            // Otherwise the strategy was asked about this line in this calculation and returned no
            // amounts, for example because the ERP is unavailable, so it is not asked again.
        }
    }

    /**
     * Gives ShippingLines and Surcharges absolute tax amounts from the TaxLineCalculationStrategy,
     * if it implements the optional methods for them. An item keeps the amounts it had while its
     * taxable total and rates are unchanged, so the strategy is only asked about items that changed.
     */
    private async applyItemTaxAmounts(
        ctx: RequestContext,
        order: Order,
        settled: Map<ShippingLine | Surcharge, TaxLine[]>,
    ) {
        const { taxLineCalculationStrategy: strategy } = this.configService.taxOptions;
        const items: Array<ShippingLine | Surcharge> = [
            ...(order.shippingLines ?? []),
            ...(order.surcharges ?? []),
        ];
        for (const item of items) {
            const previous = settled.get(item);
            if (previous && taxAmountsApply(previous, item.getTaxableTotal(), item.taxLines)) {
                item.taxLines = previous;
                continue;
            }
            const taxLines =
                item instanceof Surcharge
                    ? await strategy.calculateSurchargeTaxLines?.({
                          ctx,
                          order,
                          surcharge: item,
                          taxLines: item.taxLines,
                      })
                    : await strategy.calculateShippingLineTaxLines?.({
                          ctx,
                          order,
                          shippingLine: item,
                          taxLines: item.taxLines,
                      });
            if (taxLines) {
                item.taxLines = withTaxBase(taxLines, () => item.getTaxableTotal());
            }
        }
    }

    /**
     * Applies the TaxLines from the TaxLineCalculationStrategy to the line. If `providedTaxAmounts`
     * is given, absolute tax amounts are recorded there instead of on the line, to be attached
     * once the line's taxable total is final, and a line that gave no amounts is recorded as null.
     */
    private async applyTaxesToOrderLine(
        ctx: RequestContext,
        order: Order,
        line: OrderLine,
        getTaxRate: (taxCategoryId: ID) => Promise<TaxRate>,
        providedTaxAmounts?: Map<OrderLine, TaxLine[] | null>,
    ) {
        const applicableTaxRate = await getTaxRate(line.taxCategoryId);
        const { taxLineCalculationStrategy } = this.configService.taxOptions;
        const taxLines = await taxLineCalculationStrategy.calculate({
            ctx,
            applicableTaxRate,
            order,
            orderLine: line,
        });
        const withBase = withTaxBase(taxLines, () => line.getTaxableLineTotal(), order.lines.length);
        if (!hasTaxAmounts(withBase)) {
            // Records that the line was asked, and gave no amounts.
            providedTaxAmounts?.set(line, null);
            line.taxLines = taxLines;
            return;
        }
        if (providedTaxAmounts) {
            providedTaxAmounts.set(line, withBase);
            line.taxLines = withoutTaxAmounts(withBase);
        } else {
            line.taxLines = withBase;
        }
    }

    /**
     * @description
     * Returns a memoized function for performing an efficient
     * lookup of the correct TaxRate for a given TaxCategory.
     */
    private createTaxRateGetter(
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

    private get stepDeps(): OrderPricingStepDeps {
        return {
            configService: this.configService,
            shippingMethodService: this.shippingMethodService,
            shippingCalculator: this.shippingCalculator,
            recalculateTotals: order => this.calculateOrderTotals(order),
        };
    }

    private async applyPromotions(ctx: RequestContext, order: Order, promotions: Promotion[]): Promise<void> {
        return applyPromotions(this.stepDeps, ctx, order, promotions);
    }

    private async applyShippingPromotions(ctx: RequestContext, order: Order, promotions: Promotion[]) {
        return applyShippingPromotions(this.stepDeps, ctx, order, promotions);
    }

    private async applyShipping(ctx: RequestContext, order: Order) {
        return applyShipping(this.stepDeps, ctx, order);
    }

    /**
     * @description
     * Scales down the Promotion Adjustments of each ShippingLine whose discount exceeds its price,
     * so that the discount is at most the price. For use when the Promotions are frozen but the
     * shipping price was recalculated: an Adjustment stored against a higher price would otherwise
     * make shipping negative. Does not recalculate the Order's totals.
     *
     * @since 4.0.0
     */
    capShippingDiscounts(order: Order) {
        capShippingDiscounts(order);
    }

    /**
     * @description
     * Applies the shipping Promotions to the Order's ShippingLines again and recalculates its totals,
     * leaving everything else as it is. For use after the price of a ShippingLine was set directly,
     * without recalculating shipping.
     *
     * @since 4.0.0
     */
    async reapplyShippingPromotions(ctx: RequestContext, order: Order, promotions: Promotion[]) {
        await this.applyShippingPromotions(ctx, order, promotions);
        this.calculateOrderTotals(order);
        this.removeIneffectivePromotions(order);
        return order;
    }

    /**
     * @description
     * Sets the totals properties on an Order by summing each OrderLine, and taking
     * into account any Surcharges and ShippingLines. Does not save the Order, so
     * the entity must be persisted to the DB after calling this method.
     *
     * Note that this method does *not* evaluate any taxes or promotions. It assumes
     * that has already been done and is solely responsible for summing the
     * totals.
     */
    public calculateOrderTotals(order: Order) {
        const { orderTaxCalculationStrategy } = this.configService.taxOptions;
        const result = orderTaxCalculationStrategy.calculateOrderTotals(order);
        order.subTotal = result.subTotal;
        order.subTotalWithTax = result.subTotalWithTax;
        order.shipping = result.shipping;
        order.shippingWithTax = result.shippingWithTax;
    }

    private removeIneffectivePromotions(order: Order) {
        removeIneffectivePromotions(order);
    }
}

/**
 * Checks the absolute tax amounts that a TaxLineCalculationStrategy returned, and records on each
 * TaxLine the taxable total that the amounts apply to, so that the tax of any part of the item can
 * be derived later, such as the units that remain after a partial cancellation.
 */
function withTaxBase(taxLines: TaxLine[], getTaxableTotal: () => number, orderLineCount?: number): TaxLine[] {
    const amounts = taxLines.filter(taxLine => taxLine.amount != null).length;
    if (!amounts) {
        return taxLines;
    }
    if (amounts !== taxLines.length) {
        throw new InternalServerError(
            'TaxLineCalculationStrategy must set an amount on all or none of the TaxLines of an item',
        );
    }
    if (taxLines.some(taxLine => !Number.isSafeInteger(taxLine.amount))) {
        throw new InternalServerError('TaxLineCalculationStrategy must return integer tax amounts');
    }
    const taxBase = getTaxableTotal();
    return taxLines.map(
        (taxLine): StoredTaxLine =>
            orderLineCount == null ? { ...taxLine, taxBase } : { ...taxLine, taxBase, orderLineCount },
    );
}
