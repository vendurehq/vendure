// The v4 order pricing types that the backfill arithmetic needs, ported from @vendure/core 4.0
// (config/order/order-pricing-strategy.ts, service/helpers/order-pricing/order-cancellation.ts and
// common/order-pricing/rounding-part-limit.ts). On 3.x, `promotions` is never read by the backfill.
import { ID } from '@vendure/common/lib/shared-types';

import {
    OrderPricingStatus,
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
    SurchargeType,
} from './order-price-snapshot-types';

/**
 * Where a surcharge comes from: `INTENT` (kept by every pricing run) or `PRICING` (made by the
 * strategy). v4 adds the enum to the GraphQL schema.
 */
export enum SurchargeSource {
    INTENT = 'INTENT',
    PRICING = 'PRICING',
}

/** On 3.x the backfill never reads the promotions of a result. */
type Promotion = unknown;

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
     * The tax of the line's prorated value, without the tax of a charge that has its own tax
     * lines. Their amounts and those of the charges' tax lines add up to
     * `proratedLinePriceWithTax - proratedLinePrice`.
     */
    taxLines: SnapshotTaxLine[];
    /**
     * For display only. Never read back into a calculation. The prorated unit prices include the
     * line's charges, as `proratedLinePrice` does; the unit and discounted unit prices don't.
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
     * The ID of a surcharge of `order`, which an admin or plugin added. A surcharge that isn't
     * saved yet has a temporary ID in the working copy. Missing for a part the strategy adds,
     * such as a `rounding` surcharge.
     */
    surchargeId?: ID;
    /**
     * Who owns the surcharge. Vendure sets it on the result: `INTENT` for a surcharge of `order`,
     * `PRICING` for a part the strategy adds. A strategy may change the tax of an `INTENT`
     * surcharge, never its price. Each run replaces the values of the `PRICING` surcharges, so a
     * strategy returns its parts on every run. They keep their IDs while it returns as many.
     */
    source?: SurchargeSource;
    type: SurchargeType;
    description: string;
    sku: string;
    price: number;
    priceWithTax: number;
    taxLines: SnapshotTaxLine[];
}

/**
 * @description
 * An order-level discount and the total of its shares over the lines. Zero or negative. Vendure
 * checks that the `DISTRIBUTED_ORDER_PROMOTION` adjustments of the lines add up to `amount`,
 * counting each in net, in gross, or in its line's price basis (where a share was converted from
 * the Channel's price basis to the line's). In the result of `priceCancellation`, `amount` is the
 * discount left on the lines after the cancellation, without the shares of the cancelled units.
 */
export interface OrderLevelDiscount {
    adjustmentSource: string;
    amount: number;
}

/**
 * @description
 * The codes of the pricing problems that Vendure reports itself. A strategy may use its own codes
 * too, such as `ERP_ITEM_REJECTED`.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export const OrderPricingProblemCode = {
    /** The strategy failed, and the prices are an estimate. See {@link EstimateOnErrorLayer}. */
    PRICING_UNAVAILABLE: 'PRICING_UNAVAILABLE',
    /** The `rounding` surcharges add up to more than `orderOptions.roundingPartLimit`. */
    ROUNDING_LIMIT_EXCEEDED: 'ROUNDING_LIMIT_EXCEEDED',
    /** The chosen ShippingMethod of a shipping line is not eligible for the Order. */
    SHIPPING_METHOD_INELIGIBLE: 'SHIPPING_METHOD_INELIGIBLE',
    /** The chosen shipping option of a shipping line is no longer offered. */
    SHIPPING_OPTION_UNAVAILABLE: 'SHIPPING_OPTION_UNAVAILABLE',
    /**
     * A line that `afterPricing` added has fewer units than the strategy asked for, because of the
     * saleable stock or the order limits. The prices stay final, and the message is shown in the
     * Shop API.
     */
    LINE_QUANTITY_LIMITED: 'LINE_QUANTITY_LIMITED',
} as const;

/**
 * @description
 * A part of the Order that a pricing run couldn't price, or a check of its result that failed.
 * The problems of the last run are stored on `Order.pricingProblems`.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface OrderPricingProblem {
    /**
     * Set when the problem is with one OrderLine.
     */
    orderLineId?: ID;
    /**
     * Set when a chosen shipping option could not be priced.
     */
    shippingLineId?: ID;
    /**
     * A machine-readable reason, such as one of {@link OrderPricingProblemCode}.
     */
    code: string;
    /**
     * A description of the problem for people. It is returned by the Shop API as well as the Admin
     * API, so it is shown to the customer: don't include internal details, such as an external
     * system's error text.
     */
    message: string;
}

/**
 * @description
 * The parts of a priced order, never the totals. Vendure derives the discounted and prorated
 * values and every order total from them.
 */
export interface OrderPriceResult {
    lines: OrderLinePriceResult[];
    shippingLines: ShippingLinePriceResult[];
    surcharges: SurchargePriceResult[];
    promotions: Promotion[];
    /**
     * The order-level discounts. When given, Vendure checks that the shares of each add up to it.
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
 * A line that {@link OrderPricingStrategy}.afterPricing wants on the order. The strategy owns the
 * line: its `pricingKey` is unique within the order, and the strategy gives the line its price
 * on each run, for example 0 for a free gift.
 *
 * @docsCategory orders
 * @since 4.0.0
 */

export interface CancellationValue {
    orderLineId: ID;
    quantity: number;
    linePrice: number;
    linePriceWithTax: number;
    adjustments: PricedAdjustment[];
    charges: PricedCharge[];
    taxLines: SnapshotTaxLine[];
    price: number;
    priceWithTax: number;
}

function isCountedRoundingPart(surcharge: Pick<SurchargePriceResult, 'type' | 'source'>): boolean {
    return surcharge.type === 'rounding' && surcharge.source === SurchargeSource.PRICING;
}

/**
 * The number of tax lines of the priced parts: the lines and their charges, the shipping lines,
 * and the surcharges, except the strategy's own `rounding` parts.
 */
export function countTaxLines(
    snapshot: Pick<
        {
            lines: OrderLinePriceResult[];
            shippingLines: ShippingLinePriceResult[];
            surcharges: SurchargePriceResult[];
        },
        'lines' | 'shippingLines' | 'surcharges'
    >,
): number {
    return (
        snapshot.lines.reduce(
            (n, line) =>
                n +
                line.taxLines.length +
                (line.charges ?? []).reduce((c, charge) => c + (charge.taxLines?.length ?? 0), 0),
            0,
        ) +
        snapshot.shippingLines.reduce((n, line) => n + line.taxLines.length, 0) +
        snapshot.surcharges
            .filter(surcharge => !isCountedRoundingPart(surcharge))
            .reduce((n, surcharge) => n + surcharge.taxLines.length, 0)
    );
}
