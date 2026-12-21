import { describe, expect, it } from 'vitest';

import {
    isDeadlockOrSerializationFailure,
    isForeignKeyViolation,
    isUniqueViolation,
    isWriteConflict,
} from './db-errors';

describe('isUniqueViolation()', () => {
    it('recognises a Postgres unique violation by code', () => {
        expect(isUniqueViolation({ code: '23505', message: 'anything' })).toBe(true);
    });

    it('recognises a Postgres unique violation by message', () => {
        expect(
            isUniqueViolation({
                message: 'duplicate key value violates unique constraint "UQ_dcc35f0d2b8d422634e878b813c"',
            }),
        ).toBe(true);
    });

    it('recognises a MySQL/MariaDB duplicate entry by code, errno, and nested driverError', () => {
        expect(isUniqueViolation({ code: 'ER_DUP_ENTRY', message: "Duplicate entry 'de-21'" })).toBe(true);
        expect(isUniqueViolation({ errno: 1062, message: "Duplicate entry 'de-21'" })).toBe(true);
        expect(
            isUniqueViolation({
                message: 'query failed',
                driverError: { code: 'ER_DUP_ENTRY', errno: 1062 },
            }),
        ).toBe(true);
    });

    it('recognises a better-sqlite3 unique violation by code', () => {
        expect(
            isUniqueViolation({
                code: 'SQLITE_CONSTRAINT_UNIQUE',
                message:
                    'UNIQUE constraint failed: product_translation.languageCode, product_translation.baseId',
            }),
        ).toBe(true);
    });

    it('recognises sqlite3 and sql.js unique violations by message', () => {
        // sqlite3 reports the generic constraint code plus the specific message
        expect(
            isUniqueViolation({
                code: 'SQLITE_CONSTRAINT',
                errno: 19,
                message: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: product_translation.languageCode',
            }),
        ).toBe(true);
        // sql.js reports no code at all
        expect(
            isUniqueViolation({
                message:
                    'UNIQUE constraint failed: product_translation.languageCode, product_translation.baseId',
            }),
        ).toBe(true);
    });

    it('does not treat a bare SQLITE_CONSTRAINT code as a unique violation', () => {
        expect(
            isUniqueViolation({
                code: 'SQLITE_CONSTRAINT',
                errno: 19,
                message: 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed',
            }),
        ).toBe(false);
        expect(
            isUniqueViolation({
                code: 'SQLITE_CONSTRAINT',
                message: 'SQLITE_CONSTRAINT: NOT NULL constraint failed: product_translation.name',
            }),
        ).toBe(false);
    });

    it('does not treat other constraint violations as unique violations', () => {
        expect(isUniqueViolation({ code: '23503', message: 'violates foreign key constraint' })).toBe(false);
        expect(isUniqueViolation({ errno: 1452, message: 'Cannot add or update a child row' })).toBe(false);
    });

    it('does not match on the word "unique" alone', () => {
        expect(isUniqueViolation({ message: 'column "unique_slug" does not exist' })).toBe(false);
        expect(isUniqueViolation({ message: 'Unique index IDX_foo could not be created' })).toBe(false);
    });

    it('does not match messages which only mention a key or constraint', () => {
        for (const message of [
            'ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint',
            "Duplicate key name 'IDX_foo'",
        ]) {
            expect(isUniqueViolation({ message })).toBe(false);
            expect(isUniqueViolation({ code: 'ER_DUP_KEYNAME', errno: 1061, message })).toBe(false);
        }
    });

    it('handles non-error inputs', () => {
        expect(isUniqueViolation(undefined)).toBe(false);
        expect(isUniqueViolation(null)).toBe(false);
        expect(isUniqueViolation(new Error('connection lost'))).toBe(false);
    });
});

describe('isForeignKeyViolation()', () => {
    it('recognises foreign key violations across drivers', () => {
        expect(isForeignKeyViolation({ code: '23503', message: 'x' })).toBe(true);
        expect(isForeignKeyViolation({ errno: 1451, message: 'x' })).toBe(true);
        expect(isForeignKeyViolation({ errno: 1452, message: 'x' })).toBe(true);
        expect(isForeignKeyViolation({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY', message: 'x' })).toBe(true);
        expect(isForeignKeyViolation({ message: 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed' })).toBe(
            true,
        );
    });

    it('recognises MySQL and MariaDB foreign key violations by code name, whatever the message', () => {
        for (const code of ['ER_ROW_IS_REFERENCED_2', 'ER_NO_REFERENCED_ROW_2']) {
            expect(isForeignKeyViolation({ code, message: 'query failed' })).toBe(true);
            expect(isForeignKeyViolation({ message: 'query failed', driverError: { code } })).toBe(true);
        }
    });

    it('does not treat unique violations as foreign key violations', () => {
        expect(isForeignKeyViolation({ code: '23505', message: 'violates unique constraint' })).toBe(false);
        expect(isForeignKeyViolation({ code: 'ER_DUP_ENTRY', message: 'Duplicate entry' })).toBe(false);
        expect(isForeignKeyViolation({ message: 'UNIQUE constraint failed: t.col' })).toBe(false);
    });
});

// What each driver reports, as the error TypeORM throws (a QueryFailedError which keeps the
// driver's error as `driverError` and copies its fields) and as the driver's own error.
const wrap = (driverError: Record<string, unknown>, message = 'query failed') => ({
    message,
    ...driverError,
    driverError,
});

const postgres = {
    unique: { code: '23505', message: 'duplicate key value violates unique constraint "UQ_x"' },
    foreignKey: { code: '23503', message: 'violates foreign key constraint "FK_x"' },
    deadlock: { code: '40P01', message: 'deadlock detected' },
    serialization: { code: '40001', message: 'could not serialize access due to concurrent update' },
};
const mysql = {
    unique: { code: 'ER_DUP_ENTRY', errno: 1062, message: "Duplicate entry 'x' for key 'UQ_x'" },
    foreignKey: {
        code: 'ER_ROW_IS_REFERENCED_2',
        errno: 1451,
        message: 'Cannot delete or update a parent row: a foreign key constraint fails',
    },
    deadlock: { code: 'ER_LOCK_DEADLOCK', errno: 1213, message: 'Deadlock found when trying to get lock' },
    checkRead: {
        code: 'ER_CHECKREAD',
        errno: 1020,
        message: "Record has changed since last read in table 't'",
    },
};
const betterSqlite3 = {
    unique: { code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: t.a' },
    primaryKey: { code: 'SQLITE_CONSTRAINT_PRIMARYKEY', message: 'UNIQUE constraint failed: t.id' },
    foreignKey: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY', message: 'FOREIGN KEY constraint failed' },
};
const sqlite3 = {
    unique: {
        code: 'SQLITE_CONSTRAINT',
        errno: 19,
        message: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: t.a',
    },
    foreignKey: {
        code: 'SQLITE_CONSTRAINT',
        errno: 19,
        message: 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed',
    },
};
const sqlJs = {
    unique: { message: 'UNIQUE constraint failed: t.a' },
    primaryKey: { message: 'PRIMARY KEY constraint failed: t.id' },
    foreignKey: { message: 'FOREIGN KEY constraint failed' },
};

const inBothShapes = (fields: Record<string, unknown>) => [fields, wrap(fields, 'query failed')];

describe.each([
    ['Postgres', postgres.unique, postgres.foreignKey],
    ['MySQL and MariaDB', mysql.unique, mysql.foreignKey],
    ['better-sqlite3', betterSqlite3.unique, betterSqlite3.foreignKey],
    ['sqlite3', sqlite3.unique, sqlite3.foreignKey],
    ['sql.js', sqlJs.unique, sqlJs.foreignKey],
])('constraint violations of %s', (_driver, unique, foreignKey) => {
    it.each(inBothShapes(unique))('classifies a unique violation (%#)', error => {
        expect(isUniqueViolation(error)).toBe(true);
        expect(isForeignKeyViolation(error)).toBe(false);
        expect(isWriteConflict(error)).toBe(true);
        expect(isDeadlockOrSerializationFailure(error)).toBe(false);
    });

    it.each(inBothShapes(foreignKey))('classifies a foreign key violation (%#)', error => {
        expect(isForeignKeyViolation(error)).toBe(true);
        expect(isUniqueViolation(error)).toBe(false);
        expect(isWriteConflict(error)).toBe(false);
    });
});

describe('primary key violations', () => {
    it.each([...inBothShapes(betterSqlite3.primaryKey), ...inBothShapes(sqlJs.primaryKey)])(
        'are unique violations (%#)',
        error => {
            expect(isUniqueViolation(error)).toBe(true);
        },
    );
});

describe('isDeadlockOrSerializationFailure()', () => {
    it.each([
        ['Postgres deadlock', postgres.deadlock],
        ['Postgres serialization failure', postgres.serialization],
        ['MySQL and MariaDB deadlock', mysql.deadlock],
        ['Postgres deadlock by condition name', { code: 'deadlock_detected' }],
        ['MySQL deadlock by errno alone', { errno: 1213 }],
    ])('recognises a %s', (_name, fields) => {
        for (const error of inBothShapes(fields)) {
            expect(isDeadlockOrSerializationFailure(error)).toBe(true);
            expect(isWriteConflict(error)).toBe(true);
        }
    });

    it('does not retry errors a fresh attempt would hit again', () => {
        for (const fields of [
            postgres.unique,
            postgres.foreignKey,
            mysql.unique,
            mysql.checkRead,
            { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 },
            { code: 'ECONNRESET' },
        ]) {
            for (const error of inBothShapes(fields)) {
                expect(isDeadlockOrSerializationFailure(error)).toBe(false);
            }
        }
    });

    it('handles non-error inputs', () => {
        expect(isDeadlockOrSerializationFailure(undefined)).toBe(false);
        expect(isDeadlockOrSerializationFailure(null)).toBe(false);
        expect(isDeadlockOrSerializationFailure('40001')).toBe(false);
    });
});

describe('isWriteConflict()', () => {
    it('includes the MariaDB "Record has changed since last read" error, which is no deadlock', () => {
        for (const error of inBothShapes(mysql.checkRead)) {
            expect(isWriteConflict(error)).toBe(true);
            expect(isDeadlockOrSerializationFailure(error)).toBe(false);
            expect(isUniqueViolation(error)).toBe(false);
        }
    });

    it('does not take unrelated errors for a conflict', () => {
        expect(isWriteConflict(new Error('connection lost'))).toBe(false);
        expect(
            isWriteConflict({ code: 'SQLITE_CONSTRAINT', message: 'NOT NULL constraint failed: t.a' }),
        ).toBe(false);
        expect(isWriteConflict(undefined)).toBe(false);
    });

    it('reads the error given when the driver error carries nothing', () => {
        expect(isWriteConflict({ driverError: {}, code: '23505' })).toBe(true);
    });
});
