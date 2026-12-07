import { ID } from '@vendure/common/lib/shared-types';

// Small helpers shared by the parts of a Store merge.

/** An id as a string, for comparing ids of any EntityIdStrategy. `''` for null. @internal */
// eslint-disable-next-line @typescript-eslint/no-base-to-string -- an id is a string or a number
export const normalizeId = (id: unknown): string => (id == null ? '' : String(id));

/** A boolean column's value, as each driver returns it. @internal */
export const isTrue = (value: unknown): boolean =>
    value === true || value === 1 || value === '1' || value === 't';

/** A junction table of a many-to-many relation: its owner and inverse columns. @internal */
export interface Junction {
    table: string;
    owner: string;
    inverse: string;
}

/** @internal */
export function chunks<T>(values: T[], size = 500): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < values.length; i += size) {
        result.push(values.slice(i, i + size));
    }
    return result;
}

/** The code, or when it is taken, the code prefixed with the Store's code, and numbered if need be. @internal */
export function freeCode(taken: Set<string>, code: string, storeCode: string): string {
    if (!taken.has(code)) {
        return code;
    }
    const base = code.startsWith(`${storeCode}-`) ? code : `${storeCode}-${code}`;
    let candidate = base;
    for (let i = 2; taken.has(candidate); i++) {
        candidate = `${base}-${i}`;
    }
    return candidate;
}

/**
 * Whether the error is a database's unique (or primary key) violation: Postgres 23505, MySQL/MariaDB
 * 1062, SQLite SQLITE_CONSTRAINT_UNIQUE or SQLITE_CONSTRAINT_PRIMARYKEY. @internal
 */
export function isUniqueViolation(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const e = error as { driverError?: unknown; code?: unknown; errno?: unknown; message?: unknown };
    const driverError = (e.driverError ?? e) as { code?: unknown; errno?: unknown; message?: unknown };
    for (const candidate of [driverError, e]) {
        if (
            candidate.code === '23505' ||
            candidate.code === 'ER_DUP_ENTRY' ||
            candidate.errno === 1062 ||
            candidate.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
            candidate.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
        ) {
            return true;
        }
    }
    // sql.js and better-sqlite3 report only a message
    const message = [driverError.message, e.message].find(m => typeof m === 'string') ?? '';
    return /UNIQUE constraint failed|PRIMARY KEY constraint failed/.test(message);
}

export type { ID };
