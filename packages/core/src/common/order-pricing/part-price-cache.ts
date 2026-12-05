import { isTaxedLikeLine, SnapshotTaxLine } from './order-price-snapshot-types';

/**
 * The values computed from the pricing inputs of one part (an OrderLine, ShippingLine or
 * Surcharge, or a plain object of the same shape), with the inputs they were computed from.
 */
interface PartCache {
    compute?: (part: any) => unknown;
    /** The inputs of `values`, as `capturePriceInputs` lists them. */
    inputs: unknown[];
    values: unknown;
    /** The read epoch in which the inputs were last checked, see `readWithFrozenPriceInputs`. */
    checkedInEpoch?: number;
    /** The inputs of `taxLines`, as `captureTaxInputs` lists them. */
    taxInputs: unknown[];
    taxLines?: SnapshotTaxLine[];
}

const caches = new WeakMap<object, PartCache>();
const NONE: readonly any[] = [];

function cacheOf(part: object): PartCache {
    let cache = caches.get(part);
    if (!cache) {
        cache = { inputs: [], values: undefined, taxInputs: [] };
        caches.set(part, cache);
    }
    return cache;
}

/**
 * Appends every input that `orderLinePriceValues`, `shippingLinePriceValues` and
 * `surchargePriceValues` read to `out`: the list price and its basis, the quantities, the quote,
 * the type and amount of each adjustment and the rate of each tax line.
 */
function capturePriceInputs(part: any, out: unknown[]) {
    out.push(
        part.listPrice,
        part.listPriceIncludesTax,
        part.quantity,
        part.orderPlacedQuantity,
        part.quotedLinePrice,
        part.quotedQuantity,
    );
    const adjustments = part.adjustments ?? NONE;
    out.push(adjustments.length);
    for (const a of adjustments) {
        out.push(a.type, a.amount);
    }
    const taxLines = part.taxLines ?? NONE;
    out.push(taxLines.length);
    for (const t of taxLines) {
        out.push(t.taxRate);
    }
}

/**
 * Compares the part's inputs with those that `capturePriceInputs` listed: the index after them
 * when they are the same, or -1.
 */
function matchPriceInputs(inputs: unknown[], part: any): number {
    if (
        inputs[0] !== part.listPrice ||
        inputs[1] !== part.listPriceIncludesTax ||
        inputs[2] !== part.quantity ||
        inputs[3] !== part.orderPlacedQuantity ||
        inputs[4] !== part.quotedLinePrice ||
        inputs[5] !== part.quotedQuantity
    ) {
        return -1;
    }
    let i = 6;
    const adjustments = part.adjustments ?? NONE;
    if (inputs[i++] !== adjustments.length) {
        return -1;
    }
    for (const a of adjustments) {
        if (inputs[i++] !== a.type || inputs[i++] !== a.amount) {
            return -1;
        }
    }
    const taxLines = part.taxLines ?? NONE;
    if (inputs[i++] !== taxLines.length) {
        return -1;
    }
    for (const t of taxLines) {
        if (inputs[i++] !== t.taxRate) {
            return -1;
        }
    }
    return i;
}

/**
 * The inputs of a part's tax lines from its rates, with `taxLines` as its tax lines: the pricing
 * inputs, each tax line in full (its amount too, so that a tax line changed in place doesn't keep
 * a stale result), and the amounts of the charges taxed like the line.
 */
function captureTaxInputs(part: any, taxLines: readonly SnapshotTaxLine[]): unknown[] {
    const out: unknown[] = [];
    capturePriceInputs(part, out);
    out.push(taxLines.length);
    for (const t of taxLines) {
        out.push(t.description, t.taxRate, t.code, t.amount);
    }
    const charges = part.charges ?? NONE;
    out.push(charges.length);
    for (const c of charges) {
        const own = !isTaxedLikeLine(c);
        out.push(own, own ? undefined : c.amount, own ? undefined : c.amountWithTax);
    }
    return out;
}

function matchTaxInputs(inputs: unknown[], part: any): boolean {
    let i = matchPriceInputs(inputs, part);
    if (i < 0) {
        return false;
    }
    const taxLines = part.taxLines ?? NONE;
    if (inputs[i++] !== taxLines.length) {
        return false;
    }
    for (const t of taxLines) {
        if (
            inputs[i++] !== t.description ||
            inputs[i++] !== t.taxRate ||
            inputs[i++] !== t.code ||
            inputs[i++] !== t.amount
        ) {
            return false;
        }
    }
    const charges = part.charges ?? NONE;
    if (inputs[i++] !== charges.length) {
        return false;
    }
    for (const c of charges) {
        const own = !isTaxedLikeLine(c);
        if (
            inputs[i++] !== own ||
            inputs[i++] !== (own ? undefined : c.amount) ||
            inputs[i++] !== (own ? undefined : c.amountWithTax)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * @description
 * The price values of a part (`orderLinePriceValues`, `shippingLinePriceValues` or
 * `surchargePriceValues`), computed once per state of its pricing inputs. A changed price,
 * quantity, adjustment amount or tax rate, also one changed in place, computes them again. With
 * an `epoch` (see `readWithFrozenPriceInputs`), the inputs are checked once per epoch.
 *
 * The values are kept on the part object itself (in a WeakMap), beyond one pricing run. They also
 * depend on the configured MoneyStrategy, which is not an input: the config is assumed not to
 * change after bootstrap.
 */
export function cachedPriceValues<T>(part: object, compute: (part: any) => T, epoch?: number): T {
    const cache = cacheOf(part);
    if (cache.compute === compute) {
        if (epoch !== undefined && cache.checkedInEpoch === epoch) {
            return cache.values as T;
        }
        if (matchPriceInputs(cache.inputs, part) >= 0) {
            cache.checkedInEpoch = epoch;
            return cache.values as T;
        }
    }
    const inputs: unknown[] = [];
    capturePriceInputs(part, inputs);
    cache.values = compute(part);
    cache.inputs = inputs;
    cache.compute = compute;
    cache.checkedInEpoch = epoch;
    return cache.values as T;
}

/**
 * @description
 * The tax lines of a part from its rates, computed by `compute` once per state of the part's
 * inputs. The inputs include the part's own tax lines with their amounts, so the cache hits only
 * once the caller has set the previous result as the part's `taxLines`. Until then, such as on the
 * first call after the rates were set with zero amounts, it computes them again. A tax line
 * changed in place changes the inputs, so the next call computes the tax lines again.
 *
 * On a hit it returns the same array, which is the part's `taxLines`, not a fresh copy: callers
 * must not change it in place. A part has one compute for its tax lines (`compute` is not part of
 * the key), so every caller must compute them the same way, as `lineTaxFromRates` does for a line.
 */
export function memoizedRateTaxLines(part: object, compute: () => SnapshotTaxLine[]): SnapshotTaxLine[] {
    const cache = cacheOf(part);
    if (cache.taxLines && matchTaxInputs(cache.taxInputs, part)) {
        return cache.taxLines;
    }
    const taxLines = compute();
    cache.taxInputs = captureTaxInputs(part, taxLines);
    cache.taxLines = taxLines;
    return taxLines;
}
