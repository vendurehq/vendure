/** Why a typed text is not a price. */
export type PriceTextError = 'notANumber' | 'ambiguous' | 'decimals' | 'percentRange';

export type ParsedPriceText = { ok: true; amount: number } | { ok: false; error: PriceTextError };

/** Digits with at most one `.`. The pattern reads each character once, so a long value stays fast. */
export const DECIMAL_NUMBER = /^(?=\.?\d)\d*(?:\.\d*)?$/;

/** Digits in groups of three after the first group, such as `1,234,567` or `1.234.567`. */
const THOUSANDS = { ',': /^\d{1,3}(?:,\d{3})+$/, '.': /^\d{1,3}(?:\.\d{3})+$/ };

/**
 * A typed or pasted number with `.` as its decimal point, or undefined when it is not one that can
 * be read without a guess. Spreadsheets copy amounts with thousands separators, in either style:
 * - With both `,` and `.`, the last one is the decimal point and the other one groups thousands.
 * - Several of the same separator group thousands: `1,234,567` or `1.234.567`.
 * - One `.` is the decimal point.
 * - One `,` is a decimal comma. In a price it is read only when no more digits follow it than
 *   `decimals`, the money precision of the server. Three digits after it, at a precision of three or
 *   more, could be either, so neither is read. A discount has no `decimals`: its comma is decimal.
 * Thousands groups must have three digits each, so a mistyped group is not read as an amount.
 */
function readDecimal(
    value: string,
    decimals: number | undefined,
): { text: string } | { error: 'notANumber' | 'ambiguous' } {
    const invalid = { error: 'notANumber' } as const;
    const commas = value.split(',').length - 1;
    const dots = value.split('.').length - 1;
    const grouped = (integer: string, separator: ',' | '.') =>
        THOUSANDS[separator].test(integer) ? integer.split(separator).join('') : undefined;
    // Without decimals, one separator and exactly three digits after it can only group thousands
    if (decimals === 0 && /^\d{1,3}[,.]\d{3}$/.test(value)) {
        return { text: value.replace(/[,.]/, '') };
    }
    if (commas && dots) {
        const point = value.lastIndexOf(',') > value.lastIndexOf('.') ? ',' : '.';
        const at = value.lastIndexOf(point);
        const integer = grouped(value.slice(0, at), point === ',' ? '.' : ',');
        return integer === undefined ? invalid : { text: `${integer}.${value.slice(at + 1)}` };
    }
    if (commas > 1 || dots > 1) {
        const integer = grouped(value, commas ? ',' : '.');
        return integer === undefined ? invalid : { text: integer };
    }
    if (commas === 1) {
        const digits = value.length - value.indexOf(',') - 1;
        if (decimals !== undefined && digits === 3 && decimals >= 3) {
            return { error: 'ambiguous' };
        }
        if (decimals !== undefined && digits > decimals) {
            return invalid;
        }
        return { text: value.replace(',', '.') };
    }
    return { text: value };
}

/** The text with `.` as its decimal point, or undefined when it cannot be read without a guess. */
export function decimalText(value: string, decimals: number | undefined): string | undefined {
    const read = readDecimal(value, decimals);
    return 'text' in read ? read.text : undefined;
}

/**
 * Reads the text of a price input, wherever it is typed. A price is read as `precision` decimals in
 * minor units, and zero is a price. A percentage must be above 0 and at most 100. The text is
 * trimmed, and an empty or partly typed text is not a number, so a blank field stays invalid until
 * an amount is entered.
 */
export function parsePriceText(
    text: string,
    kind: 'price' | 'percentage',
    precision: number,
): ParsedPriceText {
    const percentage = kind === 'percentage';
    const read = readDecimal(text.trim(), percentage ? undefined : precision);
    if ('error' in read) {
        return { ok: false, error: read.error };
    }
    const value = read.text;
    if (!DECIMAL_NUMBER.test(value)) {
        return { ok: false, error: 'notANumber' };
    }
    const amount = Number(value);
    if (percentage) {
        return amount > 0 && amount <= 100 ? { ok: true, amount } : { ok: false, error: 'percentRange' };
    }
    if ((value.split('.')[1]?.length ?? 0) > precision) {
        return { ok: false, error: 'decimals' };
    }
    const minor = Math.round(amount * 10 ** precision);
    return Number.isSafeInteger(minor) ? { ok: true, amount: minor } : { ok: false, error: 'notANumber' };
}
