import { TaxLine } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { ChargeTaxLines, SnapshotTaxLine } from '../../common/order-pricing/order-price-snapshot-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';

/**
 * @description
 * This strategy defines how the TaxLines of an Order are calculated. By default, the
 * {@link DefaultTaxLineCalculationStrategy} is used, which applies a single TaxLine based on the
 * applicable {@link TaxRate}.
 *
 * However, custom strategies may use any suitable method for calculating TaxLines.
 * For example, a third-party tax API or a lookup of a custom tax table may be used.
 *
 * ## Rates and amounts
 *
 * `calculate()` returns the tax rates of an OrderLine. Vendure uses them to price promotions and
 * shipping, and, unless the strategy implements `calculateOrderTaxLines()`, to derive the tax
 * amounts. An `amount` that `calculate()` returns is ignored.
 *
 * `calculateOrderTaxLines()` is the only source of tax amounts. When it is implemented, Vendure
 * calls it once per price calculation, after promotions and shipping, and takes the tax of every
 * order line, shipping line, surcharge and charge from its result. Use it when an external system
 * such as an ERP or a tax engine calculates the tax with its own rounding. The amount of each part
 * is the tax of its final value, as an integer in the smallest unit of the configured
 * {@link MoneyStrategy} precision. A part priced net keeps its net values and its gross values are
 * the net plus the tax; a part priced gross keeps its gross values and its net values move. The
 * tax is spread over a line's price, discounts and charges with {@link reconcileGrossAmounts}.
 *
 * With the {@link DefaultOrderPricingStrategy}, a placed Order keeps the tax that was paid on an
 * OrderLine, even when the result differs, while the line keeps the quantity, discounted value and
 * charges it was stored with. A cancellation does not call this method: it stores the remaining
 * units' share of the paid tax, which the line then keeps. A placed Order takes the result
 * instead:
 *
 * * for a line that an order modification adds or changes, including one whose quantity it
 *   lowers;
 * * for a line whose quantity, discounted value or charges changed since it was stored;
 * * for a quoted line cancelled in more than one step, whose remaining value can round a cent
 *   away from its quote;
 * * for every ShippingLine and Surcharge, on every price calculation;
 * * for every line when the tax zone or tax country of the Order changes;
 * * for every line when the price calculation sets `recalculateTax`.
 *
 * @example
 * ```ts
 * export class ErpTaxLineCalculationStrategy implements TaxLineCalculationStrategy {
 *     calculate({ applicableTaxRate }: CalculateTaxLinesArgs) {
 *         return [{ description: applicableTaxRate.name, taxRate: applicableTaxRate.value }];
 *     }
 *
 *     async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
 *         const erpTax = await erpClient.getOrderTax(order);
 *         return {
 *             lines: order.lines.map(line => ({
 *                 orderLineId: line.id,
 *                 taxLines: erpTax.forLine(line.id),
 *             })),
 *             shippingLines: order.shippingLines.map(shippingLine => ({
 *                 shippingLineId: shippingLine.id,
 *                 taxLines: erpTax.forShippingLine(shippingLine.id),
 *             })),
 *             surcharges: order.surcharges.map(surcharge => ({
 *                 surchargeId: surcharge.id,
 *                 taxLines: erpTax.forSurcharge(surcharge.id),
 *             })),
 *         };
 *     }
 * }
 * ```
 *
 * :::info
 *
 * This is configured via the `taxOptions.taxLineCalculationStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory tax
 * @docsPage TaxLineCalculationStrategy
 * @docsWeight 0
 */
export interface TaxLineCalculationStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the TaxLines of an OrderLine with their rates. Vendure calls it whenever the Order is
     * priced (adding or removing items, applying promotions, setting the ShippingMethod etc.), so
     * care should be taken that it does not adversely impact overall performance. An `amount` on
     * the returned TaxLines is ignored: tax amounts come from `calculateOrderTaxLines()`.
     */
    calculate(args: CalculateTaxLinesArgs): TaxLine[] | Promise<TaxLine[]>;

    /**
     * @description
     * Returns the tax lines, with amounts, for every part of the order in one call: each order
     * line, shipping line and surcharge exactly once, and the charges of a line that have their own
     * tax lines. A result with a part missing, repeated or not on the Order throws. It gets the
     * pricing working copy, after promotions and shipping. When it isn't implemented, the amounts
     * are computed from the rates.
     *
     * Vendure calls it on every price calculation, which includes every cart change and every
     * order modification. A strategy that asks an external system should cache the answer, for example
     * per Order and its contents, so that it asks only when the Order changed.
     *
     * @since 4.0.0
     */
    calculateOrderTaxLines?(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult>;
}

/**
 * @description
 * The result of {@link TaxLineCalculationStrategy}`.calculateOrderTaxLines()`.
 *
 * @since 4.0.0
 */
export interface OrderTaxLinesResult {
    /**
     * The tax of each order line. `taxLines` is the tax of the line's prorated value, including
     * each charge that is taxed like the line. A charge with its own tax lines, such as a deposit
     * at a different rate, is listed in `charges` by its `adjustmentSource` and its tax is not part
     * of `taxLines`. A charge that is not on the line, or listed twice, throws.
     */
    lines: Array<{
        orderLineId: ID;
        taxLines: SnapshotTaxLine[];
        charges?: ChargeTaxLines[];
    }>;
    shippingLines: Array<{ shippingLineId: ID; taxLines: SnapshotTaxLine[] }>;
    /**
     * A Surcharge that isn't saved yet (one that the Order is priced with before it is saved) has
     * no ID: its entry has no `surchargeId`, and stands at the Surcharge's position in
     * `order.surcharges`.
     */
    surcharges: Array<{ surchargeId?: ID; taxLines: SnapshotTaxLine[] }>;
}

/**
 * @description
 *
 * @docsCategory tax
 * @docsPage TaxLineCalculationStrategy
 */
export interface CalculateTaxLinesArgs {
    ctx: RequestContext;
    order: Order;
    orderLine: OrderLine;
    applicableTaxRate: TaxRate;
}
