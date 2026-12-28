import { EntityManager, QueryRunner } from 'typeorm';

import type { RequestContext } from '../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../common/constants';

/**
 * The EntityManager of the transaction which the RequestContext is in, if any.
 */
export function getTransactionManager(ctx: RequestContext | undefined): EntityManager | undefined {
    return ctx && (ctx as any)[TRANSACTION_MANAGER_KEY];
}

/**
 * The QueryRunner of the transaction which the RequestContext is in, if that transaction is still
 * active. A context whose transaction has ended has none, so work which waits for the end of a
 * transaction runs at once.
 */
export function getActiveQueryRunner(ctx: RequestContext | undefined): QueryRunner | undefined {
    const queryRunner = getTransactionManager(ctx)?.queryRunner;
    return queryRunner?.isTransactionActive ? queryRunner : undefined;
}
