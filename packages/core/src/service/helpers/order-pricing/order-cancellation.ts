import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import {
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
} from '../../../common/order-pricing/order-price-snapshot-types';
import { roundMoney } from '../../../common/round-money';
import { idsAreEqual } from '../../../common/utils';
import {
    OrderLinePriceResult,
    OrderPriceResult,
    ShippingLinePriceResult,
} from '../../../config/order/order-pricing-strategy';
import { CancellationLine } from '../../../entity/order-line-reference/cancellation-line.entity';
import { Order } from '../../../entity/order/order.entity';

import { OrderPriceSnapshot } from './order-price-snapshot';

/**
 * @description
 * The units of one line that a cancellation removes.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface CancelledOrderLine {
    orderLineId: ID;
    quantity: number;
}

/**
 * @description
 * What a cancellation removed from a line: the line in the snapshot before the cancellation minus
 * the line after it. Stored as a `CancellationLine`.
 */
export interface CancellationValue {
    orderLineId: ID;
    quantity: number;
    linePrice: number;
    linePriceWithTax: number;
    adjustments: PricedAdjustment[];
    charges: PricedCharge[];
    taxLines: SnapshotTaxLine[];
    /** The prorated net of the cancelled units. */
    price: number;
    /** The prorated gross of the cancelled units. */
    priceWithTax: number;
}

/**
 * @description
 * The surcharge `source` of a part that the {@link OrderPricingStrategy} owns, such as a rounding
 * difference.
 */
export const STRATEGY_SURCHARGE_SOURCE = 'pricing';

/**
 * @description
 * The parts of an Order as stored, in the shape a strategy returns. A line without units keeps
 * its adjustments as a record of the discount that had applied, so they are read as 0 here. The
 * Order needs its `lines`, `shippingLines`, `surcharges` and `promotions`.
 */
export function readStoredPriceResult(order: Order): OrderPriceResult {
    const lines: OrderLinePriceResult[] = (order.lines ?? []).map(line => ({
        orderLineId: line.id,
        linePrice: line.linePrice,
        linePriceWithTax: line.linePriceWithTax,
        adjustments: (line.adjustments ?? []).map(adjustment => {
            const priced = toPricedAdjustment(adjustment);
            return line.quantity === 0 ? { ...priced, amount: 0, amountWithTax: 0 } : priced;
        }),
        charges: line.charges ?? [],
        taxLines: (line.taxLines ?? []).map(toSnapshotTaxLine),
        unitPrice: line.unitPrice,
        unitPriceWithTax: line.unitPriceWithTax,
        discountedUnitPrice: line.discountedUnitPrice,
        discountedUnitPriceWithTax: line.discountedUnitPriceWithTax,
        proratedUnitPrice: line.proratedUnitPrice,
        proratedUnitPriceWithTax: line.proratedUnitPriceWithTax,
    }));
    const shippingLines: ShippingLinePriceResult[] = (order.shippingLines ?? []).map(shippingLine => ({
        shippingLineId: shippingLine.id,
        price: shippingLine.price,
        priceWithTax: shippingLine.priceWithTax,
        discounts: (shippingLine.adjustments ?? []).map(toPricedAdjustment),
        taxLines: (shippingLine.taxLines ?? []).map(toSnapshotTaxLine),
    }));
    return {
        lines,
        shippingLines,
        surcharges: (order.surcharges ?? []).map(surcharge => ({
            surchargeId: surcharge.id,
            type: surcharge.type ?? 'surcharge',
            description: surcharge.description,
            sku: surcharge.sku,
            price: surcharge.price,
            priceWithTax: surcharge.priceWithTax,
            taxLines: (surcharge.taxLines ?? []).map(toSnapshotTaxLine),
        })),
        promotions: order.promotions ?? [],
        status: order.pricingStatus ?? 'final',
        ...(order.pricingMeta ? { meta: order.pricingMeta } : {}),
    };
}

/**
 * @description
 * The value a `CancellationLine` records. Undefined for a row that stores only `price` and
 * `priceWithTax`.
 */
export function readCancellationValue(row: CancellationLine): CancellationValue | undefined {
    if (row.linePrice == null || row.linePriceWithTax == null) {
        return undefined;
    }
    return {
        orderLineId: row.orderLineId,
        quantity: row.quantity,
        linePrice: row.linePrice,
        linePriceWithTax: row.linePriceWithTax,
        adjustments: (row.adjustments ?? []).map(toPricedAdjustment),
        charges: row.charges ?? [],
        taxLines: (row.taxLines ?? []).map(toSnapshotTaxLine),
        price: row.price,
        priceWithTax: row.priceWithTax,
    };
}

export interface CancelOrderUnitsInput {
    /** The current quantity of every line. */
    quantities: Map<string, number>;
    cancelled: CancelledOrderLine[];
    /**
     * The earlier cancellations of the lines, from their `CancellationLine` rows. A line with an
     * earlier cancellation that isn't given here is scaled from its current value.
     */
    previousCancellations: CancellationValue[];
    /** Lines with an earlier cancellation that records no value. */
    linesWithoutRecordedCancellations?: ID[];
    cancelShipping: boolean;
    /** The surcharges that the strategy owns. */
    strategySurchargeIds?: ID[];
}

/**
 * @description
 * The default pricing of a cancellation. It calls no strategy and nothing external. For each
 * cancelled line it removes the value of the cancelled units from the paid line: the net, the
 * gross, each discount, each charge and each tax line, with cumulative rounding. A line paid P
 * for N units keeps round(P × r / N) for r remaining units, where P and N add the earlier
 * cancellations back, so any sequence of cancellations adds up to exactly what was paid.
 *
 * `cancelShipping` adds a `CANCEL_ORDER` discount that takes each shipping line to 0. The
 * strategy's own surcharges stay as paid until the last line is cancelled, then go to 0.
 */
export function cancelOrderUnits(previous: OrderPriceResult, input: CancelOrderUnitsInput): OrderPriceResult {
    const remaining = new Map(input.quantities);
    for (const c of input.cancelled) {
        const key = String(c.orderLineId);
        remaining.set(key, (remaining.get(key) ?? 0) - c.quantity);
    }
    const withoutRecords = input.linesWithoutRecordedCancellations ?? [];
    const lines = previous.lines.map(line => {
        const key = String(line.orderLineId);
        const cancelled = sumQuantity(
            input.cancelled.filter(c => idsAreEqual(c.orderLineId, line.orderLineId)),
        );
        if (!cancelled) {
            return line;
        }
        const current = input.quantities.get(key) ?? 0;
        const earlier = withoutRecords.some(id => idsAreEqual(id, line.orderLineId))
            ? []
            : input.previousCancellations.filter(c => idsAreEqual(c.orderLineId, line.orderLineId));
        return scaleLine(line, current + sumQuantity(earlier), remaining.get(key) ?? 0, earlier);
    });
    const shippingLines = input.cancelShipping
        ? previous.shippingLines.map(cancelShippingLine)
        : previous.shippingLines;
    const allCancelled = [...remaining.values()].every(q => q === 0);
    const strategySurchargeIds = input.strategySurchargeIds ?? [];
    const surcharges = previous.surcharges.map(surcharge =>
        allCancelled &&
        surcharge.surchargeId != null &&
        strategySurchargeIds.some(id => idsAreEqual(id, surcharge.surchargeId))
            ? {
                  ...surcharge,
                  price: 0,
                  priceWithTax: 0,
                  taxLines: surcharge.taxLines.map(t => ({ ...t, amount: 0 })),
              }
            : surcharge,
    );
    return { ...previous, lines, shippingLines, surcharges };
}

/**
 * @description
 * The value of each cancelled line: the line before the cancellation minus the line after it.
 */
export function cancellationValues(
    previous: OrderPriceSnapshot,
    next: OrderPriceSnapshot,
    cancelled: CancelledOrderLine[],
): CancellationValue[] {
    const values: CancellationValue[] = [];
    for (const line of previous.lines) {
        const quantity = sumQuantity(cancelled.filter(c => idsAreEqual(c.orderLineId, line.orderLineId)));
        if (!quantity) {
            continue;
        }
        const after = next.lines.find(l => idsAreEqual(l.orderLineId, line.orderLineId));
        values.push({
            orderLineId: line.orderLineId,
            quantity,
            linePrice: line.linePrice - (after?.linePrice ?? 0),
            linePriceWithTax: line.linePriceWithTax - (after?.linePriceWithTax ?? 0),
            adjustments: line.adjustments.map((a, i) => {
                const b = matchByKey(after?.adjustments ?? [], line.adjustments, i, adjustmentKey);
                return {
                    ...a,
                    amount: a.amount - (b?.amount ?? 0),
                    amountWithTax: a.amountWithTax - (b?.amountWithTax ?? 0),
                };
            }),
            charges: line.charges.map((c, i) => {
                const b = matchByKey(after?.charges ?? [], line.charges, i, chargeKey);
                return {
                    ...c,
                    amount: c.amount - (b?.amount ?? 0),
                    amountWithTax: c.amountWithTax - (b?.amountWithTax ?? 0),
                    ...(c.taxLines ? { taxLines: diffTaxLines(c.taxLines, b?.taxLines ?? []) } : {}),
                };
            }),
            taxLines: diffTaxLines(line.taxLines, after?.taxLines ?? []),
            price: line.proratedLinePrice - (after?.proratedLinePrice ?? 0),
            priceWithTax: line.proratedLinePriceWithTax - (after?.proratedLinePriceWithTax ?? 0),
        });
    }
    return values;
}

/**
 * @description
 * A cancellation may not raise the Order's `totalWithTax`, nor the prorated gross value of any
 * line. Returns the first part it raises.
 */
export function cancellationIncrease(
    previous: OrderPriceSnapshot,
    next: OrderPriceSnapshot,
): { part: string; before: number; after: number } | undefined {
    if (next.totalWithTax > previous.totalWithTax) {
        return { part: 'Order', before: previous.totalWithTax, after: next.totalWithTax };
    }
    for (const line of next.lines) {
        const before = previous.lines.find(l => idsAreEqual(l.orderLineId, line.orderLineId));
        if (before && line.proratedLinePriceWithTax > before.proratedLinePriceWithTax) {
            return {
                part: `OrderLine:${String(line.orderLineId)}`,
                before: before.proratedLinePriceWithTax,
                after: line.proratedLinePriceWithTax,
            };
        }
    }
    return undefined;
}

function scaleLine(
    line: OrderLinePriceResult,
    baseQuantity: number,
    remaining: number,
    earlier: CancellationValue[],
): OrderLinePriceResult {
    const scale = (base: number) =>
        remaining <= 0 || baseQuantity <= 0 ? 0 : roundMoney((base * remaining) / baseQuantity);
    // The paid values: the current ones plus what the earlier cancellations removed
    const baseAdjustments = line.adjustments.map((a, i) => ({
        amount:
            a.amount +
            sumBy(earlier, e => matchByKey(e.adjustments, line.adjustments, i, adjustmentKey)?.amount),
        amountWithTax:
            a.amountWithTax +
            sumBy(earlier, e => matchByKey(e.adjustments, line.adjustments, i, adjustmentKey)?.amountWithTax),
    }));
    const baseCharges = line.charges.map((c, i) => ({
        amount: c.amount + sumBy(earlier, e => matchByKey(e.charges, line.charges, i, chargeKey)?.amount),
        amountWithTax:
            c.amountWithTax +
            sumBy(earlier, e => matchByKey(e.charges, line.charges, i, chargeKey)?.amountWithTax),
    }));
    // Cumulative rounding over the running totals, so the parts add up to the rounded total
    const scaleRunning = (start: number, steps: number[]) => {
        let running = start;
        let previousScaled = scale(start);
        const first = previousScaled;
        const scaledSteps = steps.map(step => {
            running += step;
            const scaled = scale(running);
            const delta = scaled - previousScaled;
            previousScaled = scaled;
            return delta;
        });
        return { first, steps: scaledSteps, total: previousScaled };
    };
    const net = scaleRunning(line.linePrice + sumBy(earlier, e => e.linePrice), [
        ...baseAdjustments.map(a => a.amount),
        ...baseCharges.map(c => c.amount),
    ]);
    const gross = scaleRunning(line.linePriceWithTax + sumBy(earlier, e => e.linePriceWithTax), [
        ...baseAdjustments.map(a => a.amountWithTax),
        ...baseCharges.map(c => c.amountWithTax),
    ]);
    const adjustmentCount = line.adjustments.length;
    const charges: PricedCharge[] = line.charges.map((c, i) => ({
        ...c,
        amount: net.steps[adjustmentCount + i],
        amountWithTax: gross.steps[adjustmentCount + i],
        ...(c.taxLines
            ? {
                  taxLines: scaleTaxLines(
                      c.taxLines,
                      earlier.map(e => matchByKey(e.charges, line.charges, i, chargeKey)?.taxLines ?? []),
                      scale,
                  ),
              }
            : {}),
    }));
    const chargeTax = sumBy(charges, c => sumBy(c.taxLines ?? [], t => t.amount));
    const taxLines = scaleTaxLines(
        line.taxLines,
        earlier.map(e => e.taxLines),
        scale,
        gross.total - net.total - chargeTax,
    );
    return {
        ...line,
        linePrice: net.first,
        linePriceWithTax: gross.first,
        adjustments: line.adjustments.map((a, i) => ({
            ...a,
            amount: net.steps[i],
            amountWithTax: gross.steps[i],
        })),
        charges,
        taxLines,
    };
}

/**
 * Scales tax lines with cumulative rounding. When `total` is given, the last tax line takes the
 * difference, so that gross - net = tax.
 */
function scaleTaxLines(
    taxLines: SnapshotTaxLine[],
    earlier: SnapshotTaxLine[][],
    scale: (base: number) => number,
    total?: number,
): SnapshotTaxLine[] {
    let running = 0;
    let previousScaled = 0;
    const scaled = taxLines.map((t, i) => {
        running += t.amount + sumBy(earlier, e => matchByKey(e, taxLines, i, taxLineKey)?.amount);
        const value = scale(running);
        const amount = value - previousScaled;
        previousScaled = value;
        return { ...t, amount };
    });
    if (total != null && scaled.length) {
        const last = scaled[scaled.length - 1];
        last.amount += total - previousScaled;
    }
    return scaled;
}

function diffTaxLines(before: SnapshotTaxLine[], after: SnapshotTaxLine[]): SnapshotTaxLine[] {
    return before.map((t, i) => ({
        ...t,
        amount: t.amount - (matchByKey(after, before, i, taxLineKey)?.amount ?? 0),
    }));
}

function cancelShippingLine(shippingLine: ShippingLinePriceResult): ShippingLinePriceResult {
    const discountedPrice = shippingLine.price + sumBy(shippingLine.discounts, d => d.amount);
    const discountedPriceWithTax =
        shippingLine.priceWithTax + sumBy(shippingLine.discounts, d => d.amountWithTax);
    if (discountedPrice === 0 && discountedPriceWithTax === 0) {
        return shippingLine;
    }
    return {
        ...shippingLine,
        discounts: [
            ...shippingLine.discounts,
            {
                adjustmentSource: 'CANCEL_ORDER',
                type: AdjustmentType.OTHER,
                description: 'shipping cancellation',
                amount: -discountedPrice,
                amountWithTax: -discountedPriceWithTax,
            },
        ],
        taxLines: shippingLine.taxLines.map(t => ({ ...t, amount: 0 })),
    };
}

const adjustmentKey = (a: PricedAdjustment) => `${a.type}:${a.adjustmentSource}`;
const chargeKey = (c: PricedCharge) => c.adjustmentSource;
const taxLineKey = (t: SnapshotTaxLine) => `${t.description}:${t.taxRate}:${t.code ?? ''}`;

/**
 * Finds the counterpart of `list[index]` in `items`: the item with the same key and the same
 * position among the items with that key.
 */
function matchByKey<T>(items: T[], list: T[], index: number, key: (item: T) => string): T | undefined {
    const k = key(list[index]);
    const nth = list.slice(0, index).filter(item => key(item) === k).length;
    return items.filter(item => key(item) === k)[nth];
}

function sumBy<T>(items: T[], value: (item: T) => number | undefined) {
    return items.reduce((total, item) => total + (value(item) ?? 0), 0);
}

function sumQuantity(items: Array<{ quantity: number }>) {
    return items.reduce((total, item) => total + item.quantity, 0);
}

function toPricedAdjustment(adjustment: any): PricedAdjustment {
    return {
        adjustmentSource: adjustment.adjustmentSource,
        type: adjustment.type,
        description: adjustment.description,
        amount: adjustment.amount,
        amountWithTax: adjustment.amountWithTax ?? adjustment.amount,
        ...(adjustment.data != null ? { data: adjustment.data } : {}),
    };
}

function toSnapshotTaxLine(taxLine: any): SnapshotTaxLine {
    return {
        description: taxLine.description,
        taxRate: taxLine.taxRate,
        amount: taxLine.amount ?? 0,
        ...(taxLine.taxBase != null ? { taxBase: taxLine.taxBase } : {}),
        ...(taxLine.code != null ? { code: taxLine.code } : {}),
    };
}
