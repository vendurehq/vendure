import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { InternalServerError } from '../../../common/error/errors';
import {
    OrderPricingProblem,
    OrderPricingStatus,
    PricedAdjustment,
    SnapshotTaxLine,
    SnapshotTaxSummaryEntry,
} from '../../../common/order-pricing/order-price-snapshot-types';
import { roundMoney } from '../../../common/round-money';
import { idsAreEqual } from '../../../common/utils';
import {
    OrderLinePriceResult,
    OrderPriceResult,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from '../../../config/order/order-pricing-strategy';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import type { Surcharge } from '../../../entity/surcharge/surcharge.entity';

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
    problems?: OrderPricingProblem[];
    promotions: Promotion[];
    /**
     * The amount of each order-level discount before it was shared over the lines, in the
     * channel's price basis. Used for I6.
     */
    orderLevelDiscounts?: Array<{ adjustmentSource: string; amount: number }>;
}

export interface OrderPricingViolation {
    invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7' | 'intent-surcharge';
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
    result: OrderPriceResult & Pick<OrderPriceSnapshot, 'orderLevelDiscounts'>,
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
    // I6. Every stored adjustment is a total for the line's current quantity: a cancellation moves
    // the cancelled units' share to their CancellationLine (RFC 6.4), so the shares on the lines add
    // up to the discount.
    for (const discount of snapshot.orderLevelDiscounts ?? []) {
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
 * Copies the pricing inputs that the pipeline updates on the working copy back to the persisted
 * Order: the line list prices (step 1), the tax rates of the lines, the shipping methods and
 * options (step 4), the tax target and the currency. Shipping lines the pipeline dropped are
 * dropped from `order.shippingLines` too. Parts are matched by ID, or by position when the Order
 * isn't persisted (OrderTestingService).
 */
export function applyWorkingCopyInputs(order: Order, copy: Order) {
    order.currencyCode = copy.currencyCode;
    order.taxZoneId = copy.taxZoneId;
    order.taxCountryCode = copy.taxCountryCode;
    (order.lines ?? []).forEach((line, i) => {
        const source = matchPart(copy.lines, line, i);
        if (!source) {
            return;
        }
        line.listPrice = source.listPrice;
        line.listPriceIncludesTax = source.listPriceIncludesTax;
        line.initialListPrice = source.initialListPrice;
        line.quotedLinePrice = source.quotedLinePrice;
        line.quotedQuantity = source.quotedQuantity;
    });
    const kept: typeof order.shippingLines = [];
    (order.shippingLines ?? []).forEach((shippingLine, i) => {
        const source = matchPart(copy.shippingLines, shippingLine, i);
        if (!source) {
            return;
        }
        shippingLine.shippingMethod = source.shippingMethod;
        shippingLine.shippingMethodId = source.shippingMethodId;
        shippingLine.listPrice = source.listPrice;
        shippingLine.listPriceIncludesTax = source.listPriceIncludesTax;
        shippingLine.shippingOptionCode = source.shippingOptionCode;
        shippingLine.shippingOptionName = source.shippingOptionName;
        kept.push(shippingLine);
    });
    order.shippingLines = kept;
}

function matchPart<T extends { id: ID }>(
    items: T[] | undefined,
    part: { id: ID },
    index: number,
): T | undefined {
    if (part.id == null) {
        return items?.[index];
    }
    return (items ?? []).find(item => idsAreEqual(item.id, part.id));
}

/**
 * @description
 * Writes a validated snapshot to the Order and its parts. Returns the parts of the snapshot that
 * have no counterpart on the Order.
 */
export function writeSnapshotToOrder(
    order: Order,
    snapshot: OrderPriceSnapshot,
    newSurcharge: (input: Partial<Surcharge>) => Surcharge = input => input as Surcharge,
): string[] {
    const unmatched: string[] = [];
    const byIdOrIndex = <T extends { id: ID }>(items: T[] | undefined, id: ID | undefined, index: number) =>
        id == null ? items?.[index] : (items ?? []).find(item => idsAreEqual(item.id, id));
    snapshot.lines.forEach((ls, i) => {
        const line = byIdOrIndex(order.lines, ls.orderLineId, i);
        if (!line) {
            unmatched.push(`OrderLine:${String(ls.orderLineId)}`);
            return;
        }
        line.linePrice = ls.linePrice;
        line.linePriceWithTax = ls.linePriceWithTax;
        line.discountedLinePrice = ls.discountedLinePrice;
        line.discountedLinePriceWithTax = ls.discountedLinePriceWithTax;
        line.proratedLinePrice = ls.proratedLinePrice;
        line.proratedLinePriceWithTax = ls.proratedLinePriceWithTax;
        line.unitPrice = ls.unitPrice;
        line.unitPriceWithTax = ls.unitPriceWithTax;
        line.discountedUnitPrice = ls.discountedUnitPrice;
        line.discountedUnitPriceWithTax = ls.discountedUnitPriceWithTax;
        line.proratedUnitPrice = ls.proratedUnitPrice;
        line.proratedUnitPriceWithTax = ls.proratedUnitPriceWithTax;
        line.unitPriceChangeSinceAdded = ls.unitPriceChangeSinceAdded ?? 0;
        line.unitPriceWithTaxChangeSinceAdded = ls.unitPriceWithTaxChangeSinceAdded ?? 0;
        line.adjustments = ls.adjustments;
        line.charges = ls.charges;
        line.taxLines = ls.taxLines;
    });
    snapshot.shippingLines.forEach((ss, i) => {
        const shippingLine = byIdOrIndex(order.shippingLines, ss.shippingLineId, i);
        if (!shippingLine) {
            unmatched.push(`ShippingLine:${String(ss.shippingLineId)}`);
            return;
        }
        shippingLine.price = ss.price;
        shippingLine.priceWithTax = ss.priceWithTax;
        shippingLine.discountedPrice = ss.discountedPrice;
        shippingLine.discountedPriceWithTax = ss.discountedPriceWithTax;
        shippingLine.adjustments = ss.discounts;
        shippingLine.charges = [];
        shippingLine.taxLines = ss.taxLines;
    });
    // Intent surcharges are updated in place. The strategy's own (`pricing`) surcharges replace
    // the ones from the last run: a result without an ID is a new row, and a stored `pricing`
    // surcharge the result doesn't list is dropped (saveSurchargePrices deletes it).
    const intent = (order.surcharges ?? []).filter(s => s.source !== 'pricing');
    const kept: Surcharge[] = [];
    let intentIndex = 0;
    for (const sur of snapshot.surcharges) {
        if (sur.source === 'pricing' && sur.surchargeId == null) {
            kept.push(
                newSurcharge({
                    source: 'pricing',
                    description: sur.description,
                    sku: sur.sku,
                    listPrice: sur.price,
                    listPriceIncludesTax: false,
                }),
            );
        } else {
            const existing =
                sur.source === 'pricing'
                    ? (order.surcharges ?? []).find(s => idsAreEqual(s.id, sur.surchargeId))
                    : byIdOrIndex(intent, sur.surchargeId, intentIndex++);
            if (!existing) {
                unmatched.push(`Surcharge:${String(sur.surchargeId ?? sur.sku)}`);
                continue;
            }
            kept.push(existing);
        }
        const surcharge = kept[kept.length - 1];
        surcharge.type = sur.type;
        surcharge.price = sur.price;
        surcharge.priceWithTax = sur.priceWithTax;
        surcharge.taxLines = sur.taxLines;
    }
    order.surcharges = [...intent.filter(s => !kept.includes(s)), ...kept];
    order.subTotal = snapshot.subTotal;
    order.subTotalWithTax = snapshot.subTotalWithTax;
    order.surchargeTotal = snapshot.surchargeTotal;
    order.surchargeTotalWithTax = snapshot.surchargeTotalWithTax;
    order.shipping = snapshot.shipping;
    order.shippingWithTax = snapshot.shippingWithTax;
    order.total = snapshot.total;
    order.totalWithTax = snapshot.totalWithTax;
    order.pricingStatus = snapshot.status;
    order.pricingMeta = snapshot.meta ?? null;
    order.pricingProblems = snapshot.problems?.length ? snapshot.problems : null;
    order.taxSummary = snapshot.taxSummary;
    order.promotions = snapshot.promotions;
    return unmatched;
}

/**
 * @description
 * Sets the `source` of every surcharge in a strategy's result: `intent` for a surcharge of the
 * order, `pricing` for a part the strategy adds. Then checks that the strategy kept the price of
 * every intent surcharge: the list price, on its own tax basis. A strategy may change only the
 * tax of an intent surcharge (decision 2026-11-30).
 */
export function checkSurchargeSources(
    workingCopy: Order,
    surcharges: SurchargePriceResult[],
): OrderPricingViolation[] {
    const violations: OrderPricingViolation[] = [];
    const intent = (workingCopy.surcharges ?? []).filter(s => s.source !== 'pricing');
    let intentIndex = 0;
    for (const sur of surcharges) {
        sur.source = sur.surchargeId != null || sur.source === 'intent' ? 'intent' : 'pricing';
        if (sur.source === 'pricing') {
            continue;
        }
        const surcharge =
            sur.surchargeId == null
                ? intent[intentIndex]
                : intent.find(s => idsAreEqual(s.id, sur.surchargeId));
        intentIndex++;
        if (!surcharge) {
            continue;
        }
        const listPrice = roundMoney(surcharge.listPrice);
        const priced = surcharge.listPriceIncludesTax ? sur.priceWithTax : sur.price;
        if (priced !== listPrice) {
            violations.push({
                invariant: 'intent-surcharge',
                part: `Surcharge:${String(surcharge.id ?? surcharge.sku)}`,
                message: `the strategy changed the price of a surcharge it doesn't own: ${priced} != ${listPrice}`,
            });
        }
    }
    return violations;
}
