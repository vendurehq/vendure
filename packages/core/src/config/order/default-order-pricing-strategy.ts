import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { linePriceMap } from '../../common/order-pricing/external-line-prices';
import {
    groupRoundedTax,
    priceChargesFromRates,
    PricedPart,
    splitTax,
} from '../../common/order-pricing/group-rounded-tax';
import { largestRemainder, prorate } from '../../common/order-pricing/largest-remainder';
import {
    ChargeTaxLines,
    isTaxedLikeLine,
    PricedAdjustment,
    PricedCharge,
    PricedTaxLine,
    TaxRateLine,
} from '../../common/order-pricing/order-price-snapshot-types';
import { cachedPriceValues } from '../../common/order-pricing/part-price-cache';
import {
    orderLinePrice,
    orderLinePriceValues,
    pricingInputOf,
    shippingLinePriceValues,
    surchargePriceValues,
} from '../../common/order-pricing/price-arithmetic';
import {
    recalculatePricingRunLine,
    recalculatePricingRunTotals,
} from '../../common/order-pricing/pricing-run-totals';
import { isPromotionAdjustment } from '../../common/order-pricing/promotion-adjustments';
import {
    reconcileGrossAmounts,
    spreadTaxOverLevels,
} from '../../common/order-pricing/reconcile-gross-amounts';
import { storedLineValues } from '../../common/order-pricing/stored-line-values';
import { roundMoney } from '../../common/round-money';
import { StoredTaxLine, sumTaxAmounts, withoutTaxAmounts } from '../../common/tax-utils';
import { idsAreEqual } from '../../common/utils';
import type { TransactionalConnection } from '../../connection/transactional-connection';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { isUnsavedSurchargeKey } from '../../service/helpers/order-pricing/order-price-snapshot';
import type { OrderPricingStepDeps } from '../../service/helpers/order-pricing/order-pricing-steps';
import type { OrderTaxTargetResolver } from '../../service/helpers/order-pricing/order-tax-target-resolver';
import type { ProductVariantService } from '../../service/services/product-variant.service';
import type { SellerService } from '../../service/services/seller.service';
import type { ConfigService } from '../config.service';
import { Logger } from '../logger/vendure-logger';
import type { TaxLineCalculationStrategy } from '../tax/tax-line-calculation-strategy';
import { OrderTaxLinesResult } from '../tax/tax-line-calculation-strategy';

import type { OrderItemPriceCalculationStrategy } from './order-item-price-calculation-strategy';
import {
    ExternalLinePrice,
    OrderLevelDiscount,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingProblem,
    OrderPricingProblemCode,
    OrderPricingStrategy,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from './order-pricing-strategy';

export { largestRemainder, prorate, splitTax };

type StepsModule = typeof import('../../service/helpers/order-pricing/order-pricing-steps');

/**
 * @description
 * Options of {@link DefaultOrderPricingStrategy}.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface DefaultOrderPricingStrategyOptions {
    /**
     * @description
     * Strategies that this instance uses instead of the configured ones, for example the built-in
     * ones to price an estimate while an external price service is down. The instance calls their
     * `init()` and `destroy()`.
     */
    stepStrategies?: {
        /** Replaces `orderOptions.orderItemPriceCalculationStrategy` in step 1. */
        orderItemPriceCalculationStrategy?: OrderItemPriceCalculationStrategy;
        /** Replaces `taxOptions.taxLineCalculationStrategy` in steps 2 and 5. */
        taxLineCalculationStrategy?: TaxLineCalculationStrategy;
    };
}

/**
 * @description
 * The default {@link OrderPricingStrategy}. It runs six steps over the working copy, each calling
 * a strategy configured under the same key:
 *
 * 1. Line prices: `orderOptions.orderItemPriceCalculationStrategy`.
 * 2. Tax for promotions: `taxOptions.taxLineCalculationStrategy.calculate()`, rates only.
 * 3. Promotions: `promotionOptions.promotionConditions` and `promotionActions`, with
 *    `orderOptions.orderLineDiscountDistributionStrategy` and `orderOptions.promotionFreezeStrategy`.
 * 4. Shipping, then the shipping promotions: the ShippingMethod's checker and calculator, from
 *    `shippingOptions.shippingEligibilityCheckers` and `shippingCalculators`.
 * 5. Final tax: `taxLineCalculationStrategy.calculateOrderTaxLines()`, or the amounts from the
 *    rates, rounded as `taxOptions.taxRounding` sets.
 * 6. Tax summary: Vendure groups the tax lines by description, rate and code.
 *
 * Vendure recomputes the totals on the working copy after each step. The `stepStrategies` option
 * replaces the strategies of steps 1, 2 and 5 for this instance.
 *
 * The lines of a {@link Seller} are taxed at the tax target that the {@link TaxZoneStrategy}
 * gives for the Seller's {@link TaxOrigin}. The target of each Seller is stored on the Order as
 * `sellerTaxTargets`, as the Order's own target is stored as `taxZoneId` and `taxCountryCode`.
 * In a Market whose prices include tax, when a Seller's target changes while the Order is a
 * cart, for example because the Seller's origin changed, the Seller's lines are priced again, so
 * that their prices are converted between gross and net. The other lines are not. A placed Order
 * keeps the tax its lines were paid with: only a changed line takes the Seller's current target.
 * A Seller's shipping lines are taxed at the rate that their ShippingMethod's calculator returns:
 * the calculator gets the Seller's TaxOrigin, so it can rate from it.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export class DefaultOrderPricingStrategy implements OrderPricingStrategy {
    /** The `checkout` run reports an ineligible method and a withdrawn option, see step 4. */
    readonly reportsShippingProblems = true;
    private configService: ConfigService;
    private connection: TransactionalConnection;
    private orderTaxTargetResolver: OrderTaxTargetResolver;
    private productVariantService: ProductVariantService;
    private sellerService: SellerService;
    private stepDeps: OrderPricingStepDeps;
    private steps: StepsModule;

    constructor(private readonly options: DefaultOrderPricingStrategyOptions = {}) {}

    async init(injector: Injector) {
        const { orderItemPriceCalculationStrategy, taxLineCalculationStrategy } =
            this.options.stepStrategies ?? {};
        await orderItemPriceCalculationStrategy?.init?.(injector);
        await taxLineCalculationStrategy?.init?.(injector);
        const { ConfigService: ConfigServiceType } = await import('../config.service.js');
        const { OrderTaxTargetResolver: OrderTaxTargetResolverType } =
            await import('../../service/helpers/order-pricing/order-tax-target-resolver.js');
        const { ProductVariantService: ProductVariantServiceType } =
            await import('../../service/services/product-variant.service.js');
        const { SellerService: SellerServiceType } = await import('../../service/services/seller.service.js');
        const { ShippingMethodService } = await import('../../service/services/shipping-method.service.js');
        const { ShippingCalculator } =
            await import('../../service/helpers/shipping-calculator/shipping-calculator.js');
        this.steps = await import('../../service/helpers/order-pricing/order-pricing-steps.js');
        this.configService = injector.get(ConfigServiceType);
        const { TransactionalConnection: TransactionalConnectionType } =
            await import('../../connection/transactional-connection.js');
        this.connection = injector.get(TransactionalConnectionType);
        this.orderTaxTargetResolver = injector.get(OrderTaxTargetResolverType);
        this.productVariantService = injector.get(ProductVariantServiceType);
        this.sellerService = injector.get(SellerServiceType);
        this.stepDeps = {
            configService: this.configService,
            shippingMethodService: injector.get(ShippingMethodService),
            shippingCalculator: injector.get(ShippingCalculator),
            recalculateTotals: (order, changedLine) =>
                changedLine
                    ? recalculatePricingRunLine(order, changedLine, this.configService.taxOptions.taxRounding)
                    : this.recalculateTotals(order),
            convertEveryPromotionAmount: true,
        };
    }

    async destroy() {
        const { orderItemPriceCalculationStrategy, taxLineCalculationStrategy } =
            this.options.stepStrategies ?? {};
        await orderItemPriceCalculationStrategy?.destroy?.();
        await taxLineCalculationStrategy?.destroy?.();
    }

    private taxLineCalculationStrategy(): TaxLineCalculationStrategy {
        return (
            this.options.stepStrategies?.taxLineCalculationStrategy ??
            this.configService.taxOptions.taxLineCalculationStrategy
        );
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const { order, options } = input;
        const freezePromotions = options.freezePromotions === true;
        const orderLevelDiscounts: OrderLevelDiscount[] = [];
        const deps: OrderPricingStepDeps = {
            ...this.stepDeps,
            onOrderLevelDiscount: (adjustmentSource, amount) =>
                orderLevelDiscounts.push({ adjustmentSource, amount }),
        };

        // The charges as stored, before step 1 replaces them with the strategy's new answer, so an
        // unchanged line of a placed order keeps the tax its charges were paid with.
        const storedCharges = new Map(order.lines.map(line => [line, line.charges ?? []]));
        // Before step 1, which prices a Seller's lines again when the Seller's target changed
        const sellerTargets = await this.resolveSellerTaxTargets(ctx, order);
        // Step 1: line prices. The lines priced from `input.linePrices` keep the parts it gives them.
        const quotedLines = await this.priceLines(ctx, order, input, sellerTargets);
        const taxTarget = await this.resolveTaxTarget(ctx, order);
        // Read before step 2 sets the rates of every part without their amounts.
        const paidParts = this.keepsPaidTax(input, taxTarget) ? paidPartTaxes(order) : new Map();
        // Step 2: tax for promotions, from the rates
        const keepsPaidRates = this.paidRateKeeper(input, taxTarget);
        const paidTaxLines = await this.applyRates(
            ctx,
            input,
            taxTarget,
            sellerTargets,
            keepsPaidRates,
            storedCharges,
        );
        const keptLines = this.keptLinesBeforePromotions(input, taxTarget);
        // Step 3: promotions
        await this.applyPromotionsStep(deps, ctx, input, freezePromotions);
        // Step 4: shipping, then the shipping promotions
        const problems = await this.applyShippingStep(deps, ctx, input, freezePromotions, paidParts);
        // Step 5: final tax
        const priced = await this.applyFinalTax(ctx, order, paidTaxLines, paidParts);
        // A line that a modification lowered keeps its stored values, unless the promotions
        // changed its adjustments
        priced.lines = priced.lines.map(result => {
            const line = order.lines.find(l => idsAreEqual(l.id, result.orderLineId));
            const kept = line && keptLines.get(line);
            if (kept && kept.adjustments === adjustmentsKey(line)) {
                return structuredClone(kept.result);
            }
            return line && quotedLines.includes(line) ? withKeptParts(result) : result;
        });

        // Step 6: the tax summary is left to Vendure, which groups the tax lines.
        return {
            ...priced,
            promotions: order.promotions ?? [],
            status: 'final',
            orderLevelDiscounts,
            ...(problems.length ? { problems } : {}),
        };
    }

    /**
     * The lines that keep their stored values (`input.keptLines`), with their adjustments before
     * the promotions step. None when the tax is recalculated or the tax target changed.
     */
    private keptLinesBeforePromotions(
        input: OrderPricingInput,
        taxTarget: TaxTarget,
    ): Map<OrderLine, { result: OrderLinePriceResult; adjustments: string }> {
        const kept = new Map<OrderLine, { result: OrderLinePriceResult; adjustments: string }>();
        if (input.options.recalculateTax === true || taxTarget.changed) {
            return kept;
        }
        for (const result of input.keptLines ?? []) {
            const line = input.order.lines.find(l => idsAreEqual(l.id, result.orderLineId));
            if (line) {
                kept.set(line, { result, adjustments: adjustmentsKey(line) });
            }
        }
        return kept;
    }

    /**
     * A placed order keeps the tax it was paid with on the parts that didn't change, unless
     * `recalculateTax` is set or the tax target changed. A cart takes the current tax everywhere.
     */
    private keepsPaidTax(input: OrderPricingInput, taxTarget: TaxTarget): boolean {
        return !!input.order.orderPlacedAt && input.options.recalculateTax !== true && !taxTarget.changed;
    }

    /**
     * Whether a line of a placed order keeps the rates it was paid with: a line that didn't change
     * and has rates, when the order keeps its paid tax. This holds for a Seller's lines too: a
     * change of the Seller's tax origin after the order was placed is a change of the Seller's
     * settings, not of the order, so it doesn't change the tax that was paid. A changed line takes
     * the Seller's current target.
     */
    private paidRateKeeper(input: OrderPricingInput, taxTarget: TaxTarget): (line: OrderLine) => boolean {
        if (!this.keepsPaidTax(input, taxTarget)) {
            return () => false;
        }
        return line => !!line.taxLines?.length && !input.changedLineIds.some(id => idsAreEqual(id, line.id));
    }

    /** The tax target, resolved by OrderTaxTargetResolver, and stored on the Order when it changed. */
    private async resolveTaxTarget(ctx: RequestContext, order: Order): Promise<TaxTarget> {
        const { zone, countryCode } = await this.orderTaxTargetResolver.determineTaxTarget(ctx, order);
        const changed = this.orderTaxTargetResolver.taxTargetChanged(order, zone, countryCode);
        if (changed || order.taxCountryCode == null) {
            order.taxZoneId = zone.id;
            order.taxCountryCode = countryCode ?? '';
        }
        return { zone, countryCode, changed };
    }

    /**
     * The tax target of each Seller with lines on the Order: the one that the TaxZoneStrategy
     * gives for the Seller's tax origin, and, for a cart, whether it changed since the Order was
     * last priced. A placed Order keeps the tax its lines were paid with (see paidRateKeeper()),
     * so there a change counts for nothing. The targets are stored on the Order, replacing those
     * of Sellers with no lines left.
     */
    private async resolveSellerTaxTargets(ctx: RequestContext, order: Order): Promise<SellerTaxTargets> {
        const sellerIds = unique(order.lines.map(line => line.sellerId).filter((id): id is ID => id != null));
        const entries = await Promise.all(
            sellerIds.map(async sellerId => {
                const target = await this.determineSellerTaxTarget(ctx, order, sellerId);
                const changed =
                    !order.orderPlacedAt &&
                    this.orderTaxTargetResolver.sellerTaxTargetChanged(
                        order,
                        sellerId,
                        target.zone,
                        target.countryCode,
                    );
                return [String(sellerId), { ...target, sellerId, changed }] as const;
            }),
        );
        order.sellerTaxTargets = entries.length
            ? entries.map(([, target]) => ({
                  sellerId: target.sellerId,
                  taxZoneId: target.zone.id,
                  taxCountryCode: target.countryCode ?? '',
              }))
            : null;
        return new Map(entries);
    }

    private async determineSellerTaxTarget(ctx: RequestContext, order: Order, sellerId: ID) {
        const origin = await this.sellerService.getTaxOrigin(ctx, sellerId);
        return this.orderTaxTargetResolver.determineTaxTarget(ctx, order, origin);
    }

    /**
     * Step 2. Sets the rates of every part, for promotions and shipping to see, with the tax that
     * they give on the current values.
     * Returns the tax that the unchanged lines of a placed order were paid with, read from their
     * stored charges.
     */
    private async applyRates(
        ctx: RequestContext,
        input: OrderPricingInput,
        taxTarget: TaxTarget,
        sellerTargets: SellerTaxTargets,
        keepsPaidRates: (line: OrderLine) => boolean,
        storedCharges: Map<OrderLine, PricedCharge[]>,
    ): Promise<Map<OrderLine, PaidTax>> {
        const { order } = input;
        const getTaxRate = this.taxRateGetter(ctx, order, taxTarget, sellerTargets);
        const taxLineCalculationStrategy = this.taxLineCalculationStrategy();
        // A placed order keeps the rates it was paid with: only the lines that changed, and lines
        // without a rate, are rated again, unless `recalculateTax` is set or the tax target
        // changed. A cart takes the current rates on every line. See paidRateKeeper().
        const paidTaxLines = new Map<OrderLine, PaidTax>();
        // The rates are set on the parts once all are known, so that `calculate()` sees the
        // Order's tax lines as they were, each with its amount.
        const rates = new Map<PricedPart, TaxRateLine[]>();
        for (const line of order.lines) {
            if (keepsPaidRates(line) && line.taxLines?.length) {
                const paid = paidTax(line, storedCharges.get(line) ?? []);
                if (paid) {
                    paidTaxLines.set(line, paid);
                }
                rates.set(line, withoutTaxAmounts(line.taxLines));
                continue;
            }
            const applicableTaxRate = await getTaxRate(line);
            const taxLines = await taxLineCalculationStrategy.calculate({
                ctx,
                applicableTaxRate,
                order,
                orderLine: line,
            });
            if (!taxLineCalculationStrategy.calculateOrderTaxLines) {
                warnIfAmountsIgnored(taxLineCalculationStrategy, taxLines);
            }
            rates.set(line, withoutTaxAmounts(taxLines));
        }
        for (const item of [...(order.shippingLines ?? []), ...(order.surcharges ?? [])]) {
            rates.set(item, withoutTaxAmounts(item.taxLines ?? []));
        }
        this.recalculateTotals(order, rates);
        return paidTaxLines;
    }

    /**
     * Returns the TaxRate of a line: from the Order's tax target, or for a Seller's line from the
     * Seller's tax target.
     */
    private taxRateGetter(
        ctx: RequestContext,
        order: Order,
        taxTarget: TaxTarget,
        sellerTargets: SellerTaxTargets,
    ): (line: OrderLine) => Promise<TaxRate> {
        const shopGetter = this.orderTaxTargetResolver.createTaxRateGetter(
            ctx,
            taxTarget.zone,
            taxTarget.countryCode,
        );
        const sellerGetters = new Map<string, Promise<(taxCategoryId: ID) => Promise<TaxRate>>>();
        const sellerGetter = async (sellerId: ID) => {
            const { zone, countryCode } =
                sellerTargets.get(String(sellerId)) ??
                (await this.determineSellerTaxTarget(ctx, order, sellerId));
            return this.orderTaxTargetResolver.createTaxRateGetter(ctx, zone, countryCode);
        };
        return async line => {
            if (line.sellerId == null) {
                return shopGetter(line.taxCategoryId);
            }
            const key = String(line.sellerId);
            let getter = sellerGetters.get(key);
            if (!getter) {
                getter = sellerGetter(line.sellerId);
                sellerGetters.set(key, getter);
            }
            return (await getter)(line.taxCategoryId);
        };
    }

    /**
     * Step 3. Every promotion is tested again, so the list is rebuilt even for an Order without
     * lines.
     */
    private async applyPromotionsStep(
        deps: OrderPricingStepDeps,
        ctx: RequestContext,
        input: OrderPricingInput,
        freezePromotions: boolean,
    ) {
        if (freezePromotions) {
            return;
        }
        const { order } = input;
        order.promotions = [];
        if (order.lines.length) {
            // applyPromotions recalculates the totals after its last change.
            await this.steps.applyPromotions(deps, ctx, order, input.promotions);
        }
    }

    /** Step 4. Prices shipping, then applies the shipping promotions. */
    private async applyShippingStep(
        deps: OrderPricingStepDeps,
        ctx: RequestContext,
        input: OrderPricingInput,
        freezePromotions: boolean,
        paidParts: Map<PricedPart, PaidPartTax>,
    ): Promise<OrderPricingProblem[]> {
        const { order, options } = input;
        const problems: OrderPricingProblem[] = [];
        // Checkout prices the options the customer chose, and never switches methods.
        const checkout = input.reason === 'checkout';
        const recalculateShipping = !checkout && options.recalculateShipping !== false;
        const priceChosenOptions =
            checkout || (!recalculateShipping && input.shippingSelectionChanged === true);
        const recalculateShippingPromotions =
            options.recalculateShippingPromotions ?? (recalculateShipping || priceChosenOptions);
        if (recalculateShipping) {
            await this.steps.applyShipping(deps, ctx, order);
        } else if (priceChosenOptions) {
            problems.push(...(await this.priceChosenShippingOptions(deps, ctx, order)));
        }
        this.keepPaidShippingRates(order, paidParts);
        if (freezePromotions) {
            this.steps.capShippingDiscounts(order);
        } else if (recalculateShippingPromotions) {
            await this.steps.applyShippingPromotions(deps, ctx, order, input.promotions);
        }
        this.recalculateTotals(order);
        this.steps.removeIneffectivePromotions(order);
        return problems;
    }

    /**
     * Gives a shipping line that kept its ShippingMethod and option the rates it was paid with,
     * after step 4 priced shipping again with the current rates. A changed selection takes the
     * current rates.
     */
    private keepPaidShippingRates(order: Order, paidParts: Map<PricedPart, PaidPartTax>) {
        const rates = new Map<PricedPart, TaxRateLine[]>();
        for (const shippingLine of order.shippingLines ?? []) {
            const paid = paidParts.get(shippingLine);
            if (paid && paid.selection === shippingSelectionKey(shippingLine)) {
                rates.set(shippingLine, paid.rates);
            }
        }
        if (rates.size) {
            this.recalculateTotals(order, rates);
        }
    }

    /**
     * Step 5. Prices every part with its final tax: from calculateOrderTaxLines, rounded once
     * per rate group when the `taxRounding` is `'rate-group'`, or from the rates. With
     * calculateOrderTaxLines, an unchanged part of a placed order keeps the tax it was paid with.
     */
    private async applyFinalTax(
        ctx: RequestContext,
        order: Order,
        paidTaxLines: Map<OrderLine, PaidTax>,
        paidParts: Map<PricedPart, PaidPartTax>,
    ): Promise<Pick<OrderPriceResult, 'lines' | 'shippingLines' | 'surcharges'>> {
        const taxLineCalculationStrategy = this.taxLineCalculationStrategy();
        const provided = taxLineCalculationStrategy.calculateOrderTaxLines
            ? matchOrderTaxLines(order, await taxLineCalculationStrategy.calculateOrderTaxLines(ctx, order))
            : undefined;
        const groupRounded = !provided && this.isGroupRoundedTax() ? groupRoundedTax(order) : undefined;
        const strategyTax = provided?.taxLines ?? groupRounded?.parts;
        const partTax = (part: ShippingLine | Surcharge, key: string) => {
            const paid = provided ? paidParts.get(part) : undefined;
            return paid?.taxLines && paid.key === key ? paid.taxLines : strategyTax?.get(part);
        };
        const lines = order.lines.map(line => {
            const paid = provided ? paidTaxLines.get(line) : undefined;
            if (paid && paid.key === pricedStateKey(line)) {
                return this.priceLine(line, { taxLines: paid.taxLines, charges: paid.charges });
            }
            if (provided) {
                return this.priceLine(line, {
                    taxLines: provided.taxLines.get(line) ?? [],
                    charges: provided.charges.get(line) ?? [],
                });
            }
            const rounded = groupRounded?.parts.get(line);
            return this.priceLine(
                line,
                rounded ? { taxLines: rounded, charges: groupRounded?.charges.get(line) } : undefined,
            );
        });
        return {
            lines,
            shippingLines: (order.shippingLines ?? []).map(shippingLine =>
                this.priceShippingLine(
                    shippingLine,
                    partTax(shippingLine, shippingLineStateKey(shippingLine)),
                ),
            ),
            surcharges: (order.surcharges ?? []).map(surcharge =>
                this.priceSurcharge(surcharge, partTax(surcharge, surchargeStateKey(surcharge))),
            ),
        };
    }

    /**
     * Step 1. A `split` run prices no line: a seller Order keeps the list prices of its aggregate
     * Order. A `modification` run prices only the lines it changes, see
     * {@link DefaultOrderPricingStrategy.priceModifiedLines}.
     *
     * Otherwise, when the input has `linePrices`, every line of an active Order is priced on every
     * run, because a change anywhere, such as to the shipping address or the customer, can change an
     * external system's price of any line. On a placed Order every line is priced whenever a line
     * changes. Otherwise only the changed lines are priced.
     *
     * Returns the lines priced from `linePrices`, or none when the input has no `linePrices`.
     *
     * In a Market whose prices include tax, a change of the tax target turns a tax-inclusive
     * price into a net price, or back, so the shop's lines are priced again when the Order's
     * target changed, and a cart's lines of a Seller when the Seller's target changed.
     */
    private async priceLines(
        ctx: RequestContext,
        order: Order,
        { reason, changedLineIds, linePrices }: OrderPricingInput,
        sellerTargets: SellerTaxTargets,
    ): Promise<OrderLine[]> {
        if (reason === 'split') {
            return [];
        }
        const quotes =
            linePrices &&
            linePriceMap(
                linePrices,
                order.lines.map(line => line.id),
            );
        if (reason === 'modification') {
            return this.priceModifiedLines(ctx, order, changedLineIds, quotes);
        }
        const { setOrderLinePrices } = await import('../../service/helpers/utils/set-order-line-price.js');
        const { getOrderLinePriceEntries, withOtherLinesOfGroups } =
            await import('../../service/helpers/utils/order-line-price-entries.js');
        const { changedPriceHandlingStrategy } = this.configService.orderOptions;
        const orderItemPriceCalculationStrategy = this.orderItemPriceCalculationStrategy();
        const currencyChanged = ctx.currencyCode !== order.currencyCode;
        if (currencyChanged) {
            order.currencyCode = ctx.requireCurrencyCode();
        }
        const { pricesIncludeTax } = ctx.requireMarket();
        const shopTargetChanged =
            pricesIncludeTax &&
            (await this.orderTaxTargetResolver.taxTargetChangedSinceLastCalculation(ctx, order));
        const taxTargetChanged = (line: OrderLine) =>
            line.sellerId == null
                ? shopTargetChanged
                : pricesIncludeTax && sellerTargetChanged(sellerTargets, line);
        let lines = order.lines.filter(
            line => changedLineIds.some(id => idsAreEqual(id, line.id)) || taxTargetChanged(line),
        );
        const quotesEveryLine = (lines.length > 0 || !order.orderPlacedAt) && quotes != null;
        if (currencyChanged || quotesEveryLine) {
            lines = order.lines;
        }
        if (!lines.length) {
            return [];
        }
        const entries = await getOrderLinePriceEntries(
            ctx,
            this.connection,
            withOtherLinesOfGroups(order, lines),
            (variant, sellerId) => this.applyOfferPrice(ctx, order, variant, sellerId),
            line => line.initialListPrice == null,
        );
        await setOrderLinePrices(ctx, orderItemPriceCalculationStrategy, order, entries, {
            changedPriceHandling: changedPriceHandlingStrategy,
            currencyChanged,
            beforePriceComparison: currencyChanged
                ? undefined
                : async (line, price) => {
                      if (taxTargetChanged(line)) {
                          await this.orderTaxTargetResolver.convertInitialListPrice(ctx, line, price);
                      }
                  },
            linePrices: quotes,
        });
        return quotes ? entries.map(entry => entry.line) : [];
    }

    /**
     * Step 1 of a `modification` run: the lines that the modification adds or changes, with the
     * other lines of their kits. The other lines keep the list prices that the Order was placed
     * with, even when an address change moves the tax target: they are only taxed again. A placed
     * Order has no changed-price handling. A line that was priced before keeps its price when its
     * buyer has no price now, unless the currency changed; a new line is refused.
     */
    private async priceModifiedLines(
        ctx: RequestContext,
        order: Order,
        changedLineIds: ID[],
        quotes: ReadonlyMap<string, ExternalLinePrice> | undefined,
    ): Promise<OrderLine[]> {
        const lines = order.lines.filter(line => changedLineIds.some(id => idsAreEqual(id, line.id)));
        if (!lines.length) {
            return [];
        }
        const { setOrderLinePrices } = await import('../../service/helpers/utils/set-order-line-price.js');
        const { getOrderLinePriceEntries, withOtherLinesOfGroups } =
            await import('../../service/helpers/utils/order-line-price-entries.js');
        const entries = await getOrderLinePriceEntries(
            ctx,
            this.connection,
            withOtherLinesOfGroups(order, lines),
            (variant, sellerId) => this.applyOfferPrice(ctx, order, variant, sellerId),
            line => line.initialListPrice == null,
        );
        await setOrderLinePrices(ctx, this.orderItemPriceCalculationStrategy(), order, entries, {
            currencyChanged: ctx.currencyCode !== order.currencyCode,
            linePrices: quotes,
        });
        // Marks the new lines as priced, so a later modification doesn't refuse them
        for (const { line } of entries) {
            line.initialListPrice ??= line.listPrice;
        }
        return quotes ? entries.map(entry => entry.line) : [];
    }

    /** The variant with the price of the line's offer: the Seller's offer, or the shop's own. */
    private applyOfferPrice(
        ctx: RequestContext,
        order: Order,
        variant: ProductVariant,
        sellerId: ID | null | undefined,
    ) {
        return sellerId == null
            ? this.productVariantService.applyStorePriceAndTax(variant, ctx, order)
            : this.productVariantService.applyOfferPriceAndTax(variant, ctx, sellerId, order);
    }

    private orderItemPriceCalculationStrategy(): OrderItemPriceCalculationStrategy {
        return (
            this.options.stepStrategies?.orderItemPriceCalculationStrategy ??
            this.configService.orderOptions.orderItemPriceCalculationStrategy
        );
    }

    /**
     * Prices the chosen option of each shipping line that has order lines, without switching
     * methods, as `OrderModifier` does for a modification that sets shipping methods but keeps
     * shipping. An ineligible method keeps its line: the caller rejects the modification.
     */
    private async priceChosenShippingOptions(
        deps: OrderPricingStepDeps,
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
            // A shipping line with no ShippingMethod keeps its stored price
            if (shippingLine.shippingMethodId == null) {
                continue;
            }
            // The ShippingMethod relation is not always loaded, as on the move to ArrangingPayment.
            // A method that can no longer be found is not offered. As in pricing, a Seller's
            // method, which is assigned to no Store, is found too.
            const shippingMethod =
                shippingLine.shippingMethod ??
                (await deps.shippingMethodService.findOne(
                    ctx,
                    shippingLine.shippingMethodId,
                    false,
                    [],
                    true,
                ));
            if (!shippingMethod || !(await shippingMethod.test(ctx, order))) {
                problems.push({
                    shippingLineId: shippingLine.id,
                    code: OrderPricingProblemCode.SHIPPING_METHOD_INELIGIBLE,
                    message: 'The chosen ShippingMethod is not eligible for the Order',
                });
                continue;
            }
            const quotes = await deps.shippingCalculator.getQuotes(ctx, order, shippingMethod);
            const result = findShippingOption(quotes, shippingLine.shippingOptionCode);
            if (result) {
                setShippingLineOption(shippingLine, shippingMethod, result);
            } else {
                problems.push({
                    shippingLineId: shippingLine.id,
                    code: OrderPricingProblemCode.SHIPPING_OPTION_UNAVAILABLE,
                    message: 'The chosen shipping option is not offered for the Order',
                });
            }
        }
        return problems;
    }

    /**
     * The order totals on the working copy, so that promotions and shipping eligibility see
     * current values. They are rounded as `taxOptions.taxRounding` says, as the stored prices
     * are. The line charges are left out,
     * so a promotion tests and discounts the goods only, while the stored `subTotal` includes the
     * charges.
     *
     * The amount of every tax line is set to the tax of its part's current value, from the rates,
     * so that every tax line has an amount at every step. With `rates`, the parts get those rates
     * first. The final amounts are set when the price calculation ends.
     */
    private recalculateTotals(order: Order, rates?: Map<PricedPart, TaxRateLine[]>) {
        recalculatePricingRunTotals(order, this.configService.taxOptions.taxRounding, rates);
    }

    private isGroupRoundedTax(): boolean {
        return this.configService.taxOptions.taxRounding === 'rate-group';
    }

    /** See {@link priceLineFromRates}. */
    priceLine(line: OrderLine, tax?: LineTax): OrderLinePriceResult {
        return priceLineFromRates(line, tax);
    }

    priceShippingLine(
        shippingLine: ShippingLine,
        providedTaxLines?: PricedTaxLine[],
    ): ShippingLinePriceResult {
        return priceShippingLineFromRates(shippingLine, providedTaxLines);
    }

    priceSurcharge(surcharge: Surcharge, providedTaxLines?: PricedTaxLine[]): SurchargePriceResult {
        return priceSurchargeFromRates(surcharge, providedTaxLines);
    }
}

/**
 * The result of a line priced from `linePrices`, with its own discounts and charges marked
 * `keep`, so they stay on the line until it is priced again.
 */
function withKeptParts(result: OrderLinePriceResult): OrderLinePriceResult {
    return {
        ...result,
        adjustments: result.adjustments.map(a => (isPromotionAdjustment(a) ? a : { ...a, keep: true })),
        charges: result.charges.map(c => ({ ...c, keep: true })),
    };
}

/**
 * Tax amounts for an order line. `taxLines` is the tax of the line and of the charges taxed like
 * it. `charges` holds the tax lines of the charges with their own tax that the source gives; a
 * charge with its own tax lines that it leaves out is taxed from its rates.
 *
 * @internal
 */
export interface LineTax {
    taxLines: PricedTaxLine[];
    charges?: ChargeTaxLines[];
}

/**
 * Matches the result of `calculateOrderTaxLines` to the parts of the Order. It must return every
 * order line, shipping line and surcharge once, and nothing else: a missing part would silently
 * get the tax from the rates, so both throw. The charges with their own tax lines must be charges
 * of their line, each listed once.
 */
function matchOrderTaxLines(
    order: Order,
    result: OrderTaxLinesResult,
): { taxLines: Map<PricedPart, PricedTaxLine[]>; charges: Map<OrderLine, ChargeTaxLines[]> } {
    const matched = new Map<PricedPart, PricedTaxLine[]>();
    const charges = new Map<OrderLine, ChargeTaxLines[]>();
    const problems: string[] = [];
    const match = <T extends PricedPart>(
        kind: string,
        parts: T[],
        entries: Array<{ id: ID; taxLines: PricedTaxLine[] }>,
    ) => {
        for (const entry of entries) {
            const part = parts.find(p => idsAreEqual(p.id, entry.id));
            if (!part) {
                problems.push(`${kind} ${String(entry.id)} is not on the Order`);
            } else if (matched.has(part)) {
                problems.push(`${kind} ${String(entry.id)} is returned more than once`);
            } else {
                matched.set(part, entry.taxLines);
            }
        }
        for (const part of parts) {
            if (!matched.has(part)) {
                problems.push(`${kind} ${String(part.id)} has no tax lines`);
            }
        }
    };
    match(
        'OrderLine',
        order.lines,
        result.lines.map(l => ({ id: l.orderLineId, taxLines: l.taxLines })),
    );
    for (const entry of result.lines) {
        const line = order.lines.find(l => idsAreEqual(l.id, entry.orderLineId));
        if (line && entry.charges?.length && !charges.has(line)) {
            problems.push(...matchCharges(line, entry.charges));
            charges.set(line, entry.charges);
        }
    }
    match(
        'ShippingLine',
        order.shippingLines ?? [],
        result.shippingLines.map(l => ({ id: l.shippingLineId, taxLines: l.taxLines })),
    );
    match(
        'Surcharge',
        order.surcharges ?? [],
        result.surcharges.map(l => ({ id: l.surchargeId, taxLines: l.taxLines })),
    );
    if (problems.length) {
        throw new InternalServerError(
            `calculateOrderTaxLines() must return each part of the Order once: ${problems.join('; ')}`,
        );
    }
    return { taxLines: matched, charges };
}

function matchCharges(line: OrderLine, entries: ChargeTaxLines[]): string[] {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const { adjustmentSource } of entries) {
        if (!(line.charges ?? []).some(c => c.adjustmentSource === adjustmentSource)) {
            problems.push(`charge ${adjustmentSource} is not on OrderLine ${String(line.id)}`);
        } else if (seen.has(adjustmentSource)) {
            problems.push(
                `charge ${adjustmentSource} of OrderLine ${String(line.id)} is returned more than once`,
            );
        }
        seen.add(adjustmentSource);
    }
    return problems;
}

function steppedAdjustments(
    adjustments: Array<
        Pick<PricedAdjustment, 'adjustmentSource' | 'type' | 'description' | 'data' | 'funder' | 'source'>
    >,
    net: number[],
    gross: number[],
): PricedAdjustment[] {
    return adjustments.map((adjustment, i) => ({
        adjustmentSource: adjustment.adjustmentSource,
        type: adjustment.type,
        description: adjustment.description,
        amount: net[i + 1] - net[i],
        amountWithTax: gross[i + 1] - gross[i],
        ...(adjustment.data != null ? { data: adjustment.data } : {}),
        ...(adjustment.funder != null ? { funder: adjustment.funder } : {}),
        ...(adjustment.source ? { source: adjustment.source } : {}),
    }));
}

/**
 * Prices an order line. The line totals use the same formulas as the line's price getters. Each
 * adjustment's amounts are the step in the cumulative line total that it causes, so the
 * discounted and prorated values that Vendure derives from the parts equal the line's own totals
 * (cumulative rounding).
 *
 * `tax` with amounts (from `calculateOrderTaxLines` or the group rounding of a
 * `'rate-group'` `taxRounding`) sets the tax of the prorated value, spread by
 * {@link reconcileGrossAmounts}. A gross-priced line keeps its gross values and its net values
 * move, because the tax is inside the gross price; a net-priced line keeps its net values.
 *
 * The line's charges are priced by {@link priceChargesFromRates}. The prorated unit prices include
 * them, as the prorated line price does.
 *
 * It reads only the line, so it can price a stored line without a pricing run.
 */
export function priceLineFromRates(line: OrderLine, tax?: LineTax): OrderLinePriceResult {
    const v = cachedPriceValues(line, orderLinePriceValues);
    const input = pricingInputOf(line, []);
    const ordered = [
        ...(line.adjustments ?? []).filter(a => a.type === AdjustmentType.PROMOTION),
        ...(line.adjustments ?? []).filter(a => a.type !== AdjustmentType.PROMOTION),
    ];
    // Level 0 is the line price, level i + 1 the total after the first i + 1 adjustments.
    const rateNet = [ordered.length ? v.linePrice : v.proratedLinePrice];
    const rateGross = [ordered.length ? v.linePriceWithTax : v.proratedLinePriceWithTax];
    ordered.forEach((adjustment, i) => {
        if (i === ordered.length - 1) {
            rateNet.push(v.proratedLinePrice);
            rateGross.push(v.proratedLinePriceWithTax);
        } else {
            const partial = { ...input, adjustments: ordered.slice(0, i + 1) };
            rateNet.push(orderLinePrice(partial, false, line.quantity, 'all'));
            rateGross.push(orderLinePrice(partial, true, line.quantity, 'all'));
        }
    });
    const last = rateNet.length - 1;
    const charges = priceChargesFromRates(line);
    const lineTaxed = charges.filter(isTaxedLikeLine);
    const rateResult: OrderLinePriceResult = {
        orderLineId: line.id,
        linePrice: rateNet[0],
        linePriceWithTax: rateGross[0],
        adjustments: steppedAdjustments(ordered, rateNet, rateGross),
        charges,
        taxLines: splitTax(
            line.taxLines,
            rateGross[last] -
                rateNet[last] +
                summate(lineTaxed, 'amountWithTax') -
                summate(lineTaxed, 'amount'),
        ),
        unitPrice: v.unitPrice,
        unitPriceWithTax: v.unitPriceWithTax,
        discountedUnitPrice: v.discountedUnitPrice,
        discountedUnitPriceWithTax: v.discountedUnitPriceWithTax,
        // The prorated unit prices include the charges, as the prorated line price does.
        proratedUnitPrice: v.proratedUnitPrice + perUnit(summate(charges, 'amount'), line.quantity),
        proratedUnitPriceWithTax:
            v.proratedUnitPriceWithTax + perUnit(summate(charges, 'amountWithTax'), line.quantity),
    };
    if (!tax) {
        return rateResult;
    }
    // A charge with its own tax lines that the tax amounts don't cover keeps the tax from its rates.
    const listed = new Set((tax.charges ?? []).map(c => c.adjustmentSource));
    const chargeTax: ChargeTaxLines[] = [
        ...(tax.charges ?? []),
        ...charges
            .filter(c => !isTaxedLikeLine(c) && !listed.has(c.adjustmentSource))
            .map(c => ({ adjustmentSource: c.adjustmentSource, taxLines: c.taxLines ?? [] })),
    ];
    return reconcileGrossAmounts(rateResult, tax.taxLines, {
        quantity: line.quantity,
        basis: line.listPriceIncludesTax ? 'gross' : 'net',
        charges: chargeTax,
    });
}

function perUnit(total: number, quantity: number): number {
    return quantity ? roundMoney(total / quantity) : 0;
}

/**
 * Prices a shipping line, as {@link priceLineFromRates} prices an order line. A gross-priced
 * shipping line with tax lines from the strategy keeps its gross values and its net values move.
 */
export function priceShippingLineFromRates(
    shippingLine: ShippingLine,
    providedTaxLines?: PricedTaxLine[],
): ShippingLinePriceResult {
    const v = shippingLinePriceValues(shippingLine);
    const adjustments = shippingLine.adjustments ?? [];
    // The net `price` of a gross list price is unrounded in the getter; it is rounded once here (I1).
    const rateNet = [adjustments.length ? roundMoney(v.price) : v.discountedPrice];
    const rateGross = [adjustments.length ? v.priceWithTax : v.discountedPriceWithTax];
    adjustments.forEach((adjustment, i) => {
        if (i === adjustments.length - 1) {
            rateNet.push(v.discountedPrice);
            rateGross.push(v.discountedPriceWithTax);
        } else {
            const partial = shippingLinePriceValues({
                listPrice: shippingLine.listPrice,
                listPriceIncludesTax: shippingLine.listPriceIncludesTax,
                taxLines: shippingLine.taxLines,
                adjustments: adjustments.slice(0, i + 1),
            });
            rateNet.push(partial.discountedPrice);
            rateGross.push(partial.discountedPriceWithTax);
        }
    });
    const { net, gross } = providedTaxLines
        ? spreadTaxOverLevels(
              rateNet,
              rateGross,
              sumTaxAmounts(providedTaxLines),
              shippingLine.listPriceIncludesTax,
          )
        : { net: rateNet, gross: rateGross };
    const last = net.length - 1;
    return {
        shippingLineId: shippingLine.id,
        price: net[0],
        priceWithTax: gross[0],
        discounts: steppedAdjustments(adjustments, net, gross),
        taxLines: providedTaxLines ?? splitTax(shippingLine.taxLines, gross[last] - net[last]),
    };
}

/**
 * Prices a surcharge. A gross-priced surcharge with tax lines from the strategy keeps its gross
 * and its net moves.
 */
export function priceSurchargeFromRates(
    surcharge: Surcharge,
    providedTaxLines?: PricedTaxLine[],
): SurchargePriceResult {
    const v = surchargePriceValues(surcharge);
    // A gross-priced surcharge keeps its gross and its net moves, as a line does.
    const { net, gross } = providedTaxLines
        ? spreadTaxOverLevels(
              [v.price],
              [v.priceWithTax],
              sumTaxAmounts(providedTaxLines),
              surcharge.listPriceIncludesTax,
          )
        : { net: [v.price], gross: [v.priceWithTax] };
    const price = net[0];
    const priceWithTax = gross[0];
    const taxLines = providedTaxLines ?? splitTax(surcharge.taxLines, v.priceWithTax - v.price);
    return {
        surchargeId: surcharge.id,
        type: surcharge.type ?? 'surcharge',
        description: surcharge.description,
        sku: surcharge.sku,
        price,
        priceWithTax,
        taxLines,
    };
}

const loggerCtx = 'DefaultOrderPricingStrategy';
const warnedStrategies = new WeakSet<object>();

/**
 * Warns once per strategy when `calculate()` returns tax amounts: they are ignored, and the tax
 * comes from the rates. In 3.9 a strategy set its tax amounts this way.
 */
function warnIfAmountsIgnored(strategy: object, taxLines: readonly StoredTaxLine[]) {
    if (warnedStrategies.has(strategy) || !taxLines.some(t => t.amount != null)) {
        return;
    }
    warnedStrategies.add(strategy);
    Logger.warn(
        `${strategy.constructor.name}.calculate() returns tax amounts, which are ignored: the tax ` +
            'comes from the rates. Return the amounts from calculateOrderTaxLines() instead.',
        loggerCtx,
    );
}

/** The stored tax lines with their amounts. The caller has checked that each has one. */
function paidAmounts(taxLines: StoredTaxLine[]): PricedTaxLine[] {
    return taxLines.map(taxLine => ({
        ...withoutTaxAmounts([taxLine])[0],
        amount: taxLine.amount as number,
    }));
}

/** The tax target of the Order, and whether it changed since the Order was last priced. */
type TaxTarget = Awaited<ReturnType<OrderTaxTargetResolver['determineTaxTarget']>> & { changed: boolean };

/** The tax target of each Seller with lines on the Order, by Seller id. */
type SellerTaxTargets = Map<string, TaxTarget & { sellerId: ID }>;

/** Whether the line is a Seller's whose tax target changed since the cart was last priced. */
function sellerTargetChanged(sellerTargets: SellerTaxTargets, line: OrderLine): boolean {
    return line.sellerId != null && sellerTargets.get(String(line.sellerId))?.changed === true;
}

/** The tax that a line of a placed order was paid with, and the priced state it was paid for. */
interface PaidTax {
    taxLines: PricedTaxLine[];
    charges: ChargeTaxLines[];
    key: string;
}

/**
 * The tax that an unlisted line of a placed order was paid with, which it keeps while its value
 * doesn't change. Two checks decide that: `hasStoredValue()` rejects a line whose value changed
 * before the run, such as a quantity change that the caller didn't list, and `pricedStateKey()`
 * rejects a line whose value the run changed, such as a new promotion share. A cancellation stores
 * the remaining units' share of the paid tax, and 0 for a line with no units left, so a partially
 * or fully cancelled line keeps it. A quoted line keeps it too: the next run prices it from the
 * line price that the cancellation stored.
 */
function paidTax(line: OrderLine, storedCharges: PricedCharge[]): PaidTax | undefined {
    if (!line.taxLines.every(t => t.amount != null) || !hasStoredValue(line, storedCharges)) {
        return undefined;
    }
    return {
        taxLines: paidAmounts(line.taxLines),
        charges: storedCharges
            .filter(c => !isTaxedLikeLine(c))
            .map(c => ({ adjustmentSource: c.adjustmentSource, taxLines: c.taxLines ?? [] })),
        key: pricedStateKey(line, storedCharges),
    };
}

/**
 * Whether the line's prorated value on the kept side of its price is the one it was stored with.
 * The stored value includes the line's charges, as the snapshot defines it, so they are added to
 * the price arithmetic, which leaves them out.
 */
function hasStoredValue(line: OrderLine, storedCharges: PricedCharge[]): boolean {
    const stored = storedLineValues(line);
    if (!stored) {
        return false;
    }
    const v = orderLinePriceValues(line);
    return line.listPriceIncludesTax
        ? v.proratedLinePriceWithTax + summate(storedCharges, 'amountWithTax') ===
              stored.proratedLinePriceWithTax
        : v.proratedLinePrice + summate(storedCharges, 'amount') === stored.proratedLinePrice;
}

/**
 * What the tax of a line depends on, apart from its rates: its quantity, its prorated value and its
 * charges, each with its value on the kept side and its own tax rates. A placed line keeps the
 * rates it was paid with, but its charges come from the strategy's latest answer, so a charge
 * quoted at another rate takes the new tax. A renamed charge keeps its paid tax.
 */
function pricedStateKey(line: OrderLine, charges: PricedCharge[] = line.charges ?? []): string {
    // The prorated value on the kept side of the line's price, read through the price arithmetic,
    // so a stored line and the same line after the promotions are tested again compare equal.
    const v = orderLinePriceValues(line);
    const gross = !!line.listPriceIncludesTax;
    return JSON.stringify([
        line.quantity,
        gross ? v.proratedLinePriceWithTax : v.proratedLinePrice,
        charges.map(c => [
            c.adjustmentSource,
            gross ? c.amountWithTax : c.amount,
            (c.taxLines ?? []).map(t => t.taxRate),
        ]),
    ]);
}

/** The tax that a shipping line or surcharge of a placed order was paid with, and the state it was paid for. */
interface PaidPartTax {
    /** The rates it was paid with. */
    rates: TaxRateLine[];
    /** The amounts it was paid with; missing when a stored tax line has no amount. */
    taxLines?: PricedTaxLine[];
    key: string;
    /** For a shipping line: its ShippingMethod and option, which keep the paid rates. */
    selection?: string;
}

/**
 * The tax that each shipping line and surcharge of a placed order was paid with, read from its
 * stored tax lines, with its state before the run: the rates of a part with tax lines, and the
 * amounts when each has one. A surcharge added in this run, which isn't saved yet, has none, and
 * neither has a shipping line whose method or option the caller changed, as OrderModifier clears
 * its tax lines.
 */
function paidPartTaxes(order: Order): Map<PricedPart, PaidPartTax> {
    const paid = new Map<PricedPart, PaidPartTax>();
    const add = (part: ShippingLine | Surcharge, key: string, selection?: string) => {
        const taxLines = part.taxLines ?? [];
        if (taxLines.length) {
            paid.set(part, {
                rates: withoutTaxAmounts(taxLines),
                taxLines: taxLines.every(t => t.amount != null) ? paidAmounts(taxLines) : undefined,
                key,
                selection,
            });
        }
    };
    for (const shippingLine of order.shippingLines ?? []) {
        add(shippingLine, shippingLineStateKey(shippingLine), shippingSelectionKey(shippingLine));
    }
    for (const surcharge of order.surcharges ?? []) {
        if (!isUnsavedSurchargeKey(surcharge.id)) {
            add(surcharge, surchargeStateKey(surcharge));
        }
    }
    return paid;
}

function shippingSelectionKey(shippingLine: ShippingLine): string {
    return JSON.stringify([
        shippingLine.shippingMethodId == null ? null : String(shippingLine.shippingMethodId),
        shippingLine.shippingOptionCode ?? null,
    ]);
}

/**
 * What the tax of a shipping line depends on, apart from its rates: its selection and its
 * discounted value on the side of its list price, read through the price arithmetic.
 */
function shippingLineStateKey(shippingLine: ShippingLine): string {
    const gross = !!shippingLine.listPriceIncludesTax;
    const v = shippingLinePriceValues(shippingLine);
    return JSON.stringify([
        shippingSelectionKey(shippingLine),
        gross,
        gross ? v.discountedPriceWithTax : v.discountedPrice,
    ]);
}

/** What the tax of a surcharge depends on, apart from its rates: its value on the side of its list price. */
function surchargeStateKey(surcharge: Surcharge): string {
    const gross = !!surcharge.listPriceIncludesTax;
    const v = surchargePriceValues(surcharge);
    return JSON.stringify([gross, gross ? v.priceWithTax : v.price]);
}

/** The adjustments of a working copy line, to tell whether the promotions step changed them. */
function adjustmentsKey(line: OrderLine): string {
    return JSON.stringify((line.adjustments ?? []).map(a => [a.adjustmentSource, a.type, a.amount]));
}
