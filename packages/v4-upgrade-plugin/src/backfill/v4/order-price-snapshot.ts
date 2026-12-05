// Ported from @vendure/core 4.0 at 97512857e: packages/core/src/service/helpers/order-
// pricing/order-price-snapshot.ts (assembling and validating a snapshot only). The imports changed,
// and `promotions` is untyped, as 3.x has no v4 entities. Keep it in step with the v4 file, so the
// pre-backfill writes the values the v4 migration would (Linear OSS-1836).
import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { InternalServerError } from '@vendure/core';
import {
    OrderPricingStatus,
    PricedAdjustment,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
} from './order-price-snapshot-types';
import {
    OrderLevelDiscount,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingProblem,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from './order-pricing-types';
import { sumTaxAmounts } from './tax-utils';

export interface OrderLineSnapshot extends OrderLinePriceResult {
    discountedLinePrice: number;
    discountedLinePriceWithTax: number;
    proratedLinePrice: number;
    proratedLinePriceWithTax: number;
}

export interface ShippingLineSnapshot extends ShippingLinePriceResult {
    discountedPrice: number;
    discountedPriceWithTax: number;
}

/**
 * @description
 * The stored prices of an order. Vendure derives it from an
 * {@link OrderPriceResult}: the strategy returns the parts, Vendure adds them up.
 */
export interface OrderPriceSnapshot {
    lines: OrderLineSnapshot[];
    shippingLines: ShippingLineSnapshot[];
    surcharges: SurchargePriceResult[];
    subTotal: number;
    subTotalWithTax: number;
    surchargeTotal: number;
    surchargeTotalWithTax: number;
    shipping: number;
    shippingWithTax: number;
    total: number;
    totalWithTax: number;
    taxSummary: SnapshotTaxSummaryEntry[];
    status: OrderPricingStatus;
    meta?: Record<string, any>;
    problems?: OrderPricingProblem[];
    promotions: unknown[];
    /**
     * The amount of each order-level discount before it was shared over the lines, in the
     * channel's price basis. Used for I6.
     */
    orderLevelDiscounts?: OrderLevelDiscount[];
    /**
     * Lines whose list price includes tax. I6 counts each share in its line's price basis.
     */
    grossPricedLineIds?: ID[];
}

export interface OrderPricingViolation {
    invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7' | 'intent-surcharge';
    part: string;
    message: string;
}

/**
 * @description
 * Thrown when a snapshot breaks an invariant. Nothing is stored.
 */
export class OrderPricingValidationError extends InternalServerError {
    constructor(public readonly violations: OrderPricingViolation[]) {
        super(
            `The order pricing result breaks ${violations.length} invariant(s): ` +
                violations
                    .slice(0, 5)
                    .map(v => `${v.invariant} ${v.part}: ${v.message}`)
                    .join('; '),
        );
    }
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const sumTax = (taxLines: SnapshotTaxLine[] | undefined) => sumTaxAmounts(taxLines ?? []);

export function assembleOrderPriceSnapshot(
    result: OrderPriceResult,
    order?: { grossPricedLineIds?: ID[] },
): OrderPriceSnapshot {
    const lines: OrderLineSnapshot[] = result.lines.map(line => {
        const promotion = line.adjustments.filter(a => a.type === AdjustmentType.PROMOTION);
        const other = line.adjustments.filter(a => a.type !== AdjustmentType.PROMOTION);
        const discountedLinePrice = line.linePrice + sum(promotion.map(a => a.amount));
        const discountedLinePriceWithTax = line.linePriceWithTax + sum(promotion.map(a => a.amountWithTax));
        return {
            ...line,
            discountedLinePrice,
            discountedLinePriceWithTax,
            proratedLinePrice:
                discountedLinePrice + sum(other.map(a => a.amount)) + sum(line.charges.map(c => c.amount)),
            proratedLinePriceWithTax:
                discountedLinePriceWithTax +
                sum(other.map(a => a.amountWithTax)) +
                sum(line.charges.map(c => c.amountWithTax)),
        };
    });
    const shippingLines: ShippingLineSnapshot[] = result.shippingLines.map(shippingLine => ({
        ...shippingLine,
        discountedPrice: shippingLine.price + sum(shippingLine.discounts.map(a => a.amount)),
        discountedPriceWithTax:
            shippingLine.priceWithTax + sum(shippingLine.discounts.map(a => a.amountWithTax)),
    }));
    const subTotal = sum(lines.map(l => l.proratedLinePrice));
    const subTotalWithTax = sum(lines.map(l => l.proratedLinePriceWithTax));
    const surchargeTotal = sum(result.surcharges.map(s => s.price));
    const surchargeTotalWithTax = sum(result.surcharges.map(s => s.priceWithTax));
    const shipping = sum(shippingLines.map(s => s.discountedPrice));
    const shippingWithTax = sum(shippingLines.map(s => s.discountedPriceWithTax));
    const snapshot: OrderPriceSnapshot = {
        lines,
        shippingLines,
        surcharges: result.surcharges,
        subTotal,
        subTotalWithTax,
        surchargeTotal,
        surchargeTotalWithTax,
        shipping,
        shippingWithTax,
        total: subTotal + surchargeTotal + shipping,
        totalWithTax: subTotalWithTax + surchargeTotalWithTax + shippingWithTax,
        taxSummary: [],
        status: result.status,
        meta: result.meta,
        problems: result.problems,
        promotions: result.promotions,
        orderLevelDiscounts: result.orderLevelDiscounts,
        grossPricedLineIds: order?.grossPricedLineIds,
    };
    snapshot.taxSummary = result.taxSummary ?? groupTaxSummary(snapshot);
    return snapshot;
}

/**
 * Groups the tax lines of every part by description, rate and code. The base of a row is the net
 * value of the parts that carry that tax line.
 */
export function groupTaxSummary(
    snapshot: Pick<OrderPriceSnapshot, 'lines' | 'shippingLines' | 'surcharges'>,
) {
    const rows = new Map<string, SnapshotTaxSummaryEntry>();
    const add = (taxLines: SnapshotTaxLine[], base: number) => {
        for (const taxLine of taxLines) {
            const key = `${taxLine.description}:${taxLine.taxRate}:${taxLine.code ?? ''}`;
            const row = rows.get(key);
            if (row) {
                row.taxBase += base;
                row.taxTotal += taxLine.amount;
            } else {
                rows.set(key, {
                    description: taxLine.description,
                    taxRate: taxLine.taxRate,
                    taxBase: base,
                    taxTotal: taxLine.amount,
                    ...(taxLine.code != null ? { code: taxLine.code } : {}),
                });
            }
        }
    };
    for (const line of snapshot.lines) {
        add(line.taxLines, line.proratedLinePrice);
        for (const charge of line.charges) {
            add(charge.taxLines ?? [], charge.amount);
        }
    }
    for (const shippingLine of snapshot.shippingLines) {
        add(shippingLine.taxLines, shippingLine.discountedPrice);
    }
    for (const surcharge of snapshot.surcharges) {
        add(surcharge.taxLines, surcharge.price);
    }
    return [...rows.values()];
}

/**
 * @description
 * Checks the invariants I1 to I7. Returns the violations; an empty list means
 * the snapshot can be stored.
 */
/**
 * A cancellation that a snapshot was priced for: the snapshot before it, and the adjustments that
 * the cancelled units of each line take with them (stored on the CancellationLine).
 */
export interface SnapshotCancellation {
    previous: OrderPriceSnapshot;
    cancelledLines: Array<{ orderLineId: ID; adjustments: PricedAdjustment[] }>;
}

export function validateOrderPriceSnapshot(
    snapshot: OrderPriceSnapshot,
    cancellation?: SnapshotCancellation,
): OrderPricingViolation[] {
    const violations: OrderPricingViolation[] = [];
    const fail = (invariant: OrderPricingViolation['invariant'], part: string, message: string) =>
        violations.push({ invariant, part, message });
    const int = (part: string, field: string, value: unknown) => {
        if (!Number.isSafeInteger(value)) {
            fail('I1', part, `${field} is ${String(value)}`);
        }
    };
    const adjustmentChecks = (part: string, adjustments: PricedAdjustment[]) => {
        adjustments.forEach((a, i) => {
            int(part, `adjustments[${i}].amount`, a.amount);
            int(part, `adjustments[${i}].amountWithTax`, a.amountWithTax);
            if (a.amount > 0 || a.amountWithTax > 0) {
                fail(
                    'I3',
                    part,
                    `adjustment ${a.adjustmentSource} is positive (${a.amount}/${a.amountWithTax})`,
                );
            }
        });
    };
    const taxChecks = (part: string, net: number, gross: number, taxLines: SnapshotTaxLine[]) => {
        taxLines.forEach((t, i) => int(part, `taxLines[${i}].amount`, t.amount));
        if (gross - net !== sumTax(taxLines)) {
            fail('I2', part, `gross ${gross} - net ${net} != tax lines ${sumTax(taxLines)}`);
        }
    };

    for (const line of snapshot.lines) {
        const part = `OrderLine:${String(line.orderLineId)}`;
        for (const field of [
            'linePrice',
            'linePriceWithTax',
            'discountedLinePrice',
            'discountedLinePriceWithTax',
            'proratedLinePrice',
            'proratedLinePriceWithTax',
            'unitPrice',
            'unitPriceWithTax',
            'discountedUnitPrice',
            'discountedUnitPriceWithTax',
            'proratedUnitPrice',
            'proratedUnitPriceWithTax',
        ] as const) {
            int(part, field, line[field]);
        }
        adjustmentChecks(part, line.adjustments);
        line.charges.forEach((c, i) => {
            int(part, `charges[${i}].amount`, c.amount);
            int(part, `charges[${i}].amountWithTax`, c.amountWithTax);
        });
        const chargeTaxLines = line.charges.flatMap(c => c.taxLines ?? []);
        taxChecks(part, line.proratedLinePrice, line.proratedLinePriceWithTax, [
            ...line.taxLines,
            ...chargeTaxLines,
        ]);
        if (line.proratedLinePrice < 0 || line.proratedLinePriceWithTax < 0) {
            fail(
                'I7',
                part,
                `prorated value is negative (${line.proratedLinePrice}/${line.proratedLinePriceWithTax})`,
            );
        }
    }
    for (const shippingLine of snapshot.shippingLines) {
        const part = `ShippingLine:${String(shippingLine.shippingLineId)}`;
        for (const field of ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax'] as const) {
            int(part, field, shippingLine[field]);
        }
        adjustmentChecks(part, shippingLine.discounts);
        taxChecks(
            part,
            shippingLine.discountedPrice,
            shippingLine.discountedPriceWithTax,
            shippingLine.taxLines,
        );
    }
    for (const surcharge of snapshot.surcharges) {
        const part = `Surcharge:${String(surcharge.surchargeId ?? surcharge.sku)}`;
        int(part, 'price', surcharge.price);
        int(part, 'priceWithTax', surcharge.priceWithTax);
        taxChecks(part, surcharge.price, surcharge.priceWithTax, surcharge.taxLines);
    }
    // I4 holds by construction (assembleOrderPriceSnapshot); the check guards a hand-built snapshot.
    const expectedTotal = snapshot.subTotal + snapshot.surchargeTotal + snapshot.shipping;
    if (snapshot.total !== expectedTotal) {
        fail('I4', 'Order', `total ${snapshot.total} != ${expectedTotal}`);
    }
    for (const field of [
        'subTotal',
        'subTotalWithTax',
        'surchargeTotal',
        'surchargeTotalWithTax',
        'shipping',
        'shippingWithTax',
        'total',
        'totalWithTax',
    ] as const) {
        int('Order', field, snapshot[field]);
    }
    const summaryTax = sum(snapshot.taxSummary.map(row => row.taxTotal));
    if (summaryTax !== snapshot.totalWithTax - snapshot.total) {
        fail(
            'I5',
            'Order',
            `tax summary ${summaryTax} != totalWithTax - total ${snapshot.totalWithTax - snapshot.total}`,
        );
    }
    // I6. The stored shares of each order-level discount add up to the amount reported for it, in
    // the Channel's or the lines' price basis. That catches a share stored in the wrong basis or
    // lost on the way to storage. It doesn't check how much of the promotion's amount was placed:
    // a line takes at most its prorated price, so the placed amount can be less, and the unit
    // tests of the step cover that rule.
    // A line with fewer units than were placed holds only its remaining units' share; the share of
    // the cancelled units sits with them. So the reported amount is what the lines hold: a pricing
    // run reports the shares it placed, and a cancellation's result reports the discount left on
    // the remaining lines.
    const grossLines = new Set((snapshot.grossPricedLineIds ?? []).map(id => String(id)));
    for (const discount of snapshot.orderLevelDiscounts ?? []) {
        const shares = snapshot.lines.flatMap(l =>
            l.adjustments
                .filter(
                    a =>
                        a.adjustmentSource === discount.adjustmentSource &&
                        a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                )
                .map(a => ({ ...a, grossPriced: grossLines.has(String(l.orderLineId)) })),
        );
        const net = sum(shares.map(a => a.amount));
        const gross = sum(shares.map(a => a.amountWithTax));
        // A share converted to its line's price basis counts in that basis.
        const inLineBasis = sum(shares.map(a => (a.grossPriced ? a.amountWithTax : a.amount)));
        if (net !== discount.amount && gross !== discount.amount && inLineBasis !== discount.amount) {
            fail(
                'I6',
                discount.adjustmentSource,
                `shares ${net}/${gross}/${inLineBasis} != discount ${discount.amount}`,
            );
        }
    }
    if (cancellation) {
        checkCancelledShares(snapshot, cancellation, fail);
    }
    if (snapshot.totalWithTax < 0) {
        fail('I7', 'Order', `totalWithTax is negative (${snapshot.totalWithTax})`);
    }
    return violations;
}

/**
 * I6 for a cancellation: the shares of each order-level discount on the remaining lines, plus the
 * shares that the cancelled units take with them, add up to the shares before the cancellation,
 * net and gross. The shares of the cancelled units are what the cancelled lines lost, so this
 * catches a share that a cancellation's result changes on a line without cancelled units, or
 * adds for a discount that the order didn't have.
 */
function checkCancelledShares(
    snapshot: OrderPriceSnapshot,
    cancellation: SnapshotCancellation,
    fail: (invariant: OrderPricingViolation['invariant'], part: string, message: string) => void,
) {
    const sharesOf = (lines: Array<{ adjustments: PricedAdjustment[] }>, source: string) => {
        const shares = lines.flatMap(l =>
            l.adjustments.filter(
                a => a.adjustmentSource === source && a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            ),
        );
        return { net: sum(shares.map(a => a.amount)), gross: sum(shares.map(a => a.amountWithTax)) };
    };
    const sources = new Set(
        [...cancellation.previous.lines, ...snapshot.lines].flatMap(l =>
            l.adjustments
                .filter(a => a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION)
                .map(a => a.adjustmentSource),
        ),
    );
    for (const source of sources) {
        const before = sharesOf(cancellation.previous.lines, source);
        const remaining = sharesOf(snapshot.lines, source);
        const cancelled = sharesOf(cancellation.cancelledLines, source);
        if (
            remaining.net + cancelled.net !== before.net ||
            remaining.gross + cancelled.gross !== before.gross
        ) {
            fail(
                'I6',
                source,
                `remaining shares ${remaining.net}/${remaining.gross} + cancelled shares ` +
                    `${cancelled.net}/${cancelled.gross} != shares before ${before.net}/${before.gross}`,
            );
        }
    }
}

/**
 * Finds a part by its ID. A part without an ID (one of a mock Order, or one not saved yet) is
 * matched by its position, and only to a part which has no ID either.
 */
