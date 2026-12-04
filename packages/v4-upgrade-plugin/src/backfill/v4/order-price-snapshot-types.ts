// Ported from @vendure/core 4.0 at 97512857e: packages/core/src/common/order-pricing/order-price-snapshot-types.ts.
// Only the imports changed. Keep it in step with the v4 file, so the pre-backfill writes the
// values the v4 migration would (Linear OSS-1836).
import { AdjustmentType } from '@vendure/common/lib/generated-types';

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
 */
export interface SnapshotTaxLine extends TaxRateLine {
    amount: number;
    taxBase?: number;
}

/**
 * @description
 * Money off a part of the order, as a line total. `amount` and `amountWithTax` are zero or
 * negative.
 */
export interface PricedAdjustment {
    adjustmentSource: string;
    type: AdjustmentType;
    description: string;
    amount: number;
    amountWithTax: number;
    data?: any;
}

/**
 * @description
 * A positive amount on a line that isn't part of its price, such as a deposit or an eco fee.
 * Stored alongside `linePrice`, not inside it.
 */
export interface PricedCharge {
    adjustmentSource: string;
    description: string;
    amount: number;
    amountWithTax: number;
    taxLines?: SnapshotTaxLine[];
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
    taxLines: SnapshotTaxLine[];
}

export type OrderPricingStatus = 'estimate' | 'final';

/**
 * @description
 * `surcharge` is the default. A plugin can add its own types.
 */
export type SurchargeType = 'surcharge' | 'rounding' | 'fee' | (string & {});

export interface SnapshotTaxSummaryEntry {
    description: string;
    taxRate: number;
    taxBase: number;
    taxTotal: number;
    code?: string;
}
