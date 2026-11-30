import { AdjustmentType } from '@vendure/common/lib/generated-types';

/**
 * @description
 * A tax line as stored in the v4 price snapshot (RFC OSS-1571, 6.1). `amount` is required and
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
