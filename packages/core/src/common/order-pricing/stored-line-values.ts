/**
 * The prorated values that a line of a pricing working copy had in the stored Order, before its
 * price fields became live. No imports, so that the strategy and the working copy can both use it
 * without an import cycle. Compare `loaded-line-price.ts`, which records the line price earlier,
 * when the line is loaded.
 */
export interface StoredLineValues {
    proratedLinePrice: number;
    proratedLinePriceWithTax: number;
}

const values = new WeakMap<object, StoredLineValues>();

/** Records the stored values of `source` for its working copy `copy`. */
export function recordStoredLineValues(copy: object, source: object) {
    const stored = values.get(source) ?? ownValues(source);
    if (stored) {
        values.set(copy, stored);
    }
}

/** The stored prorated values of a working copy line, or `undefined` for a line that was never stored. */
export function storedLineValues(line: object): StoredLineValues | undefined {
    return values.get(line);
}

function ownValues(source: object): StoredLineValues | undefined {
    const read = (key: string) => {
        const value = Object.getOwnPropertyDescriptor(source, key)?.value;
        return typeof value === 'number' ? value : undefined;
    };
    const proratedLinePrice = read('proratedLinePrice');
    const proratedLinePriceWithTax = read('proratedLinePriceWithTax');
    return proratedLinePrice != null && proratedLinePriceWithTax != null
        ? { proratedLinePrice, proratedLinePriceWithTax }
        : undefined;
}
