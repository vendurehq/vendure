import { AdjustmentType } from '@vendure/common/lib/generated-types';

/**
 * @description
 * A tax line as stored in the price snapshot of an Order. `amount` is required and
 * authoritative. `taxRate` is the nominal rate, for display.
 */
export interface SnapshotTaxLine {
    description: string;
    taxRate: number;
    amount: number;
    taxBase?: number;
    code?: string;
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

/**
 * @description
 * Who owns a Surcharge. `intent` is a surcharge that an admin or a plugin added: the
 * {@link OrderPricingStrategy} may change its tax, never its price. `pricing` is a part that the
 * strategy returns, such as a rounding difference: every pricing run replaces these.
 */
export type SurchargeSource = 'intent' | 'pricing';

export interface SnapshotTaxSummaryEntry {
    description: string;
    taxRate: number;
    taxBase: number;
    taxTotal: number;
    code?: string;
}
