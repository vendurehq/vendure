/**
 * Classifies the errors which a database driver raises.
 *
 * TypeORM wraps the error of the driver in a `QueryFailedError`, which keeps the driver's own
 * error as `driverError` and copies its fields onto itself. A caller may also hold the driver's
 * error itself. Every classifier therefore looks at the `driverError` and at the error given,
 * reads the same fields from each, and matches when either does.
 *
 * | Condition                  | Postgres                | MySQL / MariaDB                         | SQLite                                                |
 * | -------------------------- | ----------------------- | --------------------------------------- | ----------------------------------------------------- |
 * | unique violation           | `23505`                 | `ER_DUP_ENTRY`, errno 1062              | `SQLITE_CONSTRAINT_UNIQUE`, `SQLITE_CONSTRAINT_PRIMARYKEY`, or the message `UNIQUE constraint failed` |
 * | foreign key violation      | `23503`                 | errno 1451 and 1452                     | `SQLITE_CONSTRAINT_FOREIGNKEY`, or the message `FOREIGN KEY constraint failed` |
 * | deadlock                   | `40P01`                 | `ER_LOCK_DEADLOCK`, errno 1213          | (none)                                                |
 * | serialization failure      | `40001`                 | `ER_LOCK_DEADLOCK`                      | (none)                                                |
 * | row changed since the read | (none)                  | `ER_CHECKREAD`, errno 1020 (MariaDB)    | (none)                                                |
 *
 * The sqlite3 and sql.js drivers report only a generic `SQLITE_CONSTRAINT` code (or none), which
 * also covers not-null and check failures, so the specific kinds are told apart by message.
 */

interface DriverErrorFields {
    code?: unknown;
    errno?: unknown;
    message?: unknown;
}

/** The driver's error and the error given, without repeating one that is both. */
function candidatesOf(error: unknown): DriverErrorFields[] {
    if (!error || typeof error !== 'object') {
        return [];
    }
    const given = error as DriverErrorFields & { driverError?: unknown };
    const driverError = given.driverError;
    return driverError && typeof driverError === 'object' && driverError !== given
        ? [driverError, given]
        : [given];
}

function hasCode(error: unknown, codes: ReadonlyArray<string | number>): boolean {
    return candidatesOf(error).some(
        candidate =>
            (candidate.code !== undefined && codes.includes(candidate.code as string | number)) ||
            (candidate.errno !== undefined && codes.includes(candidate.errno as number)),
    );
}

function messageMatches(error: unknown, pattern: RegExp): boolean {
    return candidatesOf(error).some(
        candidate => typeof candidate.message === 'string' && pattern.test(candidate.message),
    );
}

/**
 * Whether the error is a unique (or primary key) violation, on any supported database.
 * A bare `SQLITE_CONSTRAINT` code is deliberately not matched: it also covers foreign key,
 * not-null and check constraint failures.
 */
export function isUniqueViolation(error: unknown): boolean {
    return (
        hasCode(error, [
            '23505',
            'ER_DUP_ENTRY',
            1062,
            'SQLITE_CONSTRAINT_UNIQUE',
            'SQLITE_CONSTRAINT_PRIMARYKEY',
        ]) ||
        messageMatches(
            error,
            /UNIQUE constraint failed|PRIMARY KEY constraint failed|violates unique constraint|duplicate key value/i,
        )
    );
}

/**
 * Whether the error is a foreign key violation, on any supported database.
 */
export function isForeignKeyViolation(error: unknown): boolean {
    return (
        hasCode(error, [
            '23503',
            'ER_ROW_IS_REFERENCED_2',
            'ER_NO_REFERENCED_ROW_2',
            1451,
            1452,
            'SQLITE_CONSTRAINT_FOREIGNKEY',
        ]) || messageMatches(error, /\bforeign key\b/i)
    );
}

/**
 * Whether the database rejected a transaction with an error which a fresh attempt of the same
 * work can be expected to get past: a deadlock, or a failure to serialize it against a concurrent
 * transaction, which arises at SERIALIZABLE and on Postgres at REPEATABLE READ. MySQL and MariaDB
 * report both as `ER_LOCK_DEADLOCK`.
 *
 * `TransactionWrapper` retries the transactions it owns on these errors, so code which catches
 * errors inside a transaction must rethrow them.
 */
export function isDeadlockOrSerializationFailure(error: unknown): boolean {
    // node-postgres puts the SQLSTATE in `code`, so a deadlock arrives as '40P01'. The condition
    // name is matched too, in case a driver reports it that way.
    return hasCode(error, ['40P01', 'deadlock_detected', '40001', 'ER_LOCK_DEADLOCK', 1213]);
}

/**
 * Whether the error is the way a database rejects a transaction which raced another one writing
 * the same rows: a unique violation, a deadlock or serialization failure, or MariaDB's "Record
 * has changed since last read" under snapshot isolation.
 */
export function isWriteConflict(error: unknown): boolean {
    return (
        isUniqueViolation(error) ||
        isDeadlockOrSerializationFailure(error) ||
        hasCode(error, ['ER_CHECKREAD', 1020])
    );
}
