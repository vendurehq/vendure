/**
 * @description
 * How Vendure rounds the tax of an Order when the tax amounts come from the rates, and not from
 * `TaxLineCalculationStrategy.calculateOrderTaxLines()`. Set it with `taxOptions.taxRounding`.
 *
 * * `'line'`: the tax of each line, shipping line and surcharge is rounded on its own, and the
 *   order's tax is the sum.
 * * `'rate-group'`: the tax is rounded once for each tax rate, over the net total of all the lines
 *   with that rate, and then spread over those lines by largest remainder, so that every minor unit
 *   is on a line. Shipping lines form their own groups. Some jurisdictions and ERP systems expect
 *   the tax to be calculated this way. A line's tax can then differ by one minor unit from its net
 *   price times the rate. A line whose price includes tax keeps its gross price, and its net price
 *   takes the difference.
 *
 * The order totals that promotions and shipping eligibility see during a price calculation use
 * the same rounding.
 *
 * @example
 * ```ts
 * import { VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   taxOptions: {
 *     taxRounding: 'rate-group',
 *   },
 * };
 * ```
 *
 * @docsCategory tax
 * @since 4.0.0
 */
export type OrderTaxRounding = 'line' | 'rate-group';
