import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import {
    OrderPricingStatus,
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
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
export type OrderPricingReason = 'cart' | 'recalculation' | 'checkout' | 'modification' | 'split';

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
    type: SurchargeType;
    description: string;
    sku: string;
    price: number;
    priceWithTax: number;
    taxLines: SnapshotTaxLine[];
}

/**
 * @description
 * An order-level discount before Vendure's distribution shares it over the lines, in the Channel's
 * price basis. Zero or negative.
 */
export interface OrderLevelDiscount {
    adjustmentSource: string;
    amount: number;
}

export interface OrderPricingProblem {
    orderLineId?: ID;
    message: string;
}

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
     * The order-level discounts as they were before being shared over the lines. When given,
     * Vendure checks that the `DISTRIBUTED_ORDER_PROMOTION` shares of each add up to it (I6).
     */
    orderLevelDiscounts?: OrderLevelDiscount[];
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
}
