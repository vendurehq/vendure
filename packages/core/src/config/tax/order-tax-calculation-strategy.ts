import { OrderTaxSummary } from '@vendure/common/lib/generated-types';

import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * How Vendure rounds the tax of an Order. See the `taxRounding` member of
 * {@link OrderTaxCalculationStrategy}.
 *
 * @docsCategory tax
 * @docsPage OrderTaxCalculationStrategy
 * @since 4.0.0
 */
export type OrderTaxRounding = 'line' | 'rate-group';

/**
 * @description
 * Defines how order-level tax totals and the tax summary are calculated.
 *
 * The default implementation ({@link DefaultOrderTaxCalculationStrategy}) rounds
 * tax at the individual line level and then sums. This is the standard Vendure behaviour.
 *
 * An alternative implementation ({@link OrderLevelTaxCalculationStrategy}) groups
 * net subtotals by tax rate and rounds once per group, which eliminates per-line rounding
 * accumulation errors. This approach is required by certain jurisdictions and ERP systems.
 *
 * Vendure calculates the order totals itself, from the prices of the Order's lines and
 * shipping lines. The strategy chooses how the tax is rounded with `taxRounding`.
 *
 * :::info
 *
 * This is configured via the `taxOptions.orderTaxCalculationStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory tax
 * @docsPage OrderTaxCalculationStrategy
 * @docsWeight 0
 * @since 3.6.0
 */
export interface OrderTaxCalculationStrategy extends InjectableStrategy {
    /**
     * @description
     * How Vendure rounds the tax of the Order when the tax amounts come from the rates, and not
     * from `TaxLineCalculationStrategy.calculateOrderTaxLines()`:
     *
     * * `'line'`: the tax of each line, shipping line and surcharge is rounded on its own.
     * * `'rate-group'`: the tax is rounded once for each tax rate, over all the lines with that
     *   rate, and then spread over those lines by largest remainder, so that every minor unit is
     *   on a line. Shipping lines form their own groups. A line's tax can then differ by one minor
     *   unit from its net price times the rate. A line whose price includes tax keeps its gross
     *   price, and its net price takes the difference.
     *
     * The order totals that promotions and shipping eligibility see during a price calculation
     * use the same rounding.
     *
     * @default 'line'
     * @since 4.0.0
     */
    readonly taxRounding?: OrderTaxRounding;

    /**
     * @description
     * Calculates the full tax summary for the given Order. This is called once
     * when the `taxSummary` getter is accessed on the Order entity.
     *
     * This method must be synchronous, as it is called from the `taxSummary` getter
     * on the Order entity.
     *
     * The Order's `lines`, `surcharges`, and `shippingLines` relations must be loaded.
     */
    calculateTaxSummary(order: Order): OrderTaxSummary[];
}
