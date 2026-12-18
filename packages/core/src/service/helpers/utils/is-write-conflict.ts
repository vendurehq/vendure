/**
 * The errors with which a database rejects a transaction which raced another one writing the same
 * rows: a unique violation (Postgres, MySQL and MariaDB, SQLite), a deadlock (Postgres, MySQL and
 * MariaDB), and MariaDB's "Record has changed since last read" under snapshot isolation.
 *
 * @internal
 */
export function isWriteConflict(e: unknown): boolean {
    const error = e as { message?: string; driverError?: unknown };
    const driverError = (error?.driverError ?? error) as { code?: string; errno?: number };
    return (
        ['23505', '40P01', '40001', 'ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_CHECKREAD'].includes(
            driverError?.code ?? '',
        ) ||
        [1062, 1213, 1020].includes(driverError?.errno ?? 0) ||
        /UNIQUE constraint failed|duplicate key/i.test(error?.message ?? '')
    );
}
