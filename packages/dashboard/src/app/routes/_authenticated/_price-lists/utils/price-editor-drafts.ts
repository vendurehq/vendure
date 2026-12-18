import { formatOptionalMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';

import { allowsPercentage, type EntryRead } from '../../_product-variants/utils/variant-prices.js';
import type { VariantPriceList } from '../hooks/use-variant-price-lists.js';

export type EntryType = EntryRead['type'];

/** The key of a cell: its list, its variant and the quantity its entry starts at. */
export function cellKey(listId: string, variantId: string, minQuantity = 1) {
    return `${listId}:${variantId}:${minQuantity}`;
}

/** What an operator did to a cell: typed a value of a type, or removed the stored entry. */
export type DraftChange = { kind: 'set'; type: EntryType; value: string } | { kind: 'remove' };

/** A change to one entry that is not saved yet. */
export interface Draft {
    key: string;
    list: VariantPriceList;
    /** The variant, with the Stores that list it or have paused it. */
    variant: { id: string; name: string; storeIds: string[] };
    minQuantity: number;
    /** The entry as it was read, which the save expects to find unchanged. Undefined if there was none. */
    read: EntryRead | undefined;
    change: DraftChange;
}

/** The cell a draft belongs to, without the change. */
export type DraftCell = Omit<Draft, 'change'>;

/** Why a typed value is not a price. */
export type ValueError = 'notANumber' | 'decimals' | 'percentRange' | 'fixedOnly';

export type ParsedValue = { ok: true; amount: number } | { ok: false; error: ValueError };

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
export function decimalText(value: string, decimals: number | undefined): string | undefined {
    const commas = value.split(',').length - 1;
    const dots = value.split('.').length - 1;
    const grouped = (integer: string, separator: ',' | '.') =>
        THOUSANDS[separator].test(integer) ? integer.split(separator).join('') : undefined;
    if (commas && dots) {
        const point = value.lastIndexOf(',') > value.lastIndexOf('.') ? ',' : '.';
        const at = value.lastIndexOf(point);
        const integer = grouped(value.slice(0, at), point === ',' ? '.' : ',');
        return integer === undefined ? undefined : `${integer}.${value.slice(at + 1)}`;
    }
    if (commas > 1 || dots > 1) {
        return grouped(value, commas ? ',' : '.');
    }
    if (commas === 1) {
        const digits = value.length - value.indexOf(',') - 1;
        if (decimals !== undefined && (digits > decimals || (digits === 3 && decimals >= 3))) {
            return undefined;
        }
        return value.replace(',', '.');
    }
    return value;
}

/**
 * The amount of a typed value: minor units for a fixed price, or the percentage off. Zero is a
 * price. A discount is above 0% and at most 100%, and only lists that allow it take one.
 */
export function parseValue(
    change: { type: EntryType; value: string },
    list: VariantPriceList,
    precision: number,
): ParsedValue {
    const discount = change.type === 'PERCENTAGE_DISCOUNT';
    const value = decimalText(change.value.trim(), discount ? undefined : precision);
    if (value === undefined || !DECIMAL_NUMBER.test(value)) {
        return { ok: false, error: 'notANumber' };
    }
    const amount = Number(value);
    if (discount) {
        if (!allowsPercentage(list)) {
            return { ok: false, error: 'fixedOnly' };
        }
        return amount > 0 && amount <= 100 ? { ok: true, amount } : { ok: false, error: 'percentRange' };
    }
    if ((value.split('.')[1]?.length ?? 0) > precision) {
        return { ok: false, error: 'decimals' };
    }
    const minor = Math.round(amount * 10 ** precision);
    return Number.isSafeInteger(minor) ? { ok: true, amount: minor } : { ok: false, error: 'notANumber' };
}

/**
 * The change that a typed text makes. A trailing `%` makes it a discount. Without one the text
 * keeps the type of the cell, so a number typed into a discount is a discount.
 */
export function typedChange(text: string, cellType: EntryType): DraftChange {
    const value = text.trim();
    return value.endsWith('%')
        ? { kind: 'set', type: 'PERCENTAGE_DISCOUNT', value: value.slice(0, -1).trim() }
        : { kind: 'set', type: cellType, value };
}

/** The value of a stored entry as an operator types it. */
export function readValue(read: EntryRead, precision: number) {
    if (read.type === 'PERCENTAGE_DISCOUNT') {
        return read.percentage == null ? '' : String(read.percentage);
    }
    return formatOptionalMoneyInputValue(read.price, precision);
}

/**
 * The draft of a change to a cell, or undefined when the cell is left as it was read: the value
 * equals the stored one, or a removal finds nothing to remove.
 */
export function draftOf(cell: DraftCell, change: DraftChange, precision: number): Draft | undefined {
    const { read } = cell;
    if (change.kind === 'remove') {
        return read ? { ...cell, change } : undefined;
    }
    if (read && read.type === change.type) {
        const parsed = parseValue(change, cell.list, precision);
        const stored = read.type === 'FIXED_PRICE' ? read.price : read.percentage;
        if (parsed.ok && parsed.amount === stored) {
            return undefined;
        }
    }
    return { ...cell, change };
}

type Step = Array<{ key: string; before: Draft | undefined; after: Draft | undefined }>;

/** The drafts of the editor, and the steps that undo and redo whole actions. */
export interface DraftState {
    drafts: ReadonlyMap<string, Draft>;
    undo: readonly Step[];
    redo: readonly Step[];
}

/** Undo keeps this many actions. */
export const MAX_UNDO_STEPS = 100;

export const noDrafts: DraftState = { drafts: new Map(), undo: [], redo: [] };

/** Whether two drafts of a cell make the same change on the same read. */
export function sameDraft(a: Draft | undefined, b: Draft | undefined) {
    return JSON.stringify(a?.change) === JSON.stringify(b?.change) && a?.read === b?.read;
}

/**
 * One action of the operator: each cell gets its new draft, or loses it when the draft is
 * undefined. The action is one undo step, and it clears the steps to redo.
 */
export function applyDrafts(
    state: DraftState,
    changes: Array<{ key: string; draft: Draft | undefined }>,
): DraftState {
    const drafts = new Map(state.drafts);
    const step: Step = [];
    for (const { key, draft } of changes) {
        const before = drafts.get(key);
        if (sameDraft(before, draft)) {
            continue;
        }
        step.push({ key, before, after: draft });
        if (draft) {
            drafts.set(key, draft);
        } else {
            drafts.delete(key);
        }
    }
    if (!step.length) {
        return state;
    }
    return { drafts, undo: [...state.undo, step].slice(-MAX_UNDO_STEPS), redo: [] };
}

function replay(drafts: ReadonlyMap<string, Draft>, step: Step, side: 'before' | 'after') {
    const next = new Map(drafts);
    const ordered = side === 'before' ? [...step].reverse() : step;
    for (const item of ordered) {
        const draft = item[side];
        if (draft) {
            next.set(item.key, draft);
        } else {
            next.delete(item.key);
        }
    }
    return next;
}

/** Takes back the last action. Drafts only: a saved price stays saved. */
export function undoDrafts(state: DraftState): DraftState {
    const step = state.undo.at(-1);
    if (!step) {
        return state;
    }
    return {
        drafts: replay(state.drafts, step, 'before'),
        undo: state.undo.slice(0, -1),
        redo: [...state.redo, step],
    };
}

export function redoDrafts(state: DraftState): DraftState {
    const step = state.redo.at(-1);
    if (!step) {
        return state;
    }
    return {
        drafts: replay(state.drafts, step, 'after'),
        undo: [...state.undo, step],
        redo: state.redo.slice(0, -1),
    };
}

function mapSteps(steps: readonly Step[], map: (item: Step[number]) => Step[number] | undefined) {
    return steps
        .map(step => step.flatMap(item => map(item) ?? []))
        .filter(step => step.some(item => !sameDraft(item.before, item.after)));
}

/**
 * Drops the drafts of saved cells. Undo and redo forget those cells too, because a step back
 * would put a draft over the saved price that it was not based on.
 */
export function dropSaved(state: DraftState, saved: ReadonlySet<string>): DraftState {
    if (!saved.size) {
        return state;
    }
    const keep = (item: Step[number]) => (saved.has(item.key) ? undefined : item);
    return {
        drafts: new Map([...state.drafts].filter(([key]) => !saved.has(key))),
        undo: mapSteps(state.undo, keep),
        redo: mapSteps(state.redo, keep),
    };
}

/**
 * Puts drafts over the entries stored now, after someone else changed them. Each draft keeps its
 * change and expects the new entry. A draft that now equals what is stored, or removes an entry
 * that is gone, is dropped.
 */
export function rebaseDrafts(
    state: DraftState,
    reads: ReadonlyMap<string, EntryRead | undefined>,
    precision: number,
): DraftState {
    const rebase = (draft: Draft | undefined) => {
        if (!draft || !reads.has(draft.key)) {
            return draft;
        }
        const { change, ...cell } = draft;
        return draftOf({ ...cell, read: reads.get(draft.key) }, change, precision);
    };
    const drafts = new Map<string, Draft>();
    for (const [key, draft] of state.drafts) {
        const next = rebase(draft);
        if (next) {
            drafts.set(key, next);
        }
    }
    const map = (item: Step[number]) => ({ ...item, before: rebase(item.before), after: rebase(item.after) });
    return { drafts, undo: mapSteps(state.undo, map), redo: mapSteps(state.redo, map) };
}

/** The type that a value typed into a cell keeps without a `%`: that of its draft or stored entry. */
export function cellType(draft: Draft | undefined, read: EntryRead | undefined): EntryType {
    if (draft) {
        return draft.change.kind === 'set' ? draft.change.type : 'FIXED_PRICE';
    }
    return read?.type ?? 'FIXED_PRICE';
}
