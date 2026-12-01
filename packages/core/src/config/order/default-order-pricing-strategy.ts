import { AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { readWithFrozenPriceInputs } from '../../common/order-pricing/frozen-price-reads';
import type { OrderCalculator } from '../../service/helpers/order-calculator/order-calculator';
import type { OrderPricingStepDeps } from '../../service/helpers/order-pricing/order-pricing-steps';
import type { ProductVariantService } from '../../service/services/product-variant.service';
import type { TaxRateService } from '../../service/services/tax-rate.service';
import type { ConfigService } from '../config.service';

import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import {
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
} from '../../common/order-pricing/order-price-snapshot-types';
import {
    OrderLinePricingInput,
    orderLinePrice,
    orderLinePriceValues,
    orderLineUnitPriceChangeSinceAdded,
    shippingLinePriceValues,
    surchargePriceValues,
} from '../../common/order-pricing/price-arithmetic';
import { reconcileGrossAmounts } from '../../common/order-pricing/reconcile-gross-amounts';
import { roundMoney } from '../../common/round-money';
import { withoutTaxAmounts } from '../../common/tax-utils';
import { idsAreEqual } from '../../common/utils';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { OrderLevelTaxCalculationStrategy } from '../tax/order-level-tax-calculation-strategy';
import type { TaxLineCalculationStrategy } from '../tax/tax-line-calculation-strategy';

import type { OrderItemPriceCalculationStrategy } from './order-item-price-calculation-strategy';

import {
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingProblem,
    OrderPricingStrategy,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from './order-pricing-strategy';

/**
 * @description
 * Options of {@link DefaultOrderPricingStrategy}.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface DefaultOrderPricingStrategyOptions {
    stepStrategies?: {
        orderItemPriceCalculationStrategy?: OrderItemPriceCalculationStrategy;
        taxLineCalculationStrategy?: TaxLineCalculationStrategy;
    };
}

type StepsModule = typeof import('../../service/helpers/order-pricing/order-pricing-steps');

/**
 * @description
 * The default {@link OrderPricingStrategy}. It runs six steps over the working copy, each calling
 * a strategy that is configured today under the same key (RFC OSS-1571, 6.2):
 *
 * 1. Line prices: `orderOptions.orderItemPriceCalculationStrategy`.
 * 2. Tax for promotions: `taxOptions.taxLineCalculationStrategy.calculate()`, rates only.
 * 3. Promotions.
 * 4. Shipping, then the shipping promotions.
 * 5. Final tax: `taxLineCalculationStrategy.calculateOrderTaxLines()`, or the amounts from the rates.
 * 6. Tax summary: Vendure groups the tax lines.
 *
 * Vendure recomputes the totals on the working copy after each step.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export class DefaultOrderPricingStrategy implements OrderPricingStrategy {
    /**
     * @param options.stepStrategies Strategies for steps 1, 2 and 5 that replace the configured ones,
     * such as the built-in ones for {@link EstimateOnErrorLayer}. This instance initializes them.
     */
    constructor(private readonly options: DefaultOrderPricingStrategyOptions = {}) {}

    private configService: ConfigService;
    private orderCalculator: OrderCalculator;
    private productVariantService: ProductVariantService;
    private taxRateService: TaxRateService;
    private stepDeps: OrderPricingStepDeps;
    private steps: StepsModule;

    async init(injector: Injector) {
        const { ConfigService: ConfigServiceType } = await import('../config.service.js');
        const { OrderCalculator: OrderCalculatorType } =
            await import('../../service/helpers/order-calculator/order-calculator.js');
        const { ProductVariantService: ProductVariantServiceType } =
            await import('../../service/services/product-variant.service.js');
        const { TaxRateService: TaxRateServiceType } =
            await import('../../service/services/tax-rate.service.js');
        const { ShippingMethodService } = await import('../../service/services/shipping-method.service.js');
        const { ShippingCalculator } =
            await import('../../service/helpers/shipping-calculator/shipping-calculator.js');
        this.steps = await import('../../service/helpers/order-pricing/order-pricing-steps.js');
        this.configService = injector.get(ConfigServiceType);
        await this.options.stepStrategies?.orderItemPriceCalculationStrategy?.init?.(injector);
        await this.options.stepStrategies?.taxLineCalculationStrategy?.init?.(injector);
        this.orderCalculator = injector.get(OrderCalculatorType);
        this.productVariantService = injector.get(ProductVariantServiceType);
        this.taxRateService = injector.get(TaxRateServiceType);
        this.stepDeps = {
            configService: this.configService,
            shippingMethodService: injector.get(ShippingMethodService),
            shippingCalculator: injector.get(ShippingCalculator),
            recalculateTotals: order => this.recalculateTotals(order),
        };
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const { order, options } = input;
        const freezePromotions = options.freezePromotions === true;
        const orderLevelDiscounts: Array<{ adjustmentSource: string; amount: number }> = [];
        const problems: OrderPricingProblem[] = [];
        const deps: OrderPricingStepDeps = {
            ...this.stepDeps,
            onOrderLevelDiscount: (adjustmentSource, amount) =>
                orderLevelDiscounts.push({ adjustmentSource, amount }),
        };

        // The tax amounts a placed order was paid with. An unchanged line keeps them, even when
        // the ERP now answers differently (RFC 6.3, "Placed orders keep what was paid").
        const paidTaxLines = new Map(
            order.orderPlacedAt && options.recalculateTax !== true
                ? order.lines
                      .filter(line => !input.changedLineIds.some(id => idsAreEqual(id, line.id)))
                      .filter(line => line.taxLines?.length && line.taxLines.every(t => t.amount != null))
                      .map(line => [line, (line.taxLines ?? []).map(t => ({ ...t })) as SnapshotTaxLine[]])
                : [],
        );

        // Step 1: line prices
        if (input.priceLines !== false) {
            await this.priceLines(ctx, order, input.changedLineIds);
        }

        // The tax target, as OrderCalculator resolves it today
        const { zone, countryCode } = await this.orderCalculator.determineTaxTarget(ctx, order);
        const taxTargetChanged =
            !order.taxZoneId ||
            !idsAreEqual(order.taxZoneId, zone.id) ||
            (order.taxCountryCode != null && order.taxCountryCode !== (countryCode ?? ''));
        if (taxTargetChanged || order.taxCountryCode == null) {
            order.taxZoneId = zone.id;
            order.taxCountryCode = countryCode ?? '';
        }

        // Step 2: tax for promotions, from the rates
        const getTaxRate = this.createTaxRateGetter(ctx, zone, countryCode);
        const taxLineCalculationStrategy =
            this.options.stepStrategies?.taxLineCalculationStrategy ??
            this.configService.taxOptions.taxLineCalculationStrategy;
        // A placed order keeps the rates it was paid with (RFC 6.3): only the lines that changed,
        // and lines without a rate, are rated again, unless `recalculateTax` is set or the tax
        // target changed. A cart picks up the current rates on every line.
        const keepPaidRates = !!order.orderPlacedAt && options.recalculateTax !== true && !taxTargetChanged;
        const rated = keepPaidRates
            ? order.lines.filter(
                  line => !line.taxLines?.length || input.changedLineIds.some(id => idsAreEqual(id, line.id)),
              )
            : order.lines;
        for (const line of order.lines) {
            if (!rated.includes(line)) {
                line.taxLines = withoutTaxAmounts(line.taxLines ?? []);
                continue;
            }
            const applicableTaxRate = await getTaxRate(line.taxCategoryId);
            const taxLines = await taxLineCalculationStrategy.calculate({
                ctx,
                applicableTaxRate,
                order,
                orderLine: line,
            });
            line.taxLines = withoutTaxAmounts(taxLines);
        }
        for (const item of [...(order.shippingLines ?? []), ...(order.surcharges ?? [])]) {
            item.taxLines = withoutTaxAmounts(item.taxLines ?? []);
        }
        this.recalculateTotals(order);

        // A line a modification lowered keeps its stored values (RFC 6.4), unless the tax is
        // recalculated or the promotions below change its adjustments.
        const promotionsBefore = new Map(order.lines.map(line => [line, adjustmentsKey(line)]));

        // Step 3: promotions
        if (order.lines.length && !freezePromotions) {
            order.promotions = [];
            await this.steps.applyPromotions(deps, ctx, order, input.promotions);
            this.recalculateTotals(order);
        }

        // Step 4: shipping, then the shipping promotions
        const recalculateShipping = options.recalculateShipping !== false;
        const priceChosenOptions = !recalculateShipping && input.shippingSelectionChanged === true;
        const recalculateShippingPromotions =
            options.recalculateShippingPromotions ?? (recalculateShipping || priceChosenOptions);
        if (recalculateShipping) {
            await this.steps.applyShipping(deps, ctx, order);
        } else if (priceChosenOptions) {
            problems.push(...(await this.priceChosenShippingOptions(ctx, order)));
        }
        if (freezePromotions) {
            this.steps.capShippingDiscounts(order);
        } else if (recalculateShippingPromotions) {
            await this.steps.applyShippingPromotions(deps, ctx, order, input.promotions);
        }
        this.recalculateTotals(order);
        this.steps.removeIneffectivePromotions(order);

        // Step 5: final tax
        const provided = taxLineCalculationStrategy.calculateOrderTaxLines
            ? await taxLineCalculationStrategy.calculateOrderTaxLines(ctx, order)
            : undefined;
        const groupRounded =
            !provided &&
            this.configService.taxOptions.orderTaxCalculationStrategy instanceof
                OrderLevelTaxCalculationStrategy
                ? this.groupRoundedTax(order)
                : undefined;
        const keptLines = options.recalculateTax === true ? [] : (input.keptLines ?? []);
        const lines = order.lines.map(line => {
            const kept = keptLines.find(k => idsAreEqual(k.orderLineId, line.id));
            const paid =
                promotionsBefore.get(line) === adjustmentsKey(line) ? paidTaxLines.get(line) : undefined;
            const providedTaxLines =
                provided && paid
                    ? paid
                    : provided?.lines.find(l => idsAreEqual(l.orderLineId, line.id))?.taxLines;
            if (
                kept &&
                promotionsBefore.get(line) === adjustmentsKey(line) &&
                (!providedTaxLines || sameTaxAmounts(providedTaxLines, kept.taxLines))
            ) {
                return kept;
            }
            const priced = this.priceLine(
                line,
                providedTaxLines ?? groupRounded?.get(line),
                // A gross-priced line keeps its gross and its net moves: the strategy's tax is inside
                // the gross price. With group rounding this is decision (c), so subTotalWithTax and
                // totalWithTax match v3.
                !!(provided || groupRounded),
            );
            // Tax amounts from a strategy: spread them over the price, the discounts and the charges
            // (RFC 6.5). Group rounding and the rates keep today's values.
            if (!provided || !providedTaxLines) {
                return priced;
            }
            const chargeTax = provided.lines.find(l => idsAreEqual(l.orderLineId, line.id))?.charges ?? [];
            return reconcileGrossAmounts(
                {
                    ...priced,
                    charges: priced.charges.map(charge => {
                        const own = chargeTax.find(c => c.adjustmentSource === charge.adjustmentSource);
                        return own && charge.taxLines?.length
                            ? {
                                  ...charge,
                                  taxLines: own.taxLines,
                                  amountWithTax:
                                      charge.amount + own.taxLines.reduce((a, t) => a + t.amount, 0),
                              }
                            : charge;
                    }),
                },
                line.quantity,
                line.listPriceIncludesTax ? 'gross' : 'net',
            );
        });
        const shippingLines = (order.shippingLines ?? []).map(shippingLine =>
            this.priceShippingLine(
                shippingLine,
                provided?.shippingLines.find(l => idsAreEqual(l.shippingLineId, shippingLine.id))?.taxLines ??
                    groupRounded?.get(shippingLine),
            ),
        );
        // A surcharge that isn't saved yet (priced before it is stored) is matched by position.
        const surcharges = (order.surcharges ?? []).map((surcharge, i) =>
            this.priceSurcharge(
                surcharge,
                (surcharge.id == null
                    ? provided?.surcharges[i]
                    : provided?.surcharges.find(s => idsAreEqual(s.surchargeId, surcharge.id))
                )?.taxLines ?? groupRounded?.get(surcharge),
            ),
        );

        // Step 6: the tax summary is left to Vendure, which groups the tax lines.
        return {
            lines,
            shippingLines,
            surcharges,
            promotions: order.promotions ?? [],
            status: 'final',
            ...(problems.length ? { problems } : {}),
            // Spike A: read by core for I6, not part of the RFC's result.
            ...({ orderLevelDiscounts } as object),
        };
    }

    /**
     * Step 1. When the strategy implements `calculateLinePrices`, it gets every line whenever any
     * line changes (RFC 6.2, a change from 3.9). Otherwise the changed lines are priced, as today.
     */
    private async priceLines(ctx: RequestContext, order: Order, changedLineIds: ID[]) {
        const { setOrderLinePrices } = await import('../../service/helpers/utils/set-order-line-price.js');
        const { changedPriceHandlingStrategy } = this.configService.orderOptions;
        const orderItemPriceCalculationStrategy =
            this.options.stepStrategies?.orderItemPriceCalculationStrategy ??
            this.configService.orderOptions.orderItemPriceCalculationStrategy;
        const currencyChanged = ctx.currencyCode !== order.currencyCode;
        if (currencyChanged) {
            order.currencyCode = ctx.currencyCode;
        }
        const taxTargetChanged =
            ctx.channel.pricesIncludeTax &&
            (await this.orderCalculator.taxTargetChangedSinceLastCalculation(ctx, order));
        let lines = order.lines.filter(line => changedLineIds.some(id => idsAreEqual(id, line.id)));
        if (
            currencyChanged ||
            taxTargetChanged ||
            (lines.length && orderItemPriceCalculationStrategy.calculateLinePrices)
        ) {
            lines = order.lines;
        }
        if (!lines.length) {
            return;
        }
        const entries = [];
        for (const line of lines) {
            const variant = await this.productVariantService.applyChannelPriceAndTax(
                line.productVariant,
                ctx,
                order,
            );
            entries.push({ line, variant, isNewLine: line.initialListPrice == null });
        }
        await setOrderLinePrices(ctx, orderItemPriceCalculationStrategy, order, entries, {
            changedPriceHandling: changedPriceHandlingStrategy,
            currencyChanged,
            beforePriceComparison:
                taxTargetChanged && !currencyChanged
                    ? (line, price) => this.orderCalculator.convertInitialListPrice(ctx, line, price)
                    : undefined,
        });
    }

    /**
     * Prices the chosen option of each shipping line that has order lines, without switching
     * methods, as `OrderModifier` does for a modification that sets shipping methods but keeps
     * shipping. An ineligible method keeps its line and is reported as a problem: the caller rejects the
     * modification.
     */
    private async priceChosenShippingOptions(
        ctx: RequestContext,
        order: Order,
    ): Promise<OrderPricingProblem[]> {
        const problems: OrderPricingProblem[] = [];
        const { findShippingOption, setShippingLineOption } =
            await import('../../service/helpers/shipping-calculator/shipping-calculator.js');
        for (const shippingLine of order.shippingLines ?? []) {
            if (!order.lines.some(line => idsAreEqual(line.shippingLineId, shippingLine.id))) {
                continue;
            }
            if (!shippingLine.shippingMethod || !(await shippingLine.shippingMethod.test(ctx, order))) {
                problems.push({
                    shippingLineId: shippingLine.id,
                    message: 'The shipping method is not eligible',
                });
                continue;
            }
            const quotes = await shippingLine.shippingMethod.applyQuotes(ctx, order);
            const result = findShippingOption(quotes, shippingLine.shippingOptionCode);
            if (result) {
                setShippingLineOption(shippingLine, shippingLine.shippingMethod, result);
            } else {
                problems.push({
                    shippingLineId: shippingLine.id,
                    message: 'The shipping option is not offered',
                });
            }
        }
        return problems;
    }

    /**
     * The order totals on the working copy, so that promotions and shipping eligibility see
     * current values. Uses the configured `OrderTaxCalculationStrategy`, as v3 does.
     */
    private recalculateTotals(order: Order) {
        const strategy = this.configService.taxOptions.orderTaxCalculationStrategy;
        const result = readWithFrozenPriceInputs(order, () => strategy.calculateOrderTotals(order));
        order.subTotal = result.subTotal;
        order.subTotalWithTax = result.subTotalWithTax;
        order.shipping = result.shipping;
        order.shippingWithTax = result.shippingWithTax;
    }

    private createTaxRateGetter(ctx: RequestContext, zone: any, countryCode?: string) {
        const cache = new Map<string, TaxRate>();
        return async (taxCategoryId: ID): Promise<TaxRate> => {
            const key = String(taxCategoryId);
            const cached = cache.get(key);
            if (cached) {
                return cached;
            }
            const rate = await this.taxRateService.getApplicableTaxRate(
                ctx,
                { countryCode, zone },
                taxCategoryId,
            );
            cache.set(key, rate);
            return rate;
        };
    }

    /** See {@link priceLineFromRates}. */
    priceLine(
        line: OrderLine,
        providedTaxLines?: SnapshotTaxLine[],
        keepGross = false,
    ): OrderLinePriceResult {
        return priceLineFromRates(line, providedTaxLines, keepGross);
    }

    priceShippingLine(
        shippingLine: ShippingLine,
        providedTaxLines?: SnapshotTaxLine[],
    ): ShippingLinePriceResult {
        return priceShippingLineFromRates(shippingLine, providedTaxLines);
    }

    priceSurcharge(surcharge: Surcharge, providedTaxLines?: SnapshotTaxLine[]): SurchargePriceResult {
        return priceSurchargeFromRates(surcharge, providedTaxLines);
    }

    /**
     * `OrderLevelTaxCalculationStrategy` rounds the tax once per rate group. Every cent must be on
     * a part, so the group's tax is spread over its parts by largest remainder (RFC 6.2, question 3).
     * Lines and surcharges form one set of groups and shipping lines another, as in v3.
     */
    private groupRoundedTax(order: Order): Map<OrderLine | ShippingLine | Surcharge, SnapshotTaxLine[]> {
        type Entry = { part: OrderLine | ShippingLine | Surcharge; taxLine: TaxLine; exact: number };
        const result = new Map<OrderLine | ShippingLine | Surcharge, SnapshotTaxLine[]>();
        const run = (parts: Array<{ part: OrderLine | ShippingLine | Surcharge; net: number }>) => {
            const groups = new Map<string, Entry[]>();
            for (const { part, net } of parts) {
                result.set(part, []);
                for (const taxLine of part.taxLines ?? []) {
                    const key = `${taxLine.description}:${taxLine.taxRate}`;
                    const entries = groups.get(key) ?? [];
                    entries.push({ part, taxLine, exact: (net * taxLine.taxRate) / 100 });
                    groups.set(key, entries);
                }
            }
            for (const entries of groups.values()) {
                const target = Math.round(entries.reduce((total, e) => total + e.exact, 0));
                const amounts = largestRemainder(
                    entries.map(e => e.exact),
                    target,
                );
                entries.forEach((e, i) =>
                    result.get(e.part)?.push({
                        description: e.taxLine.description,
                        taxRate: e.taxLine.taxRate,
                        amount: amounts[i],
                    }),
                );
            }
        };
        run([
            ...order.lines.map(part => ({ part, net: orderLinePriceValues(part).proratedLinePrice })),
            ...(order.surcharges ?? []).map(part => ({ part, net: surchargePriceValues(part).price })),
        ]);
        run(
            (order.shippingLines ?? []).map(part => ({
                part,
                net: shippingLinePriceValues(part).discountedPrice,
            })),
        );
        return result;
    }
}

/**
 * Splits a part's tax over its tax lines by rate, by largest remainder, so the amounts add up to
 * the tax exactly (I2).
 */
export function splitTax(taxLines: TaxLine[] | undefined, tax: number): SnapshotTaxLine[] {
    const lines = taxLines ?? [];
    if (!lines.length) {
        return [];
    }
    const totalRate = lines.reduce((total, t) => total + t.taxRate, 0);
    const exact = lines.map(t => (totalRate === 0 ? tax / lines.length : (tax * t.taxRate) / totalRate));
    const amounts = largestRemainder(exact, tax);
    return lines.map((t, i) => ({ description: t.description, taxRate: t.taxRate, amount: amounts[i] }));
}

/**
 * Rounds each value down, then gives the remaining units to the largest remainders, so the
 * results add up to `target`. Works for negative values.
 */
export function largestRemainder(exact: number[], target: number): number[] {
    if (!Number.isSafeInteger(target) || exact.some(value => !Number.isFinite(value))) {
        throw new Error(`largestRemainder() needs an integer target and finite values (target ${target})`);
    }
    const floors = exact.map(value => Math.floor(value + 1e-9));
    let remaining = target - floors.reduce((total, value) => total + value, 0);
    const order = exact
        .map((value, i) => ({ i, remainder: value - floors[i] }))
        .sort(
            (a, b) => (remaining >= 0 ? b.remainder - a.remainder : a.remainder - b.remainder) || a.i - b.i,
        );
    const result = [...floors];
    let k = 0;
    while (remaining !== 0 && order.length) {
        const { i } = order[k % order.length];
        result[i] += remaining > 0 ? 1 : -1;
        remaining += remaining > 0 ? -1 : 1;
        k++;
    }
    return result;
}

function adjustmentsKey(line: OrderLine): string {
    return JSON.stringify((line.adjustments ?? []).map(a => [a.adjustmentSource, a.type, a.amount]));
}

function sameTaxAmounts(a: SnapshotTaxLine[], b: SnapshotTaxLine[]): boolean {
    return (
        JSON.stringify(a.map(t => [t.taxRate, t.amount])) ===
        JSON.stringify(b.map(t => [t.taxRate, t.amount]))
    );
}

/**
 * Prices an order line. The line totals use today's formulas. Each adjustment's amounts are
 * the step in the cumulative line total that it causes, so the discounted and prorated values
 * that Vendure derives from the parts equal today's line totals (cumulative rounding).
 *
 * `taxLines` with amounts (from `calculateOrderTaxLines` or the group rounding of
 * `OrderLevelTaxCalculationStrategy`) set the tax of the prorated value. The net value is kept
 * and the gross is net plus tax, except for a gross-priced line whose tax came from
 * `calculateOrderTaxLines`, which keeps its gross.
 *
 * Pure: the backfill of v3 orders (`backfillOrderPricingSnapshot`) runs it on stored rows, with
 * `v3PlacedQuantityBasis` set.
 */
export function priceLineFromRates(
    line: OrderLine,
    providedTaxLines?: SnapshotTaxLine[],
    keepGross = false,
): OrderLinePriceResult {
    const v = orderLinePriceValues(line);
    const input: OrderLinePricingInput = {
        listPrice: line.listPrice,
        listPriceIncludesTax: line.listPriceIncludesTax,
        quantity: line.quantity,
        orderPlacedQuantity: line.orderPlacedQuantity,
        adjustments: [],
        taxLines: line.taxLines,
        quotedLinePrice: line.quotedLinePrice,
        quotedQuantity: line.quotedQuantity,
        v3PlacedQuantityBasis: (line as OrderLinePricingInput).v3PlacedQuantityBasis,
    };
    let proratedNet = v.proratedLinePrice;
    let proratedGross = v.proratedLinePriceWithTax;
    let taxLines: SnapshotTaxLine[];
    if (providedTaxLines) {
        const tax = providedTaxLines.reduce((total, t) => total + t.amount, 0);
        if (keepGross && line.listPriceIncludesTax) {
            proratedNet = proratedGross - tax;
        } else {
            proratedGross = proratedNet + tax;
        }
        taxLines = providedTaxLines;
    } else {
        taxLines = splitTax(line.taxLines, proratedGross - proratedNet + rateChargeTax(line));
    }
    const ordered = [
        ...(line.adjustments ?? []).filter(a => a.type === AdjustmentType.PROMOTION),
        ...(line.adjustments ?? []).filter(a => a.type !== AdjustmentType.PROMOTION),
    ];
    let linePrice = v.linePrice;
    let linePriceWithTax = v.linePriceWithTax;
    if (!ordered.length) {
        linePrice = proratedNet;
        linePriceWithTax = proratedGross;
    }
    let previousNet = linePrice;
    let previousGross = linePriceWithTax;
    const adjustments: PricedAdjustment[] = ordered.map((adjustment, i) => {
        let net: number;
        let gross: number;
        if (i === ordered.length - 1) {
            net = proratedNet;
            gross = proratedGross;
        } else {
            const partial = { ...input, adjustments: ordered.slice(0, i + 1) };
            net = orderLinePrice(partial, false, line.quantity, 'all');
            gross = orderLinePrice(partial, true, line.quantity, 'all');
        }
        const priced: PricedAdjustment = {
            adjustmentSource: adjustment.adjustmentSource,
            type: adjustment.type,
            description: adjustment.description,
            amount: net - previousNet,
            amountWithTax: gross - previousGross,
            ...(adjustment.data != null ? { data: adjustment.data } : {}),
        };
        previousNet = net;
        previousGross = gross;
        return priced;
    });
    return {
        orderLineId: line.id,
        linePrice,
        linePriceWithTax,
        adjustments,
        charges: priceChargesFromRates(line),
        taxLines,
        unitPrice: v.unitPrice,
        unitPriceWithTax: v.unitPriceWithTax,
        discountedUnitPrice: v.discountedUnitPrice,
        discountedUnitPriceWithTax: v.discountedUnitPriceWithTax,
        proratedUnitPrice: v.proratedUnitPrice,
        proratedUnitPriceWithTax: v.proratedUnitPriceWithTax,
        unitPriceChangeSinceAdded: orderLineUnitPriceChangeSinceAdded(line, false),
        unitPriceWithTaxChangeSinceAdded: orderLineUnitPriceChangeSinceAdded(line, true),
    };
}

/**
 * A line's charges (spike B). A charge with its own tax lines is taxed with them. Any other charge
 * is taxed like its line, so its tax is part of the line's tax lines.
 */
function priceChargesFromRates(line: OrderLine): PricedCharge[] {
    const lineRate = (line.taxLines ?? []).reduce((total, t) => total + t.taxRate, 0);
    return (line.charges ?? []).map(charge => {
        if (charge.taxLines?.length) {
            const taxLines = charge.taxLines.map(t => ({
                description: t.description,
                taxRate: t.taxRate,
                amount: roundMoney((charge.amount * t.taxRate) / 100),
            }));
            return {
                ...charge,
                taxLines,
                amountWithTax: charge.amount + taxLines.reduce((a, t) => a + t.amount, 0),
            };
        }
        return {
            ...charge,
            taxLines: [],
            amountWithTax: charge.amount + roundMoney((charge.amount * lineRate) / 100),
        };
    });
}

function rateChargeTax(line: OrderLine): number {
    return priceChargesFromRates(line)
        .filter(c => !c.taxLines?.length)
        .reduce((total, c) => total + c.amountWithTax - c.amount, 0);
}

export function priceShippingLineFromRates(
    shippingLine: ShippingLine,
    providedTaxLines?: SnapshotTaxLine[],
): ShippingLinePriceResult {
    const v = shippingLinePriceValues(shippingLine);
    let discountedNet = v.discountedPrice;
    let discountedGross = v.discountedPriceWithTax;
    let taxLines: SnapshotTaxLine[];
    if (providedTaxLines) {
        const tax = providedTaxLines.reduce((total, t) => total + t.amount, 0);
        // A gross-priced shipping line keeps its gross and its net moves, as a line does
        // (decision c).
        if (shippingLine.listPriceIncludesTax) {
            discountedNet = discountedGross - tax;
        } else {
            discountedGross = discountedNet + tax;
        }
        taxLines = providedTaxLines;
    } else {
        taxLines = splitTax(shippingLine.taxLines, discountedGross - discountedNet);
    }
    const adjustments = shippingLine.adjustments ?? [];
    // v3's `price` is unrounded for a gross list price; it is rounded once here (I1).
    let price = roundMoney(v.price);
    let priceWithTax = v.priceWithTax;
    if (!adjustments.length) {
        price = discountedNet;
        priceWithTax = discountedGross;
    }
    let previousNet = price;
    let previousGross = priceWithTax;
    const discounts: PricedAdjustment[] = adjustments.map((adjustment, i) => {
        let net: number;
        let gross: number;
        if (i === adjustments.length - 1) {
            net = discountedNet;
            gross = discountedGross;
        } else {
            const partial = shippingLinePriceValues({
                listPrice: shippingLine.listPrice,
                listPriceIncludesTax: shippingLine.listPriceIncludesTax,
                taxLines: shippingLine.taxLines,
                adjustments: adjustments.slice(0, i + 1),
            });
            net = partial.discountedPrice;
            gross = partial.discountedPriceWithTax;
        }
        const priced: PricedAdjustment = {
            adjustmentSource: adjustment.adjustmentSource,
            type: adjustment.type,
            description: adjustment.description,
            amount: net - previousNet,
            amountWithTax: gross - previousGross,
            ...(adjustment.data != null ? { data: adjustment.data } : {}),
        };
        previousNet = net;
        previousGross = gross;
        return priced;
    });
    return { shippingLineId: shippingLine.id, price, priceWithTax, discounts, taxLines };
}

export function priceSurchargeFromRates(
    surcharge: Surcharge,
    providedTaxLines?: SnapshotTaxLine[],
): SurchargePriceResult {
    const v = surchargePriceValues(surcharge);
    let price = v.price;
    let priceWithTax = v.priceWithTax;
    let taxLines: SnapshotTaxLine[];
    if (providedTaxLines) {
        const tax = providedTaxLines.reduce((total, t) => total + t.amount, 0);
        // A gross-priced surcharge keeps its gross (decision c).
        if (surcharge.listPriceIncludesTax) {
            price = priceWithTax - tax;
        } else {
            priceWithTax = price + tax;
        }
        taxLines = providedTaxLines;
    } else {
        taxLines = splitTax(surcharge.taxLines, v.priceWithTax - v.price);
    }
    return {
        surchargeId: surcharge.id,
        source: 'intent',
        type: surcharge.type ?? 'surcharge',
        description: surcharge.description,
        sku: surcharge.sku,
        price,
        priceWithTax,
        taxLines,
    };
}
