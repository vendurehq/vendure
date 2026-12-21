import { AdjustmentType, Owner } from '@vendure/common/lib/generated-types';

/**
 * @description
 * A tax rate that applies to a part of an Order, without the tax amount. A
 * {@link TaxLineCalculationStrategy} returns these from `calculate()`, and
 * {@link TaxRate}`.apply()` returns one. The tax amounts are set when the Order is priced.
 *
 * @docsCategory tax
 * @since 4.0.0
 */
export interface TaxRateLine {
    description: string;
    /** The nominal rate as a percentage, for example `20` for 20%. */
    taxRate: number;
    /** The tax code of an ERP or tax engine, if it sets one. The tax summary groups by it. */
    code?: string;
}

/**
 * @description
 * A tax line as stored in the price snapshot of an Order. `amount` is required and
 * authoritative. `taxRate` is the nominal rate, for display.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface PricedTaxLine extends TaxRateLine {
    amount: number;
    taxBase?: number;
}

/**
 * @description
 * Money off a part of the order, as a line total. `amount` and `amountWithTax` are zero or
 * negative.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface PricedAdjustment {
    adjustmentSource: string;
    type: AdjustmentType;
    description: string;
    amount: number;
    amountWithTax: number;
    data?: any;
    /**
     * The Store or Seller that funds a Promotion's discount: the owner of the Promotion.
     *
     * @since 4.0.0
     */
    funder?: Owner;
    /**
     * `PRICING` for a part that the {@link OrderPricingStrategy} added to its result. Vendure sets
     * it. See {@link PricedPartSource}.
     */
    source?: PricedPartSource;
    /**
     * Set by the strategy on a non-promotion adjustment that stays on its line or shipping line,
     * such as an external system's discount on a line it priced. Such a part belongs to the line
     * once it is stored, with the flag: the next run's input has it, and it stays until the
     * strategy returns the line without it. See {@link PricedPartSource}.
     *
     * @since 4.0.0
     */
    keep?: true;
    /**
     * For an adjustment that the strategy adds: its share of the tax lines of its line, by tax
     * line, adding up to `amountWithTax - amount`. Required when that isn't 0. See
     * {@link PricedPartSource}.
     */
    lineTaxLines?: PricedTaxLine[];
}

/**
 * @description
 * Who owns a charge or a non-promotion adjustment of an OrderLine, or a non-promotion discount of a
 * ShippingLine. Vendure sets `PRICING` on a part that the {@link OrderPricingStrategy} added to its
 * result, such as a deposit that a strategy layer adds: one that the line didn't have when the run
 * started, and that the strategy didn't mark `keep`. Such a part is an output of the run. The next
 * run's input leaves it out, and the strategy returns it again on every run, as it does its
 * `PRICING` surcharges. A strategy adds its parts to its result, not to the lines of its input.
 *
 * A part that the strategy adds keeps its tax apart from the rest of its line, so that the next
 * run can take it off exactly: a charge in its own `taxLines`, or, for an adjustment or a charge
 * taxed like its line, as its share of the line's tax lines in `lineTaxLines`. A charge or
 * adjustment may be on a line once.
 *
 * A part without a source belongs to the line. The input of the next run has it. A strategy marks
 * a part it adds with `keep` to store it so, for example the discounts and charges that an external
 * system gave a line, which must stay on the line in a later run that doesn't price the line
 * again, such as an order modification that doesn't change it. Vendure stores the part with the
 * `keep` flag, so the next run can tell it from the line's other parts. A strategy removes it by
 * returning the line without it. {@link DefaultOrderPricingStrategy} marks the parts of
 * `OrderPricingInput.linePrices` so, and removes them whenever it prices the line again: with a
 * new entry it takes that entry's parts, and without one the line has none of them.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export type PricedPartSource = 'PRICING';

/**
 * @description
 * A positive amount on a line that isn't part of its price, such as a deposit or an eco fee.
 * Stored alongside `linePrice`, not inside it.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface PricedCharge {
    adjustmentSource: string;
    description: string;
    amount: number;
    amountWithTax: number;
    /**
     * The charge's own tax lines. Missing: the charge is taxed like its line, and its tax is in the
     * line's tax lines. An empty array: the charge has no tax of its own.
     */
    taxLines?: PricedTaxLine[];
    /** `PRICING` for a charge that the strategy added to its result. See {@link PricedPartSource}. */
    source?: PricedPartSource;
    /**
     * Set by the strategy on a charge that stays on its line, such as an external system's deposit
     * on a line it priced. Such a charge belongs to the line once it is stored, with the flag: the
     * next run's input has it, and it stays until the strategy returns the line without it. See
     * {@link PricedPartSource}.
     *
     * @since 4.0.0
     */
    keep?: true;
    /**
     * For a charge that the strategy adds and that is taxed like its line: its share of the line's
     * tax lines, by tax line, adding up to `amountWithTax - amount`. Required when that isn't 0.
     * See {@link PricedPartSource}.
     */
    lineTaxLines?: PricedTaxLine[];
}

/**
 * Whether a charge is taxed like its line: it has no tax lines of its own, so its tax is in the
 * line's tax lines. An empty array means the charge has no tax.
 *
 * @internal
 */
export function isTaxedLikeLine(charge: { taxLines?: readonly unknown[] | null }): boolean {
    return charge.taxLines == null;
}

/**
 * @description
 * The tax lines of a charge that is taxed on its own rather than like its line, matched to the
 * charge by `adjustmentSource`.
 *
 * @docsCategory tax
 * @docsPage TaxLineCalculationStrategy
 * @since 4.0.0
 */
export interface ChargeTaxLines {
    adjustmentSource: string;
    taxLines: PricedTaxLine[];
}

/**
 * @description
 * Whether the stored prices of an Order are a preview (`estimate`) or the result that the
 * customer pays (`final`).
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export type OrderPricingStatus = 'estimate' | 'final';

/**
 * @description
 * `surcharge` is the default. A plugin can add its own types.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export type SurchargeType = 'surcharge' | 'rounding' | 'fee' | (string & {});

/**
 * @description
 * One row of the tax summary of an Order: the tax of one rate and tax code, with the base it
 * applies to.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface PricedTaxSummaryEntry {
    description: string;
    taxRate: number;
    taxBase: number;
    taxTotal: number;
    code?: string;
}
