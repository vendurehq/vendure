/**
 * The charges and non-promotion adjustments that an OrderPricingStrategy adds to its result, on its
 * lines or as discounts on its shipping lines, are its output, as its `PRICING` surcharges are:
 *
 * - Before a run, {@link ownedParts} records the parts each line and shipping line has, and
 *   {@link recordQuotedParts} adds those that a quote from `calculateLinePrices` gives the line
 *   during the run. After the run, {@link markStrategyParts} marks every other part `PRICING`.
 * - {@link strategyPartViolations} rejects a result with a part twice on one line, and a `PRICING`
 *   part whose tax is in its line's tax lines without its share in `lineTaxLines`.
 * - The prorated unit prices of a line include its `PRICING` parts: Vendure adds their per-unit
 *   value ({@link addStrategyPartsToUnitPrices}).
 * - The working copy of the next run leaves the `PRICING` parts out ({@link removeStrategyParts},
 *   {@link removeStrategyDiscounts}), and so do the kept lines of a modification
 *   ({@link withoutStrategyParts}). Their `lineTaxLines` come off the tax lines exactly, so a
 *   placed line keeps the tax that it was paid with, and the strategy adds its parts again.
 */
import { InternalServerError } from '../error/errors';
import { roundMoney } from '../round-money';

import {
    isTaxedLikeLine,
    PricedAdjustment,
    PricedCharge,
    PricedPartSource,
    SnapshotTaxLine,
} from './order-price-snapshot-types';
import { isPromotionAdjustment } from './promotion-adjustments';

const PRICING: PricedPartSource = 'PRICING';

interface TaxLineAmount {
    description: string;
    taxRate: number;
    amount?: number | null;
}

interface Part {
    adjustmentSource: string;
    type?: string;
    source?: PricedPartSource;
}

interface AmountPart extends Part {
    amount: number;
    amountWithTax?: number;
    lineTaxLines?: SnapshotTaxLine[];
}

interface ChargePart extends AmountPart {
    taxLines?: unknown[] | null;
}

/** The parts that a line or shipping line has, by key. */
export interface OwnedParts {
    charges: Set<string>;
    adjustments: Set<string>;
}

export function isStrategyPart(part: Part): boolean {
    return part.source === PRICING;
}

const adjustmentKey = (a: Part) => `${a.type ?? ''}:${a.adjustmentSource}`;

/** The charges and non-promotion adjustments of a line or shipping line, by key. */
export function ownedParts(line: { charges?: Part[]; adjustments?: Part[] } | undefined): OwnedParts {
    return {
        charges: new Set((line?.charges ?? []).map(c => c.adjustmentSource)),
        adjustments: new Set(
            (line?.adjustments ?? []).filter(a => !isPromotionAdjustment(a)).map(adjustmentKey),
        ),
    };
}

const quoted = new WeakMap<object, OwnedParts>();

/** Records the parts that a quote gives a line of the working copy during a run. */
export function recordQuotedParts(line: object, quote: { charges?: Part[]; adjustments?: Part[] }) {
    quoted.set(line, ownedParts(quote));
}

/** The parts that a quote gave the line during the run, if it was quoted. */
export function quotedParts(line: object): OwnedParts | undefined {
    return quoted.get(line);
}

function mark<P extends Part>(part: P, own: boolean): P {
    const { source: _source, ...rest } = part;
    return own ? (rest as P) : ({ ...rest, source: PRICING } as P);
}

/**
 * Marks the charges and non-promotion adjustments of each result line that it didn't own before
 * the run `PRICING`. The others lose any mark.
 */
export function markStrategyParts<L extends { orderLineId: unknown; adjustments: Part[]; charges: Part[] }>(
    lines: L[],
    owned: (orderLineId: L['orderLineId']) => OwnedParts[],
): L[] {
    return lines.map(line => {
        const sets = owned(line.orderLineId);
        return {
            ...line,
            charges: line.charges.map(c =>
                mark(
                    c,
                    sets.some(s => s.charges.has(c.adjustmentSource)),
                ),
            ),
            adjustments: line.adjustments.map(a =>
                mark(a, isPromotionAdjustment(a) || sets.some(s => s.adjustments.has(adjustmentKey(a)))),
            ),
        };
    });
}

/** Marks the non-promotion discounts of each shipping line that it didn't own before the run `PRICING`. */
export function markStrategyDiscounts<S extends { shippingLineId: unknown; discounts: Part[] }>(
    shippingLines: S[],
    owned: (shippingLineId: S['shippingLineId']) => OwnedParts | undefined,
): S[] {
    return shippingLines.map(shippingLine => {
        const sets = owned(shippingLine.shippingLineId);
        return {
            ...shippingLine,
            discounts: shippingLine.discounts.map(d =>
                mark(d, isPromotionAdjustment(d) || !!sets?.adjustments.has(adjustmentKey(d))),
            ),
        };
    });
}

/**
 * The rule violations of a result's parts: a charge, or a non-promotion adjustment of one type,
 * twice on a line or shipping line; and a `PRICING` part with tax in its line's tax lines whose
 * `lineTaxLines` don't give that tax.
 */
export function strategyPartViolations(result: {
    lines: Array<{
        orderLineId: unknown;
        adjustments: PricedAdjustment[];
        charges: PricedCharge[];
        taxLines: SnapshotTaxLine[];
    }>;
    shippingLines: Array<{
        shippingLineId: unknown;
        discounts: PricedAdjustment[];
        taxLines: SnapshotTaxLine[];
    }>;
}): Array<{ part: string; message: string }> {
    const violations: Array<{ part: string; message: string }> = [];
    const check = (
        part: string,
        adjustments: PricedAdjustment[],
        charges: PricedCharge[],
        taxLines: SnapshotTaxLine[],
    ) => {
        const twice = (keys: string[]) => keys.filter((key, i) => keys.indexOf(key) !== i);
        for (const source of new Set(twice(charges.map(c => c.adjustmentSource)))) {
            violations.push({ part, message: `charge ${source} is on the line more than once` });
        }
        const others = adjustments.filter(a => !isPromotionAdjustment(a));
        for (const key of new Set(twice(others.map(adjustmentKey)))) {
            violations.push({ part, message: `adjustment ${key} is on the line more than once` });
        }
        for (const p of [...others, ...charges.filter(isTaxedLikeLine)].filter(isStrategyPart)) {
            const problem = lineTaxProblem(p, taxLines);
            if (problem) {
                violations.push({ part, message: `${p.adjustmentSource}: ${problem}` });
            }
        }
    };
    for (const line of result.lines) {
        check(`OrderLine:${String(line.orderLineId)}`, line.adjustments, line.charges, line.taxLines);
    }
    for (const shippingLine of result.shippingLines) {
        check(
            `ShippingLine:${String(shippingLine.shippingLineId)}`,
            shippingLine.discounts,
            [],
            shippingLine.taxLines,
        );
    }
    return violations;
}

function lineTaxProblem(part: AmountPart, taxLines: TaxLineAmount[]): string | undefined {
    const tax = (part.amountWithTax ?? part.amount) - part.amount;
    const shares = part.lineTaxLines ?? [];
    if (tax !== 0 && !shares.length) {
        return `its tax of ${tax} is in the tax lines of its line, so it must give it in lineTaxLines`;
    }
    const total = shares.reduce((sum, t) => sum + t.amount, 0);
    if (total !== tax) {
        return `its lineTaxLines add up to ${total}, not to its tax of ${tax}`;
    }
    const unmatched = shares.find(share => !taxLines.some(t => sameTaxLine(t, share)));
    return unmatched
        ? `its lineTaxLines name ${unmatched.description} at ${unmatched.taxRate}%, which isn't a tax line of its line`
        : undefined;
}

function sameTaxLine(a: TaxLineAmount, b: TaxLineAmount): boolean {
    return a.description === b.description && a.taxRate === b.taxRate;
}

/**
 * Takes the `PRICING` charges and adjustments off a line of a working copy, and their
 * `lineTaxLines` off its tax lines when each has an amount. Returns their value, which the stored
 * prorated values include.
 */
export function removeStrategyParts(line: {
    adjustments?: AmountPart[];
    charges?: ChargePart[];
    taxLines?: TaxLineAmount[];
}): { net: number; gross: number } {
    const parts = [...(line.adjustments ?? []), ...(line.charges ?? [])].filter(isStrategyPart);
    if (!parts.length) {
        return { net: 0, gross: 0 };
    }
    line.adjustments = line.adjustments?.filter(a => !isStrategyPart(a));
    line.charges = line.charges?.filter(c => !isStrategyPart(c));
    if (line.taxLines?.every(t => t.amount != null)) {
        line.taxLines = withoutLineTax(line.taxLines, parts);
    }
    return {
        net: parts.reduce((sum, p) => sum + p.amount, 0),
        gross: parts.reduce((sum, p) => sum + (p.amountWithTax ?? p.amount), 0),
    };
}

/** Takes the `PRICING` discounts off a shipping line of a working copy, as {@link removeStrategyParts} does. */
export function removeStrategyDiscounts(shippingLine: {
    adjustments?: AmountPart[];
    taxLines?: TaxLineAmount[];
}): void {
    const parts = (shippingLine.adjustments ?? []).filter(isStrategyPart);
    if (!parts.length) {
        return;
    }
    shippingLine.adjustments = shippingLine.adjustments?.filter(a => !isStrategyPart(a));
    if (shippingLine.taxLines?.every(t => t.amount != null)) {
        shippingLine.taxLines = withoutLineTax(shippingLine.taxLines, parts);
    }
}

/**
 * The per-unit value of a line's `PRICING` parts, net and gross: their total divided by the
 * quantity, rounded once.
 */
function strategyPartsPerUnit(parts: AmountPart[], quantity: number): { net: number; gross: number } {
    const perUnit = (total: number) => (quantity ? roundMoney(total / quantity) : 0);
    return {
        net: perUnit(parts.reduce((sum, p) => sum + p.amount, 0)),
        gross: perUnit(parts.reduce((sum, p) => sum + (p.amountWithTax ?? p.amount), 0)),
    };
}

/**
 * The prorated unit prices of a line whose parts were scaled from `quantity` units (`before`) to
 * `remaining` units (`after`): they hold the per-unit value of the scaled `PRICING` parts in place
 * of the original ones, so that {@link withoutStrategyParts} takes off what is there.
 */
export function rescaledStrategyPartUnitPrices(
    before: StrategyPartUnitPrices,
    quantity: number,
    after: { adjustments: AmountPart[]; charges: AmountPart[] },
    remaining: number,
): { proratedUnitPrice: number; proratedUnitPriceWithTax: number } {
    const was = strategyPartsPerUnit(
        [...before.adjustments, ...before.charges].filter(isStrategyPart),
        quantity,
    );
    const is = strategyPartsPerUnit(
        [...after.adjustments, ...after.charges].filter(isStrategyPart),
        remaining,
    );
    return {
        proratedUnitPrice: before.proratedUnitPrice - was.net + is.net,
        proratedUnitPriceWithTax: before.proratedUnitPriceWithTax - was.gross + is.gross,
    };
}

interface StrategyPartUnitPrices {
    adjustments: AmountPart[];
    charges: AmountPart[];
    proratedUnitPrice: number;
    proratedUnitPriceWithTax: number;
}

/**
 * Adds the per-unit value of each line's `PRICING` parts to its prorated unit prices. The
 * prorated unit prices include every charge and adjustment of the line; a strategy that adds a
 * part leaves them as they are, and Vendure adds its value here, so that
 * {@link withoutStrategyParts} can take exactly that off again.
 */
export function addStrategyPartsToUnitPrices<
    L extends {
        orderLineId: unknown;
        adjustments: AmountPart[];
        charges: AmountPart[];
        proratedUnitPrice: number;
        proratedUnitPriceWithTax: number;
    },
>(lines: L[], quantityOf: (orderLineId: L['orderLineId']) => number): L[] {
    return lines.map(line => {
        const parts = [...line.adjustments, ...line.charges].filter(isStrategyPart);
        if (!parts.length) {
            return line;
        }
        const perUnit = strategyPartsPerUnit(parts, quantityOf(line.orderLineId));
        return {
            ...line,
            proratedUnitPrice: line.proratedUnitPrice + perUnit.net,
            proratedUnitPriceWithTax: line.proratedUnitPriceWithTax + perUnit.gross,
        };
    });
}

/**
 * A stored line result without its `PRICING` parts: without their `lineTaxLines` in its tax
 * lines, and without the per-unit value that {@link addStrategyPartsToUnitPrices} added to its
 * prorated unit prices.
 */
export function withoutStrategyParts<
    R extends {
        adjustments: AmountPart[];
        charges: ChargePart[];
        taxLines: Array<TaxLineAmount & { amount: number }>;
        proratedUnitPrice: number;
        proratedUnitPriceWithTax: number;
    },
>(result: R, quantity: number): R {
    const parts = [...result.adjustments, ...result.charges].filter(isStrategyPart);
    if (!parts.length) {
        return result;
    }
    const perUnit = strategyPartsPerUnit(parts, quantity);
    return {
        ...result,
        adjustments: result.adjustments.filter(a => !isStrategyPart(a)),
        charges: result.charges.filter(c => !isStrategyPart(c)),
        taxLines: withoutLineTax(result.taxLines, parts),
        proratedUnitPrice: result.proratedUnitPrice - perUnit.net,
        proratedUnitPriceWithTax: result.proratedUnitPriceWithTax - perUnit.gross,
    };
}

/**
 * The amount of each tax line that the `lineTaxLines` of `parts` hold. Two tax lines with the same
 * description and rate take a part's shares in order.
 */
export function lineTaxShares(taxLines: TaxLineAmount[], parts: AmountPart[]): number[] {
    const shares = taxLines.map(() => 0);
    for (const part of parts) {
        const used = new Set<number>();
        for (const share of part.lineTaxLines ?? []) {
            const i = taxLines.findIndex((t, j) => !used.has(j) && sameTaxLine(t, share));
            if (i < 0) {
                throw new InternalServerError(
                    `The tax line ${share.description} of ${part.adjustmentSource} is not on its line`,
                );
            }
            used.add(i);
            shares[i] += share.amount;
        }
    }
    return shares;
}

/** Takes the `lineTaxLines` of `parts` off the tax lines, each from its own tax line. */
function withoutLineTax<T extends TaxLineAmount>(taxLines: T[], parts: AmountPart[]): T[] {
    const shares = lineTaxShares(taxLines, parts);
    const amounts = taxLines.map((t, i) => (t.amount ?? 0) - shares[i]);
    amounts.forEach((amount, i) => {
        if (amount < 0 && (taxLines[i].amount ?? 0) >= 0) {
            throw new InternalServerError(
                `Taking the strategy's parts off a line leaves its tax line ${taxLines[i].description} at ${amount}`,
            );
        }
    });
    return taxLines.map((t, i) => (t.amount == null ? t : { ...t, amount: amounts[i] }));
}
