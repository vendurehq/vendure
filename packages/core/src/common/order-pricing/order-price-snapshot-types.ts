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
 * A part of the order the strategy couldn't price, or a check that failed (RFC 6.9).
 */
export interface OrderPricingProblem {
    orderLineId?: string | number;
    shippingLineId?: string | number;
    /**
     * A machine-readable reason, such as `ERP_ITEM_REJECTED` or `ROUNDING_LIMIT_EXCEEDED`
     * (RFC 6.9).
     */
    code?: string;
    message: string;
}

/**
 * @description
 * `surcharge` is the default. A plugin can add its own types.
 */
export type SurchargeType = 'surcharge' | 'rounding' | 'fee' | (string & {});

/**
 * @description
 * Who owns a {@link Surcharge}. `intent`: an admin or a plugin added it, through
 * `addSurchargeToOrder` or a modification. Its price is part of what the customer asked for, and
 * the strategy may set only its tax. `pricing`: the {@link OrderPricingStrategy} (or one of its
 * layers) returned it as its own part. Every pricing run replaces all `pricing` surcharges.
 * A row without a value (written before v4) counts as `intent`.
 */
export type SurchargeSource = 'intent' | 'pricing';

export interface SnapshotTaxSummaryEntry {
    description: string;
    taxRate: number;
    taxBase: number;
    taxTotal: number;
    code?: string;
}
