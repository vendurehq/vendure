import { CustomFieldConfig } from './generated-types';
import { ID } from './shared-types';

/**
 * Predicate with type guard, used to filter out null or undefined values
 * in a filter operation.
 */
export function notNullOrUndefined<T>(val: T | undefined | null): val is T {
    return val !== undefined && val !== null;
}

/**
 * Used in exhaustiveness checks to assert a codepath should never be reached.
 */
export function assertNever(value: never): never {
    throw new Error(`Expected never, got ${typeof value} (${JSON.stringify(value)})`);
}

/**
 * Simple object check.
 * From https://stackoverflow.com/a/34749873/772859
 */
export function isObject(item: any): item is object {
    return item && typeof item === 'object' && !Array.isArray(item);
}

/**
 * Splits an array into consecutive slices of at most `size` items, in order.
 * Used to keep the number of parameters in a single `IN (...)` query bounded.
 * A non-positive or non-finite `size` is rejected, because it would never advance.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
    if (!Number.isInteger(size) || size < 1) {
        throw new RangeError(`chunk size must be a positive integer, got ${size}`);
    }
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        result.push(items.slice(i, i + size));
    }
    return result;
}

/**
 * Whether the value is a non-null object which is not an array, narrowed so its keys can be
 * read. Unlike {@link isObject} it returns a boolean, and it accepts class instances too.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isClassInstance(item: any): boolean {
    // Even if item is an object, it might not have a constructor as in the
    // case when it is a null-prototype object, i.e. created using `Object.create(null)`.
    return isObject(item) && item.constructor && item.constructor.name !== 'Object';
}

type NumericPropsOf<T> = {
    [K in keyof T]: T[K] extends number ? K : never;
}[keyof T];

// homomorphic helper type
// From https://stackoverflow.com/a/56140392/772859
type NPO<T, KT extends keyof T> = {
    [K in KT]: T[K] extends string | number | boolean
        ? T[K]
        : T[K] extends Array<infer A>
          ? Array<OnlyNumerics<A>>
          : OnlyNumerics<T[K]>;
};

// quick abort if T is a function or primitive
// otherwise pass to a homomorphic helper type
type OnlyNumerics<T> = NPO<T, NumericPropsOf<T>>;

/**
 * Adds up all the values of a given numeric property of a list of objects.
 */
export function summate<T extends OnlyNumerics<T>>(
    items: T[] | undefined | null,
    prop: keyof OnlyNumerics<T>,
): number {
    return (items || []).reduce((sum, i) => sum + (i[prop] as unknown as number), 0);
}

/**
 * Given an array of option arrays `[['red, 'blue'], ['small', 'large']]`, this method returns a new array
 * containing all the combinations of those options:
 *
 * @example
 * ```
 * generateAllCombinations([['red, 'blue'], ['small', 'large']]);
 * // =>
 * // [
 * //  ['red', 'small'],
 * //  ['red', 'large'],
 * //  ['blue', 'small'],
 * //  ['blue', 'large'],
 * // ]
 */
export function generateAllCombinations<T>(
    optionGroups: T[][],
    combination: T[] = [],
    k: number = 0,
    output: T[][] = [],
): T[][] {
    if (k === 0) {
        optionGroups = optionGroups.filter(g => 0 < g.length);
    }
    if (k === optionGroups.length) {
        output.push(combination);
        return [];
    } else {
        /* eslint-disable @typescript-eslint/prefer-for-of */
        for (let i = 0; i < optionGroups[k].length; i++) {
            generateAllCombinations(optionGroups, combination.concat(optionGroups[k][i]), k + 1, output);
        }
        /* eslint-enable @typescript-eslint/prefer-for-of */
        return output;
    }
}

/**
 * @description
 * Returns the input field name of a custom field, taking into account that "relation" type custom
 * field inputs are suffixed with "Id" or "Ids".
 */
export function getGraphQlInputName(config: { name: string; type: string; list?: boolean }): string {
    if (config.type === 'relation') {
        return config.list === true ? `${config.name}Ids` : `${config.name}Id`;
    } else {
        return config.name;
    }
}

/**
 * The key to use for an ID in a `Set` or `Map`: ids may arrive as strings or numbers, and
 * `"1"` and `1` name the same row.
 */
export function idKey(id: ID): string {
    return String(id);
}

/**
 * Returns the ids without duplicates, keeping the first of each and the order given. Ids are
 * compared as `idsAreEqual()` of `@vendure/core` does, so `"1"` and `1` are the same id.
 */
export function uniqueIds<T extends ID>(ids: Iterable<T>): T[] {
    const seen = new Set<string>();
    const result: T[] = [];
    for (const id of ids) {
        const key = idKey(id);
        if (!seen.has(key)) {
            seen.add(key);
            result.push(id);
        }
    }
    return result;
}

const NUMERIC_ID = /^\d+$/;

/**
 * Orders ids for a deterministic sort: ids made of digits by their numeric value (`9` before
 * `10`), and any other id (e.g. a UUID) by its code points. Digit strings are compared without
 * converting to a number, so ids beyond `Number.MAX_SAFE_INTEGER` keep their order. The order is
 * not locale-aware, and a leading zero counts as part of an id's length.
 *
 * A database uses one id strategy, so the two kinds are not mixed. Where the order decides which
 * row lock is taken first, use `compareIdsForLockOrder` of `@vendure/core` instead, as its order
 * must never change.
 */
export function compareIds(a: ID, b: ID): number {
    const idA = idKey(a);
    const idB = idKey(b);
    if (NUMERIC_ID.test(idA) && NUMERIC_ID.test(idB) && idA.length !== idB.length) {
        return idA.length - idB.length;
    }
    return idA < idB ? -1 : idA > idB ? 1 : 0;
}
