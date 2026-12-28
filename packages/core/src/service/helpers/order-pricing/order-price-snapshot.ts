import { AdjustmentType, SurchargeSource } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { InternalServerError } from '../../../common/error/errors';
import {
    OrderPricingStatus,
    PricedAdjustment,
    PricedCharge,
    PricedTaxLine,
    PricedTaxSummaryEntry,
} from '../../../common/order-pricing/order-price-snapshot-types';
import { orderLineUnitPriceChangeSinceAdded } from '../../../common/order-pricing/price-arithmetic';
import { roundMoney } from '../../../common/round-money';
import { sumTaxAmounts } from '../../../common/tax-utils';
import { idsAreEqual } from '../../../common/utils';
import {
    OrderLevelDiscount,
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingProblem,
    ShippingLinePriceResult,
    SurchargePriceResult,
} from '../../../config/order/order-pricing-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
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
    taxSummary: PricedTaxSummaryEntry[];
    status: OrderPricingStatus;
    meta?: Record<string, any>;
    problems?: OrderPricingProblem[];
    promotions: Promotion[];
    /**
     * The amount of each order-level discount before it was shared over the lines, in the
     * store's price basis. Used for I6.
     */
    orderLevelDiscounts?: OrderLevelDiscount[];
    /**
     * Lines whose list price includes tax. I6 counts each share in its line's price basis.
     */
    grossPricedLineIds?: ID[];
}

export interface OrderPricingViolation {
    invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7' | 'intent-surcharge' | 'strategy-part';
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
const sumTax = (taxLines: PricedTaxLine[] | undefined) => sumTaxAmounts(taxLines ?? []);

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

/** The values of an Order's parts that its tax summary is grouped from. */
export interface TaxSummaryParts {
    lines: ReadonlyArray<{
        taxLines: PricedTaxLine[];
        proratedLinePrice: number;
        charges: ReadonlyArray<Pick<PricedCharge, 'amount' | 'taxLines'>>;
    }>;
    shippingLines: ReadonlyArray<{ taxLines: PricedTaxLine[]; discountedPrice: number }>;
    surcharges: ReadonlyArray<{ taxLines: PricedTaxLine[]; price: number }>;
}

/**
 * Groups the tax lines of every part by description, rate and code. The base of a row is the net
 * value of the parts that carry that tax line.
 */
export function groupTaxSummary(snapshot: TaxSummaryParts) {
    const rows = new Map<string, PricedTaxSummaryEntry>();
    const add = (taxLines: PricedTaxLine[], base: number) => {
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
    const taxChecks = (part: string, net: number, gross: number, taxLines: PricedTaxLine[]) => {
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
    // the Store's or the lines' price basis. That catches a share stored in the wrong basis or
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
 * matched by its position, and only to a part which has no ID either. The parts of a result are
 * usually in the order of the Order's, so the part at the same position is tried first: a search
 * for each part would make pricing quadratic in the number of lines.
 */
function findPart<T extends { id: ID }>(items: T[] | undefined, id: ID | undefined, index: number) {
    const item = items?.[index];
    if (id == null) {
        return item && item.id == null ? item : undefined;
    }
    return item && idsAreEqual(item.id, id) ? item : (items ?? []).find(part => idsAreEqual(part.id, id));
}

/**
 * The parts of the snapshot which the Order lacks, such as a Surcharge which the
 * OrderPricingStrategy added without saving it.
 */
function unmatchedParts(
    order: Order,
    snapshot: OrderPriceSnapshot,
    places: Array<Surcharge | null | undefined>,
    canCreate: boolean,
): string[] {
    return [
        ...snapshot.lines
            .filter((ls, i) => !findPart(order.lines, ls.orderLineId, i))
            .map(ls => `OrderLine:${String(ls.orderLineId)}`),
        ...snapshot.shippingLines
            .filter((ss, i) => !findPart(order.shippingLines, ss.shippingLineId, i))
            .map(ss => `ShippingLine:${String(ss.shippingLineId)}`),
        ...snapshot.surcharges
            .filter((sur, i) => places[i] === null || (places[i] === undefined && !canCreate))
            .map(sur => `Surcharge:${String(sur.surchargeId ?? sur.sku)}`),
    ];
}

/** A part the strategy returned in this run, without the ID of a stored row. */
function isNewPart(sur: SurchargePriceResult) {
    return sur.source === SurchargeSource.PRICING && sur.surchargeId == null;
}

const UNSAVED_SURCHARGE_KEY = 'unsaved-surcharge:';

/**
 * @description
 * The temporary ID that the working copy gives a Surcharge that isn't saved yet: its position
 * among the Order's `INTENT` surcharges.
 *
 * @internal
 */
export function unsavedSurchargeKey(index: number): string {
    return `${UNSAVED_SURCHARGE_KEY}${index}`;
}

/**
 * Whether the ID is the temporary ID of a Surcharge that isn't saved yet (see {@link unsavedSurchargeKey}).
 *
 * @internal
 */
export function isUnsavedSurchargeKey(id: ID | undefined | null): id is string {
    return typeof id === 'string' && id.startsWith(UNSAVED_SURCHARGE_KEY);
}

/**
 * The stored surcharge of an `INTENT` result surcharge: by its ID, by the temporary ID of a
 * surcharge that isn't saved yet, or by its position when neither has an ID (a mock Order).
 */
function findIntentSurcharge(order: Order, sur: SurchargePriceResult, index: number) {
    const intent = intentSurcharges(order);
    const id = sur.surchargeId;
    if (isUnsavedSurchargeKey(id)) {
        const unsaved = intent[Number(id.slice(UNSAVED_SURCHARGE_KEY.length))];
        return unsaved && unsaved.id == null ? unsaved : undefined;
    }
    return findPart(intent, id, index);
}

/**
 * Where each surcharge of the snapshot is stored: an `INTENT` one on its row, a part of the
 * strategy on the row with its ID (a cancellation lists them as stored), and a new part of the
 * strategy on one of the strategy's rows from the last run: the one with its sku and type, or
 * else the next one, so that their IDs stay the same while the strategy returns as many parts.
 * `undefined` marks a new part that needs a new row, `null` a surcharge that the Order lacks.
 * Also returns the strategy's rows that no part takes, which are deleted.
 */
function placeSurcharges(order: Order, snapshot: OrderPriceSnapshot) {
    const stored = (order.surcharges ?? []).filter(s => s.source === SurchargeSource.PRICING);
    const listed = new Set(
        snapshot.surcharges.filter(sur => sur.source === SurchargeSource.PRICING && sur.surchargeId != null),
    );
    const free = stored.filter(row => ![...listed].some(sur => idsAreEqual(sur.surchargeId, row.id)));
    const sameKind = snapshot.surcharges.map(sur => {
        const row = isNewPart(sur) ? free.find(r => r.sku === sur.sku && r.type === sur.type) : undefined;
        if (row) {
            free.splice(free.indexOf(row), 1);
        }
        return row;
    });
    const places = snapshot.surcharges.map((sur, i): Surcharge | null | undefined => {
        if (isNewPart(sur)) {
            return sameKind[i] ?? free.shift();
        }
        if (sur.source === SurchargeSource.PRICING) {
            return stored.find(row => idsAreEqual(row.id, sur.surchargeId)) ?? null;
        }
        return findIntentSurcharge(order, sur, i) ?? null;
    });
    return { places, removed: free };
}

/**
 * @description
 * The surcharges that an admin or a plugin added: every surcharge but the
 * {@link OrderPricingStrategy}'s own parts. A surcharge without a `source` was stored before v4,
 * and counts as `INTENT`.
 */
export function intentSurcharges(order: Order): Surcharge[] {
    return (order.surcharges ?? []).filter(surcharge => surcharge.source !== SurchargeSource.PRICING);
}

const removedSurcharges = new WeakMap<Order, Surcharge[]>();

/**
 * @description
 * The strategy's surcharges that pricing runs removed from the Order since they were last
 * taken. `saveSurchargePrices()` deletes them.
 *
 * @internal
 */
export function takeRemovedSurcharges(order: Order): Surcharge[] {
    const removed = removedSurcharges.get(order) ?? [];
    removedSurcharges.delete(order);
    return removed;
}

/**
 * @description
 * Sets the `source` of each surcharge in a strategy's result, and checks the `INTENT` ones. A
 * result surcharge with an ID is `INTENT`, unless the strategy set `PRICING`: it must be a
 * surcharge of the working copy (a surcharge that isn't saved yet has a temporary ID there), and
 * the strategy may change its tax, never its list price on its own tax basis. A result
 * surcharge without an ID is a part of the strategy (`PRICING`).
 *
 * @internal
 */
export function assignSurchargeSources(
    workingCopy: Order,
    surcharges: SurchargePriceResult[],
): OrderPricingViolation[] {
    const intent = workingCopy.surcharges ?? [];
    const violations: OrderPricingViolation[] = [];
    surcharges.forEach(sur => {
        if (sur.source === SurchargeSource.PRICING || sur.surchargeId == null) {
            sur.source = SurchargeSource.PRICING;
            return;
        }
        sur.source = SurchargeSource.INTENT;
        const part = `Surcharge:${String(sur.surchargeId)}`;
        const surcharge = intent.find(s => idsAreEqual(s.id, sur.surchargeId));
        if (!surcharge) {
            violations.push({
                invariant: 'intent-surcharge',
                part,
                message: 'the result lists a surcharge that the Order does not have',
            });
            return;
        }
        const listPrice = roundMoney(surcharge.listPrice);
        const priced = surcharge.listPriceIncludesTax ? sur.priceWithTax : sur.price;
        if (priced !== listPrice) {
            violations.push({
                invariant: 'intent-surcharge',
                part,
                message: `the price of a surcharge the strategy doesn't own changed (${priced} != ${listPrice})`,
            });
        }
    });
    return violations;
}

/**
 * The change of the line's unit price since it was added, from the working copy line: its list
 * price, the price it was added at and its rates.
 */
function unitPriceChangesSinceAdded(line: OrderLine | undefined) {
    if (!line || line.initialListPrice == null) {
        return { unitPriceChangeSinceAdded: 0, unitPriceWithTaxChangeSinceAdded: 0 };
    }
    return {
        unitPriceChangeSinceAdded: orderLineUnitPriceChangeSinceAdded(line, false),
        unitPriceWithTaxChangeSinceAdded: orderLineUnitPriceChangeSinceAdded(line, true),
    };
}

/**
 * @description
 * Writes a pricing run to the persisted Order and its parts: first the inputs that the steps
 * changed on the working copy (the line prices and line custom fields from step 1, the tax target,
 * the currency and the chosen shipping), then the checked snapshot. A part is matched by its ID,
 * or by its position when neither has one (a mock Order). A shipping line that the run removed
 * is removed from `order.shippingLines`. Nothing is saved: save the Surcharges with
 * {@link saveSurchargePrices}, which also deletes the strategy's surcharges that the run removed.
 *
 * The {@link OrderPricingStrategy}'s own surcharges (`source` `PRICING`) take its surcharges from
 * the last run, matched by sku and type and then in order, so their IDs stay the same while it
 * returns as many. When it returns more, `createSurcharge` makes the new ones, which have no ID
 * until they are saved.
 *
 * Throws, before writing anything, when the snapshot has a part that the Order lacks: its price
 * is in the totals, so storing the rest would leave totals that its parts don't add up to.
 */
export function storeOrderPriceSnapshot(
    order: Order,
    workingCopy: Order,
    snapshot: OrderPriceSnapshot,
    createSurcharge?: (input: Partial<Surcharge>) => Surcharge,
) {
    const { places, removed } = placeSurcharges(order, snapshot);
    const unmatched = unmatchedParts(order, snapshot, places, !!createSurcharge);
    if (unmatched.length) {
        throw new InternalServerError(
            `Order ${String(order.id)}: the pricing result has parts the Order lacks: ${unmatched.join(', ')}`,
        );
    }
    order.currencyCode = workingCopy.currencyCode;
    order.taxZoneId = workingCopy.taxZoneId;
    order.taxCountryCode = workingCopy.taxCountryCode;
    order.sellerTaxTargets = workingCopy.sellerTaxTargets;
    (order.lines ?? []).forEach((line, i) => {
        const source = findPart(workingCopy.lines, line.id, i);
        if (!source) {
            return;
        }
        line.listPrice = source.listPrice;
        line.listPriceIncludesTax = source.listPriceIncludesTax;
        line.initialListPrice = source.initialListPrice;
        line.quotedLinePrice = source.quotedLinePrice;
        line.quotedQuantity = source.quotedQuantity;
        line.appliedPriceList = source.appliedPriceList;
        // An OrderItemPriceCalculationStrategy may write to the custom fields of the line that it
        // prices. The working copy has its own customFields object, so its values are copied back.
        if (source.customFields && line.customFields) {
            Object.assign(line.customFields, source.customFields);
        }
    });
    order.shippingLines = (order.shippingLines ?? []).filter((shippingLine, i) => {
        const source = findPart(workingCopy.shippingLines, shippingLine.id, i);
        if (!source) {
            return false;
        }
        shippingLine.shippingMethod = source.shippingMethod;
        shippingLine.shippingMethodId = source.shippingMethodId;
        shippingLine.listPrice = source.listPrice;
        shippingLine.listPriceIncludesTax = source.listPriceIncludesTax;
        shippingLine.shippingOptionCode = source.shippingOptionCode;
        shippingLine.shippingOptionName = source.shippingOptionName;
        return true;
    });

    snapshot.lines.forEach((ls, i) => {
        const line = findPart(order.lines, ls.orderLineId, i);
        if (!line) {
            return;
        }
        writeOrderLineSnapshot(line, ls);
        Object.assign(line, unitPriceChangesSinceAdded(findPart(workingCopy.lines, ls.orderLineId, i)));
    });
    snapshot.shippingLines.forEach((ss, i) => {
        const shippingLine = findPart(order.shippingLines, ss.shippingLineId, i);
        if (!shippingLine) {
            return;
        }
        shippingLine.price = ss.price;
        shippingLine.priceWithTax = ss.priceWithTax;
        shippingLine.discountedPrice = ss.discountedPrice;
        shippingLine.discountedPriceWithTax = ss.discountedPriceWithTax;
        shippingLine.adjustments = ss.discounts;
        shippingLine.taxLines = ss.taxLines;
    });
    // The surcharges of the result are updated in place. The strategy's parts take its rows from
    // the last run, and new rows when it returns more; the rows that no part takes are removed.
    const parts: Surcharge[] = [];
    snapshot.surcharges.forEach((sur, i) => {
        const surcharge =
            places[i] ??
            createSurcharge?.({
                source: SurchargeSource.PRICING,
                description: sur.description,
                sku: sur.sku,
            });
        if (!surcharge) {
            return;
        }
        if (sur.source === SurchargeSource.PRICING) {
            parts.push(surcharge);
            surcharge.source = SurchargeSource.PRICING;
            surcharge.description = sur.description;
            surcharge.sku = sur.sku;
            surcharge.listPrice = sur.price;
            surcharge.listPriceIncludesTax = false;
        }
        surcharge.type = sur.type;
        surcharge.price = sur.price;
        surcharge.priceWithTax = sur.priceWithTax;
        surcharge.taxLines = sur.taxLines;
    });
    if (order.surcharges) {
        order.surcharges = [...intentSurcharges(order), ...parts];
        if (removed.length) {
            removedSurcharges.set(order, [...(removedSurcharges.get(order) ?? []), ...removed]);
        }
    }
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
}

/**
 * @description
 * Writes the stored values of a line from its snapshot. A fully cancelled line keeps its
 * adjustments, the record of the discount that had applied.
 */
export function writeOrderLineSnapshot(line: OrderLine, ls: OrderLineSnapshot) {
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
    if (line.quantity > 0) {
        line.adjustments = ls.adjustments;
    }
    line.charges = ls.charges;
    line.taxLines = ls.taxLines;
}
