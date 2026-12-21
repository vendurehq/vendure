import { SelectQueryBuilder } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RowLockSkipReason } from '../../../connection/row-lock-skip-reason';
import { TransactionalConnection } from '../../../connection/transactional-connection';

import { withLockIfSupported } from './with-lock-if-supported';

const ctx = RequestContext.empty();

function fakeLock(skipReason: RowLockSkipReason | undefined) {
    const locked = { locked: true };
    const setLock = vi.fn(() => locked);
    const qb = { clone: () => ({ setLock }) } as unknown as SelectQueryBuilder<any>;
    const getRowLockSkipReason = vi.fn(() => skipReason);
    const connection = { getRowLockSkipReason } as unknown as TransactionalConnection;
    return { qb, locked, setLock, connection, getRowLockSkipReason };
}

describe('withLockIfSupported()', () => {
    it('runs the query as a locking read when lockRows() would take a lock', async () => {
        const { qb, locked, setLock, connection, getRowLockSkipReason } = fakeLock(undefined);
        const run = vi.fn(async (q: any) => (q === locked ? 'locked' : 'plain'));

        await expect(withLockIfSupported(ctx, connection, qb, 'pessimistic_read', run)).resolves.toBe(
            'locked',
        );
        expect(setLock).toHaveBeenCalledWith('pessimistic_read');
        expect(getRowLockSkipReason).toHaveBeenCalledWith(ctx);
    });

    it.each(['unsupported-database', 'no-transaction'] as const)(
        'runs a plain read when the lock is skipped for %s',
        async reason => {
            const { qb, connection } = fakeLock(reason);
            const run = vi.fn(async (q: any) => (q === qb ? 'plain' : 'locked'));

            await expect(withLockIfSupported(ctx, connection, qb, 'pessimistic_write', run)).resolves.toBe(
                'plain',
            );
        },
    );

    it('rethrows an error of the locking read', async () => {
        const { qb, connection } = fakeLock(undefined);
        const run = vi.fn(async () => {
            throw new Error('connection lost');
        });

        await expect(withLockIfSupported(ctx, connection, qb, 'pessimistic_read', run)).rejects.toThrow(
            'connection lost',
        );
    });
});
