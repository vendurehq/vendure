/**
 * The price that an OrderLine had when it was loaded from the database, with its quantity then.
 * It is recorded in the entity subscriber's `afterLoad`, before anything in the request writes to
 * the line. Compare `stored-line-values.ts`, which records a line's prorated values later, when a
 * pricing working copy is made from it.
 *
 * No imports, so that the price arithmetic and the entity subscriber can both use it without an
 * import cycle.
 */
export interface LoadedLinePrice {
    quantity: number;
    linePrice: number;
    linePriceWithTax: number;
}

const prices = new WeakMap<object, LoadedLinePrice>();

/** Records the current price and quantity of `line` as the ones it was loaded with. */
export function recordLoadedLinePrice(line: {
    quantity?: unknown;
    linePrice?: unknown;
    linePriceWithTax?: unknown;
}) {
    const { quantity, linePrice, linePriceWithTax } = line;
    if (
        typeof quantity === 'number' &&
        typeof linePrice === 'number' &&
        typeof linePriceWithTax === 'number'
    ) {
        prices.set(line, { quantity, linePrice, linePriceWithTax });
    } else {
        prices.delete(line);
    }
}

/** The values that {@link recordLoadedLinePrice} recorded for `line`, if any. */
export function loadedLinePrice(line: object): LoadedLinePrice | undefined {
    return prices.get(line);
}
