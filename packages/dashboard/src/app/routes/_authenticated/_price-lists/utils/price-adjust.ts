import { DECIMAL_NUMBER, decimalText } from '@/vdb/utils/parse-price-text.js';

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';

import { parseValue, type DraftChange } from './price-editor-drafts.js';

/** How Adjust prices changes each fixed price: up or down, by a percentage or by an amount. */
export type AdjustMode = 'increasePercent' | 'decreasePercent' | 'increaseAmount' | 'decreaseAmount';

export interface AdjustInput {
    mode: AdjustMode;
    /** The number as typed, with `.` or `,` as its decimal point, and thousands separators. */
    value: string;
}

/**
 * An adjustment as exact integers. A price `p` in minor units becomes `(p × factor + addend) / scale`,
 * so `19.99 + 5%` is `(1999 × 105 + 0) / 100` and no float rounding happens.
 */
export interface Adjustment {
    factor: bigint;
    addend: bigint;
    scale: bigint;
}

export type ReadAdjustment =
    | { ok: true; adjustment: Adjustment }
    | { ok: false; error: 'notANumber' | 'decimals' };

// The Dashboard compiles to a target before BigInt literals, so the constants are built once here.
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const HUNDRED = BigInt(100);

/** 10 to the power of `exponent`, as a BigInt. */
function powerOfTen(exponent: number) {
    return BigInt(`1${'0'.repeat(exponent)}`);
}

/**
 * The longest value that is read, such as `1,234,567,890,123.50`. A longer one would build a large
 * BigInt on each render.
 */
const MAX_LENGTH = 20;

/**
 * A typed number as an integer and its decimals: `12.5` is 125 with 1 decimal. Thousands
 * separators are read as the price editor reads them, with `decimals` the money precision for an
 * amount and undefined for a percentage.
 */
function scaled(text: string, decimals: number | undefined): { units: bigint; decimals: number } | undefined {
    const trimmed = text.trim();
    const value = trimmed.length > MAX_LENGTH ? undefined : decimalText(trimmed, decimals);
    if (value === undefined || !DECIMAL_NUMBER.test(value)) {
        return undefined;
    }
    const [whole, fraction = ''] = value.split('.');
    return { units: BigInt(`${whole}${fraction}`), decimals: fraction.length };
}

/**
 * Reads what the operator typed. A percentage takes any number of decimals. An amount is in the
 * prices' units, so it takes no more decimals than the server's money precision. A value longer
 * than 20 characters is not read.
 */
export function readAdjustment({ mode, value }: AdjustInput, precision: number): ReadAdjustment {
    const percent = mode === 'increasePercent' || mode === 'decreasePercent';
    const typed = scaled(value, percent ? undefined : precision);
    if (!typed) {
        return { ok: false, error: 'notANumber' };
    }
    const sign = mode.startsWith('increase') ? ONE : -ONE;
    const decimals = powerOfTen(typed.decimals);
    if (percent) {
        // p × (100 ± n) / 100, with n's decimals moved into the scale.
        const scale = HUNDRED * decimals;
        return { ok: true, adjustment: { factor: scale + sign * typed.units, addend: ZERO, scale } };
    }
    if (typed.decimals > precision) {
        return { ok: false, error: 'decimals' };
    }
    const minor = typed.units * powerOfTen(precision - typed.decimals);
    return { ok: true, adjustment: { factor: ONE, addend: sign * minor, scale: ONE } };
}

export type AdjustedPrice = { ok: true; price: number } | { ok: false; error: 'belowZero' | 'tooLarge' };

/**
 * The adjusted price in minor units, at the server's money precision. A result between two minor
 * units rounds to the nearer one, and a half rounds away from zero: 0.5 cents becomes 1 cent.
 * Prices are never below zero, so that is a half up. A result below zero is not a price.
 */
export function adjustPrice(price: number, { factor, addend, scale }: Adjustment): AdjustedPrice {
    const exact = BigInt(price) * factor + addend * scale;
    if (exact < ZERO) {
        return { ok: false, error: 'belowZero' };
    }
    const rounded = (TWO * exact + scale) / (TWO * scale);
    if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
        return { ok: false, error: 'tooLarge' };
    }
    return { ok: true, price: Number(rounded) };
}

/**
 * The change that sets a cell to an adjusted price, written as the editor writes a stored price:
 * `2099` at precision 2 is `20.99`. It is built from the digits, so no float is involved.
 */
export function adjustedChange(price: number, precision: number): DraftChange {
    const digits = String(price).padStart(precision + 1, '0');
    const value = precision ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}` : digits;
    return { kind: 'set', type: 'FIXED_PRICE', value };
}

/** What Adjust prices needs to know of a selected cell. */
export interface AdjustCell {
    /** Whether the cell takes a change. Read-only, "Not listed" and loading cells don't. */
    editable: boolean;
    /** What the cell holds itself: its draft's change, or its stored entry. */
    content: DraftChange | undefined;
    list: VariantPriceList;
}

/** A fixed price that Adjust prices changes: its cell, its price in minor units and its currency. */
export interface AdjustTarget<T> {
    cell: T;
    price: number;
    currencyCode: string;
}

/** The fixed prices among the selected cells, and how many selected cells are skipped. */
export interface AdjustTargets<T = unknown> {
    targets: Array<AdjustTarget<T>>;
    skipped: number;
}

/**
 * The fixed prices among the selected cells, in minor units, and how many cells are skipped: a
 * cell without a price of its own, a discount, a removal, a value that is not a price, or a cell
 * the role can't change.
 */
export function adjustTargets<T>(
    cells: T[],
    cellOf: (cell: T) => AdjustCell,
    precision: number,
): AdjustTargets<T> {
    const targets: Array<AdjustTarget<T>> = [];
    let skipped = 0;
    for (const cell of cells) {
        const { editable, content, list } = cellOf(cell);
        const parsed =
            editable && content?.kind === 'set' && content.type === 'FIXED_PRICE'
                ? parseValue(content, list, precision)
                : undefined;
        if (parsed?.ok) {
            targets.push({ cell, price: parsed.amount, currencyCode: list.currencyCode });
        } else {
            skipped++;
        }
    }
    return { targets, skipped };
}
