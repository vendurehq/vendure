import { AdjustmentType, SurchargeSource, TaxLine } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RelationPaths } from '../../../api/decorators/relations.decorator';
import {
    PricedAdjustment,
    PricedCharge,
    PricedTaxLine,
} from '../../../common/order-pricing/order-price-snapshot-types';
import { scaleToUnits } from '../../../common/order-pricing/scale-to-units';
import { lineTaxShares, rescaledStrategyPartUnitPrices } from '../../../common/order-pricing/strategy-parts';
import { idsAreEqual } from '../../../common/utils';
import {
    CancelledOrderLine,
    OrderLinePriceResult,
    OrderPriceResult,
    ShippingLinePriceResult,
} from '../../../config/order/order-pricing-strategy';
import { OrderLine, StoredAdjustment } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';

import { OrderPriceSnapshot } from './order-price-snapshot';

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
    taxLines: PricedTaxLine[];
    /** The prorated net of the cancelled units. */
    price: number;
    /** The prorated gross of the cancelled units. */
    priceWithTax: number;
}

/**
 * @description
 * The relations of an Order that a cancellation is priced from. A strategy's `priceCancellation`
 * gets an Order with these relations, for a partial and a full cancellation alike.
 */
export const CANCELLATION_ORDER_RELATIONS: RelationPaths<Order> = [
    'lines',
    'lines.productVariant',
    'shippingLines',
    'shippingLines.shippingMethod',
    'surcharges',
    'customer',
    'promotions',
];

/**
 * @description
 * An OrderLine as stored, in the shape a strategy returns. A line without units keeps its
 * adjustments as a record of the discount that had applied, so they are read as 0 here.
 */
export function readStoredLinePriceResult(line: OrderLine): OrderLinePriceResult {
    return {
        orderLineId: line.id,
        linePrice: line.linePrice,
        linePriceWithTax: line.linePriceWithTax,
        adjustments: (line.adjustments ?? []).map(adjustment => {
            const priced = toPricedAdjustment(adjustment);
            return line.quantity === 0 ? { ...priced, amount: 0, amountWithTax: 0 } : priced;
        }),
        charges: line.charges ?? [],
        taxLines: (line.taxLines ?? []).map(toPricedTaxLine),
        unitPrice: line.unitPrice,
        unitPriceWithTax: line.unitPriceWithTax,
        discountedUnitPrice: line.discountedUnitPrice,
        discountedUnitPriceWithTax: line.discountedUnitPriceWithTax,
        proratedUnitPrice: line.proratedUnitPrice,
        proratedUnitPriceWithTax: line.proratedUnitPriceWithTax,
    };
}

/**
 * @description
 * The parts of an Order as stored, in the shape a strategy returns. A line without units keeps
 * its adjustments as a record of the discount that had applied, so they are read as 0 here. The
 * Order needs its `lines`, `shippingLines`, `surcharges` and `promotions`.
 */
export function readStoredPriceResult(order: Order): OrderPriceResult {
    const lines = (order.lines ?? []).map(readStoredLinePriceResult);
    const shippingLines: ShippingLinePriceResult[] = (order.shippingLines ?? []).map(shippingLine => ({
        shippingLineId: shippingLine.id,
        price: shippingLine.price,
        priceWithTax: shippingLine.priceWithTax,
        discounts: (shippingLine.adjustments ?? []).map(toPricedAdjustment),
        taxLines: (shippingLine.taxLines ?? []).map(toPricedTaxLine),
    }));
    return {
        lines,
        shippingLines,
        surcharges: (order.surcharges ?? []).map(surcharge => ({
            surchargeId: surcharge.id,
            source: surcharge.source ?? SurchargeSource.INTENT,
            type: surcharge.type ?? 'surcharge',
            description: surcharge.description,
            sku: surcharge.sku,
            price: surcharge.price,
            priceWithTax: surcharge.priceWithTax,
            taxLines: (surcharge.taxLines ?? []).map(toPricedTaxLine),
        })),
        promotions: order.promotions ?? [],
        status: order.pricingStatus ?? 'final',
        ...(order.pricingProblems?.length ? { problems: order.pricingProblems } : {}),
        ...(order.pricingMeta ? { meta: order.pricingMeta } : {}),
    };
}

export interface CancelOrderUnitsInput {
    /** The current quantity of every line. */
    quantities: Map<string, number>;
    cancelled: CancelledOrderLine[];
    cancelShipping: boolean;
    /** The surcharges that the strategy owns. */
    strategySurchargeIds?: ID[];
}

/**
 * @description
 * The default pricing of a cancellation. It calls no strategy and nothing external. For each
 * cancelled line it removes the value of the cancelled units from the stored line: the net, the
 * gross, each discount, each charge and each tax line, with cumulative rounding. A line stored
 * at C for q units keeps round(C × r / q) for r remaining units, and the cancelled units take
 * the difference, so any sequence of cancellations adds up to exactly what was paid.
 *
 * `cancelShipping` adds a `CANCEL_ORDER` discount that takes each shipping line to 0. The
 * strategy's own surcharges stay as paid until the last line is cancelled, then go to 0. The
 * pricing problems are kept. The tax summary is grouped again from the tax lines, because the
 * stored summary no longer matches them.
 */
export function cancelOrderUnits(previous: OrderPriceResult, input: CancelOrderUnitsInput): OrderPriceResult {
    const remaining = new Map(input.quantities);
    for (const c of input.cancelled) {
        const key = String(c.orderLineId);
        remaining.set(key, (remaining.get(key) ?? 0) - c.quantity);
    }
    const lines = previous.lines.map(line => {
        const key = String(line.orderLineId);
        const cancelled = sumQuantity(
            input.cancelled.filter(c => idsAreEqual(c.orderLineId, line.orderLineId)),
        );
        if (!cancelled) {
            return line;
        }
        return scaleLine(line, input.quantities.get(key) ?? 0, remaining.get(key) ?? 0);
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
                  taxLines: surcharge.taxLines.map(zeroTaxLine),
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
 * What a refused cancellation would raise: the prorated gross value of a line, or the Order's
 * `totalWithTax` when `orderLineId` is null.
 */
export interface CancellationIncrease {
    orderLineId: ID | null;
    before: number;
    after: number;
}

/**
 * @description
 * A cancellation may not raise the Order's `totalWithTax`, nor the prorated gross value of any
 * line. Returns the first value it raises.
 */
export function cancellationIncrease(
    previous: OrderPriceSnapshot,
    next: OrderPriceSnapshot,
): CancellationIncrease | undefined {
    if (next.totalWithTax > previous.totalWithTax) {
        return { orderLineId: null, before: previous.totalWithTax, after: next.totalWithTax };
    }
    for (const line of next.lines) {
        const before = previous.lines.find(l => idsAreEqual(l.orderLineId, line.orderLineId));
        if (before && line.proratedLinePriceWithTax > before.proratedLinePriceWithTax) {
            return {
                orderLineId: line.orderLineId,
                before: before.proratedLinePriceWithTax,
                after: line.proratedLinePriceWithTax,
            };
        }
    }
    return undefined;
}

function scaleLine(line: OrderLinePriceResult, quantity: number, remaining: number): OrderLinePriceResult {
    const scale = (base: number) => scaleToUnits(base, remaining, quantity);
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
    const net = scaleRunning(line.linePrice, [
        ...line.adjustments.map(a => a.amount),
        ...line.charges.map(c => c.amount),
    ]);
    const gross = scaleRunning(line.linePriceWithTax, [
        ...line.adjustments.map(a => a.amountWithTax),
        ...line.charges.map(c => c.amountWithTax),
    ]);
    const adjustmentCount = line.adjustments.length;
    // A strategy's part keeps its share of the line's tax lines, scaled as its amounts are
    const lineTax = (part: { lineTaxLines?: PricedTaxLine[] }, step: number) =>
        part.lineTaxLines
            ? {
                  lineTaxLines: scaleTaxLines(part.lineTaxLines, scale, gross.steps[step] - net.steps[step]),
              }
            : {};
    const charges: PricedCharge[] = line.charges.map((c, i) => ({
        ...c,
        ...lineTax(c, adjustmentCount + i),
        amount: net.steps[adjustmentCount + i],
        amountWithTax: gross.steps[adjustmentCount + i],
        // A charge's tax lines add up to its own gross minus net
        ...(c.taxLines
            ? {
                  taxLines: scaleTaxLines(
                      c.taxLines,
                      scale,
                      gross.steps[adjustmentCount + i] - net.steps[adjustmentCount + i],
                  ),
              }
            : {}),
    }));
    const adjustments = line.adjustments.map((a, i) => ({
        ...a,
        ...lineTax(a, i),
        amount: net.steps[i],
        amountWithTax: gross.steps[i],
    }));
    const chargeTax = sumBy(charges, c => sumBy(c.taxLines ?? [], t => t.amount));
    const lineTaxTotal = gross.total - net.total - chargeTax;
    // A tax line that holds a strategy part's share is its scaled share plus its scaled remainder,
    // so a scaled share never exceeds its tax line
    const sharesBefore = lineTaxShares(line.taxLines, [...line.adjustments, ...line.charges]);
    const unitPrices = rescaledStrategyPartUnitPrices(line, quantity, { adjustments, charges }, remaining);
    if (sharesBefore.every(share => share === 0)) {
        return {
            ...line,
            ...unitPrices,
            linePrice: net.first,
            linePriceWithTax: gross.first,
            adjustments,
            charges,
            taxLines: scaleTaxLines(line.taxLines, scale, lineTaxTotal),
        };
    }
    const sharesAfter = lineTaxShares(line.taxLines, [...adjustments, ...charges]);
    const remainder = scaleTaxLines(
        line.taxLines.map((t, i) => ({ ...t, amount: t.amount - sharesBefore[i] })),
        scale,
        lineTaxTotal - sumBy(sharesAfter, share => share),
        (amounts, difference) => spreadRemainderDifference(amounts, sharesAfter, difference),
    );
    return {
        ...line,
        ...unitPrices,
        linePrice: net.first,
        linePriceWithTax: gross.first,
        adjustments,
        charges,
        taxLines: remainder.map((t, i) => ({ ...t, amount: t.amount + sharesAfter[i] })),
    };
}

/**
 * Scales tax lines with cumulative rounding. When `total` is given, the tax lines take the
 * difference, so that gross - net = tax: the last one, unless `spreadDifference` spreads it.
 */
function scaleTaxLines(
    taxLines: PricedTaxLine[],
    scale: (base: number) => number,
    total?: number,
    spreadDifference: (amounts: number[], difference: number) => number[] = (values, difference) =>
        values.map((amount, i) => (i === values.length - 1 ? amount + difference : amount)),
): PricedTaxLine[] {
    let running = 0;
    let previousScaled = 0;
    const scaled = taxLines.map(t => {
        running += t.amount;
        const value = scale(running);
        const amount = value - previousScaled;
        previousScaled = value;
        return t.taxBase != null ? { ...t, amount, taxBase: scale(t.taxBase) } : { ...t, amount };
    });
    if (total == null || !scaled.length || total === previousScaled) {
        return scaled;
    }
    const amounts = spreadDifference(
        scaled.map(t => t.amount),
        total - previousScaled,
    );
    return scaled.map((t, i) => ({ ...t, amount: amounts[i] }));
}

/**
 * Spreads the rounding difference of the scaled tax that a line's tax lines hold apart from its
 * strategy parts' shares. A tax line must stay at least the sum of its shares, so each remainder
 * stays at 0 or more: the largest remainder takes the difference, and the largest share breaks a
 * tie. A negative difference that the largest remainder can't take is spread over the others.
 *
 * @internal
 */
export function spreadRemainderDifference(
    remainders: number[],
    shares: number[],
    difference: number,
): number[] {
    const result = [...remainders];
    const order = remainders
        .map((_, i) => i)
        .sort((a, b) => remainders[b] - remainders[a] || shares[b] - shares[a] || a - b);
    if (difference >= 0) {
        result[order[0]] += difference;
        return result;
    }
    let left = difference;
    for (const i of order) {
        const taken = Math.max(left, -Math.max(result[i], 0));
        result[i] += taken;
        left -= taken;
    }
    // Only when the remainders can't hold it: the scaled tax is then below the scaled shares
    result[order[0]] += left;
    return result;
}

function zeroTaxLine(taxLine: PricedTaxLine): PricedTaxLine {
    return taxLine.taxBase != null ? { ...taxLine, amount: 0, taxBase: 0 } : { ...taxLine, amount: 0 };
}

function diffTaxLines(before: PricedTaxLine[], after: PricedTaxLine[]): PricedTaxLine[] {
    return before.map((t, i) => {
        const counterpart = matchByKey(after, before, i, taxLineKey);
        const amount = t.amount - (counterpart?.amount ?? 0);
        return t.taxBase != null
            ? { ...t, amount, taxBase: t.taxBase - (counterpart?.taxBase ?? 0) }
            : { ...t, amount };
    });
}

/** Takes a ShippingLine to 0 with a `CANCEL_ORDER` discount. */
export function cancelShippingLine(shippingLine: ShippingLinePriceResult): ShippingLinePriceResult {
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
        taxLines: shippingLine.taxLines.map(zeroTaxLine),
    };
}

const adjustmentKey = (a: PricedAdjustment) => `${a.type}:${a.adjustmentSource}`;
const chargeKey = (c: PricedCharge) => c.adjustmentSource;
const taxLineKey = (t: PricedTaxLine) => `${t.description}:${t.taxRate}:${t.code ?? ''}`;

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

function toPricedAdjustment(adjustment: StoredAdjustment | PricedAdjustment): PricedAdjustment {
    return {
        adjustmentSource: adjustment.adjustmentSource,
        type: adjustment.type,
        description: adjustment.description,
        amount: adjustment.amount,
        amountWithTax: adjustment.amountWithTax ?? adjustment.amount,
        ...(adjustment.data != null ? { data: adjustment.data } : {}),
        ...(adjustment.funder != null ? { funder: adjustment.funder } : {}),
        ...('source' in adjustment && adjustment.source ? { source: adjustment.source } : {}),
        ...('lineTaxLines' in adjustment && adjustment.lineTaxLines
            ? { lineTaxLines: adjustment.lineTaxLines }
            : {}),
    };
}

/** A tax line as stored: rows written before 4.0 have no `taxBase`. */
type StoredTaxLine = TaxLine & Partial<Pick<PricedTaxLine, 'taxBase' | 'code'>>;

function toPricedTaxLine(taxLine: StoredTaxLine | PricedTaxLine): PricedTaxLine {
    return {
        description: taxLine.description,
        taxRate: taxLine.taxRate,
        amount: taxLine.amount ?? 0,
        ...(taxLine.taxBase != null ? { taxBase: taxLine.taxBase } : {}),
        ...(taxLine.code != null ? { code: taxLine.code } : {}),
    };
}
