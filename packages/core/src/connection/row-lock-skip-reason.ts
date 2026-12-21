import { DataSource, QueryRunner } from 'typeorm';

/**
 * The databases on which row locks are taken. SQLite and sql.js support no row locks, and run
 * every write on a single connection.
 */
const ROW_LOCKING_DB_TYPES: string[] = ['postgres', 'aurora-postgres', 'mysql', 'mariadb', 'aurora-mysql'];

/**
 * Why a read takes no row lock:
 *
 * * `unsupported-database`: the database has no row locks (SQLite, sql.js). It runs every write on
 *   a single connection, so the race a lock would prevent cannot occur.
 * * `no-transaction`: no transaction is active. A lock taken in autocommit is released by the next
 *   statement and protects nothing, and this keeps read-only requests from taking locks at all.
 * * `isolation-level`: the lock was to serialize a read-modify-write, but the reads which follow it
 *   would not see what the previous holder committed (see `LockRowOptions.requireReadCommitted`).
 */
export type RowLockSkipReason = 'unsupported-database' | 'no-transaction' | 'isolation-level';

/**
 * The reason a read on the given connection takes no row lock, apart from the isolation level,
 * or undefined if it takes one. `TransactionalConnection.lockRow()` and `lockRows()` decide with it,
 * and so does every other locking read, so that all of them lock in the same cases.
 */
export function getRowLockSkipReason(
    dataSource: DataSource,
    queryRunner: QueryRunner | undefined,
): Exclude<RowLockSkipReason, 'isolation-level'> | undefined {
    if (!ROW_LOCKING_DB_TYPES.includes(dataSource.options.type)) {
        return 'unsupported-database';
    }
    // A query runner without an active transaction is that of a `@Transaction('manual')` context
    // whose transaction has not been started yet, or has already ended. TypeORM refuses a lock there.
    if (!queryRunner?.isTransactionActive) {
        return 'no-transaction';
    }
    return undefined;
}
