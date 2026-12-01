import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import {
    OrderPricingProblem,
    OrderPricingStatus,
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
    SurchargeSource,
    SurchargeType,
} from '../../common/order-pricing/order-price-snapshot-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Order } from '../../entity/order/order.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';

/**
 * @description
 * Why an order is being priced (RFC OSS-1571, 6.2 and 6.3). A cancellation isn't a reason:
 * core prices it (6.4).
 */
export type OrderPricingReason = 'cart-change' | 'checkout' | 'modification' | 'split' | 'recalculation';

export interface OrderPricingOptions {
    freezePromotions?: boolean;
    recalculateShipping?: boolean;
    recalculateShippingPromotions?: boolean;
    recalculateTax?: boolean;
}

/**
 * @description
 * What the customer asked for. `order` is a working copy: a detached `Order` with its lines,
 * shipping lines, surcharges, promotions and customer. Saving it, or any of its parts, throws.
 */
export interface OrderPricingInput {
    order: Order;
    /**
     * The lines the caller changed. A hint: a step may price only these.
     */
    changedLineIds: ID[];
    /**
     * The caller set the shipping methods. The chosen options are priced even when
     * `options.recalculateShipping` is false (an order modification that keeps shipping).
     */
    shippingSelectionChanged?: boolean;
    /**
     * The lines a modification lowered the quantity of, with their stored values after the
     * cancellation of the removed units (RFC OSS-1571, 6.4). They keep the paid per-unit value
     * through the cancellation's cumulative rounding. A strategy returns them as they are, unless
     * `options.recalculateTax` is set or it prices them differently, for example because the
     * promotions changed.
     */
    keptLines?: OrderLinePriceResult[];
    /**
     * Spike A: `false` when the caller has already set the line prices (`OrderModifier`), so step 1
     * is skipped.
     */
    priceLines?: boolean;
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    /**
     * The promotions that may apply, as loaded by core (active in the channel, without the ones
     * that reached their usage limits).
     */
    promotions: Promotion[];
    /**
     * A stable hash of the intent, used as the request cache key.
     */
    fingerprint: string;
}

export interface OrderLinePriceResult {
    orderLineId: ID;
    linePrice: number;
    linePriceWithTax: number;
    /**
     * Zero or negative, each a line total with its gross amount. Item-level (`PROMOTION`)
     * adjustments and distributed shares.
     */
    adjustments: PricedAdjustment[];
    charges: PricedCharge[];
    /**
     * The tax of the line's prorated value. Their amounts add up to
     * `proratedLinePriceWithTax - proratedLinePrice`.
     */
    taxLines: SnapshotTaxLine[];
    /**
     * For display only. Never read back into a calculation.
     */
    unitPrice: number;
    unitPriceWithTax: number;
    discountedUnitPrice: number;
    discountedUnitPriceWithTax: number;
    proratedUnitPrice: number;
    proratedUnitPriceWithTax: number;
    /**
     * For display: the change of the unit price since the line was added.
     */
    unitPriceChangeSinceAdded?: number;
    unitPriceWithTaxChangeSinceAdded?: number;
}

export interface ShippingLinePriceResult {
    shippingLineId: ID;
    price: number;
    priceWithTax: number;
    discounts: PricedAdjustment[];
    taxLines: SnapshotTaxLine[];
}

export interface SurchargePriceResult {
    /**
     * Set for a surcharge an admin or plugin added. Missing for a part the strategy adds, such
     * as a `rounding` surcharge.
     */
    surchargeId?: ID;
    /**
     * Set by Vendure: `intent` for a surcharge of the order (the strategy may change its tax, never
     * its price), `pricing` for a part the strategy adds. Every run replaces the `pricing` ones.
     */
    source?: SurchargeSource;
    type: SurchargeType;
    description: string;
    sku: string;
    price: number;
    priceWithTax: number;
    taxLines: SnapshotTaxLine[];
}

export type { OrderPricingProblem };

/**
 * @description
 * The parts of a priced order, never the totals. Vendure derives the discounted and prorated
 * values and every order total from them (RFC OSS-1571, 6.2, I3 and I4).
 */
export interface OrderPriceResult {
    lines: OrderLinePriceResult[];
    shippingLines: ShippingLinePriceResult[];
    surcharges: SurchargePriceResult[];
    promotions: Promotion[];
    /**
     * When missing, Vendure groups the tax lines by description, rate and code.
     */
    taxSummary?: SnapshotTaxSummaryEntry[];
    status: OrderPricingStatus;
    meta?: Record<string, any>;
    problems?: OrderPricingProblem[];
}

/**
 * @description
 * Prices an order. Vendure calls it whenever the order needs pricing, then works out the totals,
 * checks the invariants and stores the snapshot (RFC OSS-1571, 6.2).
 *
 * :::info
 *
 * This is configured via the `orderOptions.orderPricingStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingStrategy extends InjectableStrategy {
    priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult>;

    /**
     * @description
     * Optional. Prices a cancellation of a placed order (RFC OSS-1571, 6.4), for tax caps, a
     * maximum tax per document, refunds priced by a tax engine or an ERP's credit memo. It gets the
     * stored snapshot (`previous`) and the cancelled units, and returns the remaining order's
     * parts. Vendure stores the difference as each cancellation's value, after the invariants and
     * the guard that a cancellation can't raise a total (`CancellationWouldIncreaseTotalError`).
     *
     * Without it, Vendure keeps the paid per-unit value with cumulative rounding and calls nothing
     * external. A thrown error leaves the order untouched.
     *
     * `order` is a working copy with the quantities before the cancellation.
     */
    priceCancellation?(
        ctx: RequestContext,
        order: Order,
        cancelledLines: Array<{ orderLineId: ID; quantity: number }>,
        previous: OrderPriceResult,
    ): Promise<OrderPriceResult>;

    /**
     * @description
     * Optional. Runs after a cart run's snapshot is stored, inside the same transaction, for items
     * the strategy adds or removes itself, such as an ERP's free goods (SAP's TANN items) (RFC
     * OSS-1571, 6.2). `order` is the stored Order with its lines.
     *
     * It returns the changes to the intent, and Vendure applies them and prices the Order once
     * more. Vendure calls the hook again after that run, and logs a warning when it still wants
     * changes: at most one extra run per mutation.
     *
     * A line added here has a `pricingKey`, which is unique per Order. Adding a key that's there
     * already sets that line's quantity, so two concurrent requests can't add the same line twice.
     * The strategy decides what a customer's removal means (for example, a refused gift that
     * stays removed); it can keep that in `meta`.
     *
     * Spike B (OSS-1606): the RFC has the hook change the intent through `OrderService`. Returning
     * the changes lets Vendure own the writes, the dedupe and the extra run.
     */
    afterPricing?(
        ctx: RequestContext,
        order: Order,
        result: OrderPriceResult,
    ): Promise<OrderPricingIntentChanges | undefined>;
}

/**
 * @description
 * Changes to an Order's lines that {@link OrderPricingStrategy}`.afterPricing` asks for.
 *
 * @since 4.0.0
 */
export interface OrderPricingIntentChanges {
    /** Lines to add, or, when a line with the key exists, to set the quantity of. */
    addLines?: Array<{ productVariantId: ID; quantity: number; pricingKey: string }>;
    /** Lines to remove, by `pricingKey`. Only lines the strategy owns can be removed. */
    removeLines?: string[];
}
