import type { V4UpgradeDecisions } from '@vendure/common/lib/upgrade-steps';
import type { OrderPricingBackfillOptions } from '@vendure/core/upgrade';

import type { Finding } from '../preflight.js';
import type { UpgradePreviewOutput } from '../preview/upgrade-preview.schema.js';

/**
 * The codes of the findings that `vendure migrate upgrade rehearse` adds to those of the other
 * phases. They are stable: a script or an agent may match on them. Add codes, never change or
 * reuse one.
 */
export const REHEARSE_CODES = {
    /** The order pricing backfill could not be estimated, so only its measured time is reported. */
    estimateUnavailable: 'estimate-unavailable',
    /** The copy had been upgraded already, so nothing ran on it but the checks of verify. */
    alreadyUpgraded: 'already-upgraded',
} as const;

export function estimateUnavailable(message: string): Finding {
    return {
        code: REHEARSE_CODES.estimateUnavailable,
        severity: 'warning',
        message: `The order pricing backfill could not be estimated: ${message} The time of the backfill itself is measured.`,
    };
}

export function alreadyUpgraded(): Finding {
    return {
        code: REHEARSE_CODES.alreadyUpgraded,
        severity: 'info',
        message:
            'The copy had been upgraded already, so nothing ran on it, and the order pricing backfill has no ' +
            'time. Restore a copy of the v3 database to rehearse the upgrade.',
    };
}

/**
 * The options that the generated order pricing backfill migration gets from the decisions file, for
 * the estimate: the same as `getOrderPricingBackfillTemplate()` of `@vendure/core` writes. A
 * change that someone made to the generated file by hand is not known here. A database from before
 * Vendure 3.8 never ran its rescale of the order lines, so `v38RescaleRan` is `false` there.
 */
export function backfillOptions(
    decisions: V4UpgradeDecisions,
    orderPricing: UpgradePreviewOutput['previews']['orderPricing'] | undefined,
): OrderPricingBackfillOptions {
    const v38RescaleRan =
        decisions.v38RescaleRan ?? (orderPricing && !orderPricing.v38.ran ? false : undefined);
    return {
        ...(v38RescaleRan === undefined ? {} : { v38RescaleRan }),
        ...(decisions.importedOrders === 'none' ? { isImportedOrder: () => false } : {}),
    };
}

/** A time and the orders it was for, as seconds for the orders and for 1,000 of them. */
export function timed(
    seconds: number,
    orders: number,
): { seconds: number; secondsPer1000Orders: number | null } {
    return {
        seconds: round(seconds),
        secondsPer1000Orders: orders > 0 ? round((seconds / orders) * 1000) : null,
    };
}

export function round(value: number): number {
    return Math.round(value * 1000) / 1000;
}
