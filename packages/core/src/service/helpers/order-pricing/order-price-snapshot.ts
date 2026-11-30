import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { InternalServerError } from '../../../common/error/errors';
import {
    OrderPricingStatus,
    PricedAdjustment,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
} from '../../../common/order-pricing/order-price-snapshot-types';
import { idsAreEqual } from '../../../common/utils';
import {
    OrderLinePriceResult,
    OrderPriceResult,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';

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
 * The stored prices of an order (RFC OSS-1571, 6.1). Vendure derives it from an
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
    promotions: Promotion[];
    /**
     * The amount of each order-level discount before it was shared over the lines, in the
     * channel's price basis. Used for I6.
     */
    orderLevelDiscounts?: Array<{ adjustmentSource: string; amount: number }>;
    /**
     * Lines with fewer units than were placed. Spike A: I6 skips the discounts they share.
     */
    reducedLineIds?: ID[];
}

export interface OrderPricingViolation {
    invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7';
    part: string;
    message: string;
}

/**
 * @description
 * Thrown when a snapshot breaks an invariant (RFC OSS-1571, 6.9, case 1). Nothing is stored.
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
const sumTax = (taxLines: SnapshotTaxLine[] | undefined) => sum((taxLines ?? []).map(t => t.amount));

export function assembleOrderPriceSnapshot(
    result: OrderPriceResult & Pick<OrderPriceSnapshot, 'orderLevelDiscounts' | 'reducedLineIds'>,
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
        promotions: result.promotions,
        orderLevelDiscounts: result.orderLevelDiscounts,
        reducedLineIds: result.reducedLineIds,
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
 * Checks the invariants I1 to I7 (RFC OSS-1571, 6.1). Returns the violations; an empty list means
 * the snapshot can be stored.
 */
export function validateOrderPriceSnapshot(snapshot: OrderPriceSnapshot): OrderPricingViolation[] {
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
    // I6. A line with fewer units than were placed holds only its remaining units' share: since
    // #5127 the share of the cancelled units sits with them. v4 stores that on the CancellationLine
    // (RFC 6.4, spike A step 7). Until then, a discount shared with such a line isn't checked.
    const reducedLines = new Set((snapshot.reducedLineIds ?? []).map(id => String(id)));
    for (const discount of snapshot.orderLevelDiscounts ?? []) {
        const holders = snapshot.lines.filter(l =>
            l.adjustments.some(a => a.adjustmentSource === discount.adjustmentSource),
        );
        if (holders.some(l => reducedLines.has(String(l.orderLineId)))) {
            continue;
        }
        const shares = snapshot.lines.flatMap(l =>
            l.adjustments.filter(
                a =>
                    a.adjustmentSource === discount.adjustmentSource &&
                    a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
            ),
        );
        const net = sum(shares.map(a => a.amount));
        const gross = sum(shares.map(a => a.amountWithTax));
        if (net !== discount.amount && gross !== discount.amount) {
            fail('I6', discount.adjustmentSource, `shares ${net}/${gross} != discount ${discount.amount}`);
        }
    }
    if (snapshot.totalWithTax < 0) {
        fail('I7', 'Order', `totalWithTax is negative (${snapshot.totalWithTax})`);
    }
    return violations;
}

/**
 * @description
 * Writes a validated snapshot to the persisted Order and its parts, matched by ID. Returns the
 * IDs of parts that exist on only one side.
 */
export function writeSnapshotToOrder(order: Order, snapshot: OrderPriceSnapshot): string[] {
    const unmatched: string[] = [];
    const find = <T extends { id: ID }>(items: T[] | undefined, id: ID | undefined) =>
        id == null ? undefined : (items ?? []).find(item => idsAreEqual(item.id, id));
    for (const ls of snapshot.lines) {
        const line = find(order.lines, ls.orderLineId);
        if (!line) {
            unmatched.push(`OrderLine:${String(ls.orderLineId)}`);
            continue;
        }
        line.snapshotLinePrice = ls.linePrice;
        line.snapshotLinePriceWithTax = ls.linePriceWithTax;
        line.snapshotDiscountedLinePrice = ls.discountedLinePrice;
        line.snapshotDiscountedLinePriceWithTax = ls.discountedLinePriceWithTax;
        line.snapshotProratedLinePrice = ls.proratedLinePrice;
        line.snapshotProratedLinePriceWithTax = ls.proratedLinePriceWithTax;
        line.snapshotUnitPrice = ls.unitPrice;
        line.snapshotUnitPriceWithTax = ls.unitPriceWithTax;
        line.snapshotDiscountedUnitPrice = ls.discountedUnitPrice;
        line.snapshotDiscountedUnitPriceWithTax = ls.discountedUnitPriceWithTax;
        line.snapshotProratedUnitPrice = ls.proratedUnitPrice;
        line.snapshotProratedUnitPriceWithTax = ls.proratedUnitPriceWithTax;
        line.snapshotAdjustments = ls.adjustments;
        line.charges = ls.charges;
        line.snapshotTaxLines = ls.taxLines;
    }
    for (const ss of snapshot.shippingLines) {
        const shippingLine = find(order.shippingLines, ss.shippingLineId);
        if (!shippingLine) {
            unmatched.push(`ShippingLine:${String(ss.shippingLineId)}`);
            continue;
        }
        shippingLine.snapshotPrice = ss.price;
        shippingLine.snapshotPriceWithTax = ss.priceWithTax;
        shippingLine.snapshotDiscountedPrice = ss.discountedPrice;
        shippingLine.snapshotDiscountedPriceWithTax = ss.discountedPriceWithTax;
        shippingLine.snapshotAdjustments = ss.discounts;
        shippingLine.charges = [];
        shippingLine.snapshotTaxLines = ss.taxLines;
    }
    for (const sur of snapshot.surcharges) {
        const surcharge = find(order.surcharges, sur.surchargeId);
        if (!surcharge) {
            unmatched.push(`Surcharge:${String(sur.surchargeId ?? sur.sku)}`);
            continue;
        }
        surcharge.type = sur.type;
        surcharge.snapshotPrice = sur.price;
        surcharge.snapshotPriceWithTax = sur.priceWithTax;
        surcharge.snapshotTaxLines = sur.taxLines;
    }
    order.snapshotSubTotal = snapshot.subTotal;
    order.snapshotSubTotalWithTax = snapshot.subTotalWithTax;
    order.surchargeTotal = snapshot.surchargeTotal;
    order.surchargeTotalWithTax = snapshot.surchargeTotalWithTax;
    order.snapshotShipping = snapshot.shipping;
    order.snapshotShippingWithTax = snapshot.shippingWithTax;
    order.snapshotTotal = snapshot.total;
    order.snapshotTotalWithTax = snapshot.totalWithTax;
    order.pricingStatus = snapshot.status;
    order.pricingMeta = snapshot.meta ?? null;
    order.snapshotTaxSummary = snapshot.taxSummary;
    return unmatched;
}
