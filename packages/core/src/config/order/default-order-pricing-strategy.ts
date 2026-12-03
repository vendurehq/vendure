import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import type { OrderCalculator } from '../../service/helpers/order-calculator/order-calculator';
import type { OrderPricingStepDeps } from '../../service/helpers/order-pricing/order-pricing-steps';
import type { ProductVariantService } from '../../service/services/product-variant.service';
import type { ConfigService } from '../config.service';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { readWithFrozenPriceInputs } from '../../common/order-pricing/frozen-price-reads';
import {
    ChargeTaxLines,
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
    TaxRateLine,
} from '../../common/order-pricing/order-price-snapshot-types';
import {
    orderLinePrice,
    orderLinePriceValues,
    pricingInputOf,
    shippingLinePriceValues,
    surchargePriceValues,
} from '../../common/order-pricing/price-arithmetic';
import {
    reconcileGrossAmounts,
    spreadTaxOverLevels,
} from '../../common/order-pricing/reconcile-gross-amounts';
import { storedLineValues } from '../../common/order-pricing/stored-line-values';
import { roundMoney } from '../../common/round-money';
import {
    grossPriceOf,
    netPriceOf,
    StoredTaxLine,
    sumTaxAmounts,
    unpricedTaxLines,
    withoutTaxAmounts,
} from '../../common/tax-utils';
import { idsAreEqual } from '../../common/utils';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { Logger } from '../logger/vendure-logger';
import { OrderLevelTaxCalculationStrategy } from '../tax/order-level-tax-calculation-strategy';
import { OrderTaxLinesResult } from '../tax/tax-line-calculation-strategy';

import {
    OrderLevelDiscount,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingProblem,
    OrderPricingStrategy,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from './order-pricing-strategy';

type StepsModule = typeof import('../../service/helpers/order-pricing/order-pricing-steps');

/**
 * @description
 * The default {@link OrderPricingStrategy}. It runs six steps over the working copy, each calling
 * a strategy configured under the same key:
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
    private configService: ConfigService;
    private orderCalculator: OrderCalculator;
    private productVariantService: ProductVariantService;
    private stepDeps: OrderPricingStepDeps;
    private steps: StepsModule;

    async init(injector: Injector) {
        const { ConfigService: ConfigServiceType } = await import('../config.service.js');
        const { OrderCalculator: OrderCalculatorType } =
            await import('../../service/helpers/order-calculator/order-calculator.js');
        const { ProductVariantService: ProductVariantServiceType } =
            await import('../../service/services/product-variant.service.js');
        const { ShippingMethodService } = await import('../../service/services/shipping-method.service.js');
        const { ShippingCalculator } =
            await import('../../service/helpers/shipping-calculator/shipping-calculator.js');
        this.steps = await import('../../service/helpers/order-pricing/order-pricing-steps.js');
        this.configService = injector.get(ConfigServiceType);
        this.orderCalculator = injector.get(OrderCalculatorType);
        this.productVariantService = injector.get(ProductVariantServiceType);
        this.stepDeps = {
            configService: this.configService,
            shippingMethodService: injector.get(ShippingMethodService),
            shippingCalculator: injector.get(ShippingCalculator),
            recalculateTotals: order => this.recalculateTotals(order),
            convertEveryPromotionAmount: true,
        };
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
        // Step 1: line prices
        if (input.priceLines !== false) {
            await this.priceLines(ctx, order, input.changedLineIds);
        }
        const taxTarget = await this.resolveTaxTarget(ctx, order);
        // Step 2: tax for promotions, from the rates
        const paidTaxLines = await this.applyRates(ctx, input, taxTarget, storedCharges);
        const keptLines = this.keptLinesBeforePromotions(input, taxTarget);
        // Step 3: promotions
        await this.applyPromotionsStep(deps, ctx, input, freezePromotions);
        // Step 4: shipping, then the shipping promotions
        const problems = await this.applyShippingStep(deps, ctx, input, freezePromotions);
        // Step 5: final tax
        const priced = await this.applyFinalTax(ctx, order, paidTaxLines);
        // A line that a modification lowered keeps its stored values, unless the promotions
        // changed its adjustments
        priced.lines = priced.lines.map(result => {
            const line = order.lines.find(l => idsAreEqual(l.id, result.orderLineId));
            const kept = line && keptLines.get(line);
            return kept && kept.adjustments === adjustmentsKey(line) ? structuredClone(kept.result) : result;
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

    /** The tax target, resolved as OrderCalculator resolves it, and stored on the Order when it changed. */
    private async resolveTaxTarget(ctx: RequestContext, order: Order): Promise<TaxTarget> {
        const { zone, countryCode } = await this.orderCalculator.determineTaxTarget(ctx, order);
        const changed = this.orderCalculator.taxTargetChanged(order, zone, countryCode);
        if (changed || order.taxCountryCode == null) {
            order.taxZoneId = zone.id;
            order.taxCountryCode = countryCode ?? '';
        }
        return { zone, countryCode, changed };
    }

    /**
     * Step 2. Sets the rates of every part, without amounts, for promotions and shipping to see.
     * Returns the tax that the unchanged lines of a placed order were paid with, read from their
     * stored charges.
     */
    private async applyRates(
        ctx: RequestContext,
        input: OrderPricingInput,
        taxTarget: TaxTarget,
        storedCharges: Map<OrderLine, PricedCharge[]>,
    ): Promise<Map<OrderLine, PaidTax>> {
        const { order, options } = input;
        const getTaxRate = this.orderCalculator.createTaxRateGetter(
            ctx,
            taxTarget.zone,
            taxTarget.countryCode,
        );
        const { taxLineCalculationStrategy } = this.configService.taxOptions;
        // A placed order keeps the rates it was paid with: only the lines that changed, and lines
        // without a rate, are rated again, unless `recalculateTax` is set or the tax target
        // changed. A cart takes the current rates on every line.
        const keepPaidRates = !!order.orderPlacedAt && options.recalculateTax !== true && !taxTarget.changed;
        const paidTaxLines = new Map<OrderLine, PaidTax>();
        for (const line of order.lines) {
            if (
                keepPaidRates &&
                line.taxLines?.length &&
                !input.changedLineIds.some(id => idsAreEqual(id, line.id))
            ) {
                const paid = paidTax(line, storedCharges.get(line) ?? []);
                if (paid) {
                    paidTaxLines.set(line, paid);
                }
                line.taxLines = unpricedTaxLines(withoutTaxAmounts(line.taxLines));
                continue;
            }
            const applicableTaxRate = await getTaxRate(line.taxCategoryId);
            const taxLines = await taxLineCalculationStrategy.calculate({
                ctx,
                applicableTaxRate,
                order,
                orderLine: line,
            });
            if (!taxLineCalculationStrategy.calculateOrderTaxLines) {
                warnIfAmountsIgnored(taxLineCalculationStrategy, taxLines);
            }
            line.taxLines = unpricedTaxLines(withoutTaxAmounts(taxLines));
        }
        for (const item of [...(order.shippingLines ?? []), ...(order.surcharges ?? [])]) {
            item.taxLines = unpricedTaxLines(withoutTaxAmounts(item.taxLines ?? []));
        }
        this.recalculateTotals(order);
        return paidTaxLines;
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
            await this.steps.applyPromotions(deps, ctx, order, input.promotions);
            this.recalculateTotals(order);
        }
    }

    /** Step 4. Prices shipping, then applies the shipping promotions. */
    private async applyShippingStep(
        deps: OrderPricingStepDeps,
        ctx: RequestContext,
        input: OrderPricingInput,
        freezePromotions: boolean,
    ): Promise<OrderPricingProblem[]> {
        const { order, options } = input;
        const problems: OrderPricingProblem[] = [];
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
        return problems;
    }

    /**
     * Step 5. Prices every part with its final tax: from calculateOrderTaxLines, rounded once
     * for the Order under OrderLevelTaxCalculationStrategy, or from the rates.
     */
    private async applyFinalTax(
        ctx: RequestContext,
        order: Order,
        paidTaxLines: Map<OrderLine, PaidTax>,
    ): Promise<Pick<OrderPriceResult, 'lines' | 'shippingLines' | 'surcharges'>> {
        const { taxLineCalculationStrategy } = this.configService.taxOptions;
        const provided = taxLineCalculationStrategy.calculateOrderTaxLines
            ? matchOrderTaxLines(order, await taxLineCalculationStrategy.calculateOrderTaxLines(ctx, order))
            : undefined;
        // OSS-1824 replaces calculateOrderTotals; until then only OrderLevelTaxCalculationStrategy
        // changes the stored tax, and other OrderTaxCalculationStrategy implementations affect
        // only the totals that promotions and shipping see during the run.
        const groupRounded = !provided && this.isOrderLevelTax() ? this.groupRoundedTax(order) : undefined;
        const strategyTax = provided?.taxLines ?? groupRounded?.parts;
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
                this.priceShippingLine(shippingLine, strategyTax?.get(shippingLine)),
            ),
            surcharges: (order.surcharges ?? []).map(surcharge =>
                this.priceSurcharge(surcharge, strategyTax?.get(surcharge)),
            ),
        };
    }

    /**
     * Step 1. When the strategy implements `calculateLinePrices`, it gets every line of an active
     * Order on every run, because a change anywhere, such as to the shipping address or the
     * customer, can change an external system's price of any line. On a placed Order it gets every
     * line whenever a line changes. Otherwise only the changed lines are priced.
     */
    private async priceLines(ctx: RequestContext, order: Order, changedLineIds: ID[]) {
        const { setOrderLinePrices } = await import('../../service/helpers/utils/set-order-line-price.js');
        const { orderItemPriceCalculationStrategy, changedPriceHandlingStrategy } =
            this.configService.orderOptions;
        const currencyChanged = ctx.currencyCode !== order.currencyCode;
        if (currencyChanged) {
            order.currencyCode = ctx.currencyCode;
        }
        const taxTargetChanged =
            // TODO(v4-channels P3-2): pricesIncludeTax moves to the order's Market with every other order-path read.
            ctx.channel.pricesIncludeTax &&
            (await this.orderCalculator.taxTargetChangedSinceLastCalculation(ctx, order));
        let lines = order.lines.filter(line => changedLineIds.some(id => idsAreEqual(id, line.id)));
        const quotesEveryLine =
            (lines.length > 0 || !order.orderPlacedAt) &&
            !!orderItemPriceCalculationStrategy?.calculateLinePrices;
        if (currencyChanged || taxTargetChanged || quotesEveryLine) {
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
     * shipping. An ineligible method keeps its line: the caller rejects the modification.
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
            // A shipping line with no ShippingMethod keeps its stored price
            if (shippingLine.shippingMethodId == null) {
                continue;
            }
            const shippingMethod = shippingLine.shippingMethod;
            if (!shippingMethod) {
                throw new InternalServerError(
                    `ShippingLine ${String(shippingLine.id)} was priced without its ShippingMethod relation`,
                );
            }
            if (!(await shippingMethod.test(ctx, order))) {
                problems.push({
                    shippingLineId: shippingLine.id,
                    message: 'The chosen ShippingMethod is not eligible for the Order',
                });
                continue;
            }
            const quotes = await shippingMethod.applyQuotes(ctx, order);
            const result = findShippingOption(quotes, shippingLine.shippingOptionCode);
            if (result) {
                setShippingLineOption(shippingLine, shippingMethod, result);
            } else {
                problems.push({
                    shippingLineId: shippingLine.id,
                    message: 'The chosen shipping option is not offered for the Order',
                });
            }
        }
        return problems;
    }

    /**
     * The order totals on the working copy, so that promotions and shipping eligibility see
     * current values. Uses the configured `OrderTaxCalculationStrategy`. With
     * `OrderLevelTaxCalculationStrategy` the totals follow the rule of the stored prices: a
     * gross-priced part keeps its gross and the group-rounded tax moves its net. The line charges
     * are left out under both, so a promotion tests and discounts the goods only, while the stored
     * `subTotal` includes the charges.
     */
    private recalculateTotals(order: Order) {
        if (this.isOrderLevelTax()) {
            const tax = this.groupRoundedTax(order, false).parts;
            const totals = (
                parts: Array<{ part: OrderLine | ShippingLine | Surcharge; net: number; gross: number }>,
            ) =>
                parts.reduce(
                    (t, { part, net, gross }) => {
                        const partTax = sumTaxAmounts(tax.get(part) ?? []);
                        return part.listPriceIncludesTax
                            ? { net: t.net + gross - partTax, gross: t.gross + gross }
                            : { net: t.net + net, gross: t.gross + net + partTax };
                    },
                    { net: 0, gross: 0 },
                );
            const sub = totals([
                ...order.lines.map(part => {
                    const v = orderLinePriceValues(part);
                    return { part, net: v.proratedLinePrice, gross: v.proratedLinePriceWithTax };
                }),
            ]);
            const shipping = totals(
                (order.shippingLines ?? []).map(part => {
                    const v = shippingLinePriceValues(part);
                    return { part, net: v.discountedPrice, gross: v.discountedPriceWithTax };
                }),
            );
            order.subTotal = sub.net;
            order.subTotalWithTax = sub.gross;
            order.shipping = shipping.net;
            order.shippingWithTax = shipping.gross;
            return;
        }
        const strategy = this.configService.taxOptions.orderTaxCalculationStrategy;
        const result = readWithFrozenPriceInputs(order, () => strategy.calculateOrderTotals(order));
        order.subTotal = result.subTotal;
        order.subTotalWithTax = result.subTotalWithTax;
        order.shipping = result.shipping;
        order.shippingWithTax = result.shippingWithTax;
    }

    private isOrderLevelTax(): boolean {
        return (
            this.configService.taxOptions.orderTaxCalculationStrategy instanceof
            OrderLevelTaxCalculationStrategy
        );
    }

    /** See {@link priceLineFromRates}. */
    priceLine(line: OrderLine, tax?: LineTax): OrderLinePriceResult {
        return priceLineFromRates(line, tax);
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
     * a part, so the group's tax is spread over its parts by largest remainder. Lines (with the
     * charges taxed like them), the charges with their own tax lines and the surcharges form one
     * set of groups, and shipping lines another, as that strategy groups them. The tax of a charge
     * with its own tax lines is returned in `charges`. Without `withCharges`, the charges are left
     * out, as for the totals that promotions test.
     */
    private groupRoundedTax(order: Order, withCharges = true): GroupRoundedTax {
        type Part = { key: object; taxLines: readonly TaxRateLine[]; net: number };
        type Entry = { key: object; taxLine: TaxRateLine; exact: number };
        const amounts = new Map<object, SnapshotTaxLine[]>();
        const run = (entriesToRound: Part[]) => {
            const groups = new Map<string, Entry[]>();
            for (const { key, taxLines, net } of entriesToRound) {
                amounts.set(key, []);
                for (const taxLine of taxLines) {
                    const group = `${taxLine.description}:${taxLine.taxRate}`;
                    const entries = groups.get(group) ?? [];
                    entries.push({ key, taxLine, exact: (net * taxLine.taxRate) / 100 });
                    groups.set(group, entries);
                }
            }
            for (const entries of groups.values()) {
                const target = Math.round(entries.reduce((total, e) => total + e.exact, 0));
                const spread = largestRemainder(
                    entries.map(e => e.exact),
                    target,
                );
                entries.forEach((e, i) =>
                    amounts.get(e.key)?.push({
                        description: e.taxLine.description,
                        taxRate: e.taxLine.taxRate,
                        amount: spread[i],
                    }),
                );
            }
        };
        const ownTaxCharges: Array<{ line: OrderLine; key: object; adjustmentSource: string }> = [];
        const lineParts: Part[] = [];
        for (const line of order.lines) {
            const lineCharges = withCharges ? priceChargesFromRates(line) : [];
            const taxedLikeLine = lineCharges.filter(c => !c.taxLines?.length);
            lineParts.push({
                key: line,
                taxLines: line.taxLines ?? [],
                net: orderLinePriceValues(line).proratedLinePrice + summate(taxedLikeLine, 'amount'),
            });
            for (const charge of lineCharges.filter(c => c.taxLines?.length)) {
                const key = {};
                ownTaxCharges.push({ line, key, adjustmentSource: charge.adjustmentSource });
                lineParts.push({ key, taxLines: charge.taxLines ?? [], net: charge.amount });
            }
        }
        run([
            ...lineParts,
            ...(order.surcharges ?? []).map(part => ({
                key: part,
                taxLines: part.taxLines ?? [],
                net: surchargePriceValues(part).price,
            })),
        ]);
        run(
            (order.shippingLines ?? []).map(part => ({
                key: part,
                taxLines: part.taxLines ?? [],
                net: shippingLinePriceValues(part).discountedPrice,
            })),
        );
        const chargeTax = new Map<OrderLine, ChargeTaxLines[]>();
        for (const { line, key, adjustmentSource } of ownTaxCharges) {
            chargeTax.set(line, [
                ...(chargeTax.get(line) ?? []),
                { adjustmentSource, taxLines: amounts.get(key) ?? [] },
            ]);
        }
        const parts = new Map<PricedPart, SnapshotTaxLine[]>(
            [...order.lines, ...(order.surcharges ?? []), ...(order.shippingLines ?? [])].map(part => [
                part,
                amounts.get(part) ?? [],
            ]),
        );
        return { parts, charges: chargeTax };
    }
}

/** The group-rounded tax of each part, and of each charge with its own tax lines. */
interface GroupRoundedTax {
    parts: Map<PricedPart, SnapshotTaxLine[]>;
    charges: Map<OrderLine, ChargeTaxLines[]>;
}

type PricedPart = OrderLine | ShippingLine | Surcharge;

/**
 * Tax amounts for an order line. `taxLines` is the tax of the line and of the charges taxed like
 * it. `charges` holds the tax lines of the charges with their own tax that the source gives; a
 * charge with its own tax lines that it leaves out is taxed from its rates.
 *
 * @internal
 */
export interface LineTax {
    taxLines: SnapshotTaxLine[];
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
): { taxLines: Map<PricedPart, SnapshotTaxLine[]>; charges: Map<OrderLine, ChargeTaxLines[]> } {
    const matched = new Map<PricedPart, SnapshotTaxLine[]>();
    const charges = new Map<OrderLine, ChargeTaxLines[]>();
    const problems: string[] = [];
    const match = <T extends PricedPart>(
        kind: string,
        parts: T[],
        entries: Array<{ id: ID; taxLines: SnapshotTaxLine[] }>,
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

/**
 * Splits a part's tax over its tax lines by rate, by largest remainder, so the amounts add up to
 * the tax exactly (I2).
 */
export function splitTax(taxLines: readonly TaxRateLine[] | undefined, tax: number): SnapshotTaxLine[] {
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

function steppedAdjustments(
    adjustments: Array<{ adjustmentSource: string; type: AdjustmentType; description: string; data?: any }>,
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
    }));
}

/**
 * Prices an order line. The line totals use the same formulas as the line's price getters. Each
 * adjustment's amounts are the step in the cumulative line total that it causes, so the
 * discounted and prorated values that Vendure derives from the parts equal the line's own totals
 * (cumulative rounding).
 *
 * `tax` with amounts (from `calculateOrderTaxLines` or the group rounding of
 * `OrderLevelTaxCalculationStrategy`) sets the tax of the prorated value, spread by
 * {@link reconcileGrossAmounts}. A gross-priced line keeps its gross values and its net values
 * move, because the tax is inside the gross price; a net-priced line keeps its net values.
 *
 * The line's charges are priced by {@link priceChargesFromRates}. The prorated unit prices include
 * them, as the prorated line price does.
 *
 * It reads only the line, so it can price a stored line without a pricing run.
 */
export function priceLineFromRates(line: OrderLine, tax?: LineTax): OrderLinePriceResult {
    const v = orderLinePriceValues(line);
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
    const lineTaxed = charges.filter(c => !c.taxLines?.length);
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
            .filter(c => c.taxLines?.length && !listed.has(c.adjustmentSource))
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
 * The line's charges, priced from the rates. The amount on the side of the line's price basis
 * stands, and the other side follows from the rates. A charge with its own tax lines is taxed at
 * those rates and gets their amounts. Any other charge is taxed at the line's rates, and its tax is
 * part of the line's tax lines.
 */
function priceChargesFromRates(line: OrderLine): PricedCharge[] {
    const gross = !!line.listPriceIncludesTax;
    return (line.charges ?? []).map(charge => {
        const own = charge.taxLines?.length ? charge.taxLines : undefined;
        const rate = (own ?? line.taxLines ?? []).reduce((total, t) => total + t.taxRate, 0);
        const kept = gross ? charge.amountWithTax : charge.amount;
        const other = roundMoney(gross ? netPriceOf(kept, rate) : grossPriceOf(kept, rate));
        const amount = gross ? other : kept;
        const amountWithTax = gross ? kept : other;
        const { taxLines: _taxLines, ...rest } = charge;
        return own
            ? { ...rest, amount, amountWithTax, taxLines: splitTax(own, amountWithTax - amount) }
            : { ...rest, amount, amountWithTax };
    });
}

/**
 * Prices a shipping line, as {@link priceLineFromRates} prices an order line. A gross-priced
 * shipping line with tax lines from the strategy keeps its gross values and its net values move.
 */
export function priceShippingLineFromRates(
    shippingLine: ShippingLine,
    providedTaxLines?: SnapshotTaxLine[],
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
    providedTaxLines?: SnapshotTaxLine[],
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
function paidAmounts(taxLines: StoredTaxLine[]): SnapshotTaxLine[] {
    return taxLines.map(taxLine => ({
        ...withoutTaxAmounts([taxLine])[0],
        amount: taxLine.amount as number,
    }));
}

/** The tax target of the Order, and whether it changed since the Order was last priced. */
type TaxTarget = Awaited<ReturnType<OrderCalculator['determineTaxTarget']>> & { changed: boolean };

/** The tax that a line of a placed order was paid with, and the priced state it was paid for. */
interface PaidTax {
    taxLines: SnapshotTaxLine[];
    charges: ChargeTaxLines[];
    key: string;
}

/**
 * The tax that an unlisted line of a placed order was paid with, which it keeps while its value
 * doesn't change. Two checks decide that: `hasStoredValue()` rejects a line whose value changed
 * before the run, such as a quantity change that the caller didn't list, and `pricedStateKey()`
 * rejects a line whose value the run changed, such as a new promotion share. A cancellation stores
 * the remaining units' share of the paid tax, and 0 for a line with no units left, so a partially
 * or fully cancelled line keeps it. The exception is a quoted line cancelled in more than one step:
 * the cancellation scales its last stored value, the arithmetic scales the quote, and the two can
 * round a cent apart.
 */
function paidTax(line: OrderLine, storedCharges: PricedCharge[]): PaidTax | undefined {
    if (!line.taxLines.every(t => t.amount != null) || !hasStoredValue(line, storedCharges)) {
        return undefined;
    }
    return {
        taxLines: paidAmounts(line.taxLines),
        charges: storedCharges
            .filter(c => c.taxLines?.length)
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

/** The adjustments of a working copy line, to tell whether the promotions step changed them. */
function adjustmentsKey(line: OrderLine): string {
    return JSON.stringify((line.adjustments ?? []).map(a => [a.adjustmentSource, a.type, a.amount]));
}
