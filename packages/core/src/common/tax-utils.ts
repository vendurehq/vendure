import { TaxLine } from '@vendure/common/lib/generated-types';

import { roundMoney } from './round-money';

/**
 * @description
 * A tax rate that applies to a part of an Order, without the tax amount. A
 * {@link TaxLineCalculationStrategy} returns these from `calculate()`, and
 * {@link TaxRate}`.apply()` returns one. The tax amounts are set when the Order is priced.
 *
 * @docsCategory tax
 * @since 4.0.0
 */
export interface TaxRateLine {
    description: string;
    /** The nominal rate as a percentage, for example `20` for 20%. */
    taxRate: number;
    /** The tax code of an ERP or tax engine, if it sets one. The tax summary groups by it. */
    code?: string;
}

/**
 * Returns the tax component of a given gross price.
 */
export function taxComponentOf(grossPrice: number, taxRatePc: number): number {
    return grossPrice - grossPrice / ((100 + taxRatePc) / 100);
}

/**
 * Given a gross (tax-inclusive) price, returns the net price.
 */
export function netPriceOf(grossPrice: number, taxRatePc: number): number {
    return grossPrice - taxComponentOf(grossPrice, taxRatePc);
}

/**
 * Returns the tax applicable to the given net price.
 */
export function taxPayableOn(netPrice: number, taxRatePc: number): number {
    return netPrice * (taxRatePc / 100);
}

/**
 * Given a net price, return the gross price (net + tax)
 */
export function grossPriceOf(netPrice: number, taxRatePc: number): number {
    return netPrice + taxPayableOn(netPrice, taxRatePc);
}

/**
 * @description
 * A TaxLine as stored on an OrderLine, ShippingLine or Surcharge: its rate, and its absolute tax
 * `amount` together with the taxable total that the amount applies to (`taxBase`), when known.
 *
 * @internal
 */
export type StoredTaxLine = TaxRateLine & {
    amount?: number;
    taxBase?: number | null;
};

/**
 * @description
 * The total of the absolute tax amounts of the TaxLines.
 */
export function sumTaxAmounts(taxLines: readonly StoredTaxLine[]): number {
    return taxLines.reduce((sum, taxLine) => sum + (taxLine.amount ?? 0), 0);
}

/**
 * @description
 * Returns the TaxLines without their absolute tax amounts, so that the tax is derived from the rates.
 */
export function withoutTaxAmounts(taxLines: readonly StoredTaxLine[]): TaxRateLine[] {
    return taxLines.map(({ amount, taxBase, ...rest }) => rest);
}

/**
 * @description
 * Converts a value in the tax basis of an item's price to the other basis, at the rate.
 */
export function convertTaxBasis(value: number, withTax: boolean, taxRate: number): number {
    return withTax ? grossPriceOf(value, taxRate) : netPriceOf(value, taxRate);
}

/**
 * @description
 * A tax line for a list price, with the tax of the whole price at the rate. The tax of a part's
 * value after discounts is set when the Order is priced.
 *
 * @internal
 */
export function listPriceTaxLine(
    description: string,
    taxRate: number,
    listPrice: number,
    listPriceIncludesTax: boolean,
): TaxLine {
    const amount = listPriceIncludesTax
        ? listPrice - roundMoney(netPriceOf(listPrice, taxRate))
        : roundMoney(grossPriceOf(listPrice, taxRate)) - listPrice;
    return { description, taxRate, amount };
}
