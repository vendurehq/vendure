import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';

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
 * the context, so that it runs in its transaction, which decides the lock as it does for
 * `lockRows()`.
 *
 * A locking read also reads the latest committed rows. Under REPEATABLE READ (the MySQL and
 * MariaDB default) a plain read inside a transaction sees the snapshot taken at the
 * transaction's first read, and would miss a concurrent transaction's committed write even
 * after a lock has been acquired.
 */
export async function withLockIfSupported<E extends ObjectLiteral, T>(
    ctx: RequestContext,
    connection: TransactionalConnection,
    qb: SelectQueryBuilder<E>,
    lockMode: 'pessimistic_read' | 'pessimistic_write',
    run: (qb: SelectQueryBuilder<E>) => Promise<T>,
): Promise<T> {
    return connection.getRowLockSkipReason(ctx) ? run(qb) : run(qb.clone().setLock(lockMode));
}
