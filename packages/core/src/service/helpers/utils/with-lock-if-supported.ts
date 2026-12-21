import { ObjectLiteral, QueryRunner, SelectQueryBuilder } from 'typeorm';

import { getRowLockSkipReason } from '../../../connection/row-lock-skip-reason';

/**
 * Runs the query as a locking read (`SELECT ... FOR UPDATE` / `FOR SHARE`) where
 * `TransactionalConnection.lockRow()` would take a lock, and as a plain read elsewhere: on
 * databases without row locks, and outside a transaction. SQLite is the case in point for the
 * first: it serializes writes itself, so the plain read is safe there. Outside a transaction a
 * lock would be released as soon as the read returns, so it could not keep the read and a later
 * write consistent anyway. The GraphQL mutations which depend on the lock run inside a
 * transaction; a plugin calling the same service method outside one gets the unlocked behaviour
 * rather than an error.
 *
 * Use `lockRow()` or `lockRows()` where they fit. This is for a shared lock, or a read with joins
 * or selected columns, which they do not take. The query builder must come from the repository of
 * the context, so that it runs in its transaction.
 *
 * A locking read also reads the latest committed rows. Under REPEATABLE READ (the MySQL and
 * MariaDB default) a plain read inside a transaction sees the snapshot taken at the
 * transaction's first read, and would miss a concurrent transaction's committed write even
 * after a lock has been acquired.
 */
export async function withLockIfSupported<E extends ObjectLiteral, T>(
    qb: SelectQueryBuilder<E>,
    lockMode: 'pessimistic_read' | 'pessimistic_write',
    run: (qb: SelectQueryBuilder<E>) => Promise<T>,
): Promise<T> {
    // The query runner which the query builder runs on: that of the transaction of the repository
    // it came from, or none. TypeORM declares it protected, but reads it the same way to run it.
    const { queryRunner } = qb as unknown as { queryRunner?: QueryRunner };
    return getRowLockSkipReason(qb.connection, queryRunner) ? run(qb) : run(qb.clone().setLock(lockMode));
}
