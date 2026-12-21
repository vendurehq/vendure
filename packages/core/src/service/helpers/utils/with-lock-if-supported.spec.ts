import { SelectQueryBuilder } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import { withLockIfSupported } from './with-lock-if-supported';

function fakeQueryBuilder(type: string, isTransactionActive: boolean | undefined) {
    const locked = { locked: true };
    const qb = {
        connection: { options: { type } },
        queryRunner: isTransactionActive === undefined ? undefined : { isTransactionActive },
        clone: () => ({ setLock: vi.fn(() => locked) }),
    } as unknown as SelectQueryBuilder<any>;
    return { qb, locked };
}

describe('withLockIfSupported()', () => {
    it.each(['postgres', 'mysql', 'mariadb'])(
        'runs the query as a locking read in a %s transaction',
        async type => {
            const { qb, locked } = fakeQueryBuilder(type, true);
            const run = vi.fn(async (q: any) => (q === locked ? 'locked' : 'plain'));

            await expect(withLockIfSupported(qb, 'pessimistic_read', run)).resolves.toBe('locked');
        },
    );

    it.each([
        ['the database has no row locks', fakeQueryBuilder('sqljs', true)],
        ['no transaction is open', fakeQueryBuilder('postgres', undefined)],
        ['the transaction is not active', fakeQueryBuilder('mysql', false)],
    ])('runs a plain read when %s', async (_, { qb }) => {
        const run = vi.fn(async (q: any) => (q === qb ? 'plain' : 'locked'));

        await expect(withLockIfSupported(qb, 'pessimistic_write', run)).resolves.toBe('plain');
    });

    it('rethrows an error of the locking read', async () => {
        const { qb } = fakeQueryBuilder('postgres', true);
        const run = vi.fn(async () => {
            throw new Error('connection lost');
        });

        await expect(withLockIfSupported(qb, 'pessimistic_read', run)).rejects.toThrow('connection lost');
    });
});
