import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../api/common/request-context';
import {
    TRANSACTION_ISOLATION_LEVEL_KEY,
    TRANSACTION_MANAGER_KEY,
    TRANSACTION_NO_RETRY_KEY,
} from '../common/constants';
import { ConfigService } from '../config/config.service';

import { EntityInterceptorRunner } from './entity-interceptor-runner';
import { TransactionStorage } from './transaction-storage';
import { TransactionSubscriber } from './transaction-subscriber';
import { TransactionWrapper } from './transaction-wrapper';

/**
 * A minimal stand-in for a TypeORM QueryRunner which records the transaction lifecycle, so a test
 * can assert that a retry actually rolled back and started a fresh transaction.
 */
function mockQueryRunner() {
    const calls: string[] = [];
    const self: any = {
        calls,
        isReleased: false,
        isTransactionActive: false,
        manager: {},
        connection: { createEntityManager: () => ({}) },
        data: {} as Record<string, unknown>,
        query: vi.fn(async (sql: string) => {
            calls.push(sql);
        }),
        startTransaction: vi.fn(async () => {
            calls.push('start');
            self.isTransactionActive = true;
        }),
        commitTransaction: vi.fn(async () => {
            calls.push('commit');
            self.isTransactionActive = false;
        }),
        rollbackTransaction: vi.fn(async () => {
            calls.push('rollback');
            self.isTransactionActive = false;
        }),
        release: vi.fn(async () => {
            calls.push('release');
            self.isReleased = true;
        }),
    };
    // Lets a nested executeInTransaction() inherit the runner, as TypeORM's manager would.
    self.manager.queryRunner = self;
    return self;
}

/** The runner the connection handed out last. */
let runner: any;
/** Every runner the connection handed out, in order. */
let runners: any[];

/**
 * A connection which hands out a new runner on each call, as a pooled driver does. With `shared`,
 * it hands out the same runner every time, as the SQLite drivers do.
 */
function mockConnection(type = 'postgres', isolationLevel?: string, { shared = false } = {}) {
    // Created up front, so that a test can stub the first runner before the transaction starts.
    runner = mockQueryRunner();
    runners = [runner];
    let handedOut = false;
    return {
        createQueryRunner: () => {
            if (handedOut && !shared) {
                runner = mockQueryRunner();
                runners.push(runner);
            }
            handedOut = true;
            return runner;
        },
        options: { type, isolationLevel },
    } as any;
}

let transactionSubscriber: { announceRollback: ReturnType<typeof vi.fn> };

let transactionStorage: TransactionStorage;

const withInterceptor = { entityInterceptors: [{ entities: [] }] };

function wrapper(entityOptions: Record<string, unknown> = {}) {
    transactionSubscriber = { announceRollback: vi.fn() };
    transactionStorage = new TransactionStorage();
    const configService = {
        entityOptions: { entityInterceptors: [], ...entityOptions },
    } as unknown as ConfigService;
    return new TransactionWrapper(
        configService,
        transactionSubscriber as unknown as TransactionSubscriber,
        transactionStorage,
        new EntityInterceptorRunner(configService, transactionStorage),
    );
}

function deadlock() {
    const err: any = new Error('deadlock detected');
    err.code = '40P01';
    return err;
}

describe('TransactionWrapper', () => {
    const ctx = RequestContext.empty();

    it('commits when the work succeeds', async () => {
        const connection = mockConnection();
        const result = await wrapper().executeInTransaction(
            ctx,
            async () => 'done',
            'auto',
            undefined,
            connection,
        );

        expect(result).toBe('done');
        expect(runner.calls).toEqual(['start', 'commit', 'release']);
    });

    it('rolls back and starts a new transaction before retrying a deadlock', async () => {
        const connection = mockConnection();
        let attempts = 0;
        const result = await wrapper().executeInTransaction(
            ctx,
            async () => {
                attempts++;
                if (attempts === 1) {
                    throw deadlock();
                }
                return 'done';
            },
            'auto',
            undefined,
            connection,
        );

        expect(result).toBe('done');
        expect(attempts).toBe(2);
        // The retry must not run on the transaction the database has already aborted.
        expect(runners.map(r => r.calls)).toEqual([
            ['start', 'rollback', 'release'],
            ['start', 'commit', 'release'],
        ]);
    });

    it('retries on a new QueryRunner, so that work left over from the failed attempt cannot write to the retry', async () => {
        const connection = mockConnection();
        const managers: any[] = [];
        await wrapper().executeInTransaction(
            ctx,
            async attemptCtx => {
                managers.push((attemptCtx as any)[TRANSACTION_MANAGER_KEY]);
                if (managers.length === 1) {
                    throw deadlock();
                }
                return 'done';
            },
            'auto',
            undefined,
            connection,
        );

        // A write still pending from the first attempt, e.g. one branch of a Promise.all, goes
        // through the first attempt's manager. Its runner is released, so the write fails instead
        // of landing in the retry's transaction and being committed with it.
        expect(managers[0].queryRunner).not.toBe(managers[1].queryRunner);
        expect(managers[0].queryRunner.isReleased).toBe(true);
    });

    it('throws the original error once the retry budget is spent', async () => {
        const connection = mockConnection();
        let attempts = 0;
        await expect(
            wrapper().executeInTransaction(
                ctx,
                async () => {
                    attempts++;
                    throw deadlock();
                },
                'auto',
                undefined,
                connection,
            ),
        ).rejects.toThrow('deadlock detected');

        // The initial attempt plus five retries.
        expect(attempts).toBe(6);
        expect(runners.every(r => r.isReleased)).toBe(true);
    });

    it('does not retry an error which is not retriable', async () => {
        const connection = mockConnection();
        let attempts = 0;
        await expect(
            wrapper().executeInTransaction(
                ctx,
                async () => {
                    attempts++;
                    throw new Error('bad input');
                },
                'auto',
                undefined,
                connection,
            ),
        ).rejects.toThrow('bad input');

        expect(attempts).toBe(1);
        expect(runner.calls).toEqual(['start', 'rollback', 'release']);
    });

    it('keeps the mark when a nested transaction runs after it', async () => {
        const connection = mockConnection();
        const w = wrapper();
        let attempts = 0;
        await expect(
            w.executeInTransaction(
                ctx,
                async innerCtx => {
                    attempts++;
                    // What PaymentService.createPayment() does: mark, call the provider, then
                    // record the payment in a nested transaction.
                    runner.data[TRANSACTION_NO_RETRY_KEY] = true;
                    await w.executeInTransaction(
                        innerCtx,
                        async () => 'saved',
                        'auto',
                        undefined,
                        connection,
                    );
                    throw deadlock();
                },
                'auto',
                undefined,
                connection,
            ),
        ).rejects.toThrow('deadlock detected');

        expect(attempts).toBe(1);
    });

    it('gives each attempt a fresh copy of the context', async () => {
        const connection = mockConnection();
        const seen: RequestContext[] = [];
        await wrapper().executeInTransaction(
            ctx,
            async attemptCtx => {
                seen.push(attemptCtx);
                if (seen.length === 1) {
                    throw deadlock();
                }
                return 'done';
            },
            'auto',
            undefined,
            connection,
        );

        // Request-scoped caches are keyed on the context, so a retry on the same object would see
        // what the rolled-back attempt had read.
        expect(seen).toHaveLength(2);
        expect(seen[1]).not.toBe(seen[0]);
        expect(seen[1]).not.toBe(ctx);
    });

    it('does not retry an attempt which was marked as unsafe to retry', async () => {
        const connection = mockConnection();
        let attempts = 0;
        await expect(
            wrapper().executeInTransaction(
                ctx,
                async () => {
                    attempts++;
                    // What TransactionalConnection.preventTransactionRetry() does, e.g. before a
                    // payment provider is called.
                    runner.data[TRANSACTION_NO_RETRY_KEY] = true;
                    throw deadlock();
                },
                'auto',
                undefined,
                connection,
            ),
        ).rejects.toThrow('deadlock detected');

        expect(attempts).toBe(1);
    });

    it('does not carry a mark over from an earlier transaction on the same runner', async () => {
        // SQLite drivers share one runner between transactions, so a mark set by one must not stop
        // the retry of the next.
        const connection = mockConnection('sqljs', undefined, { shared: true });
        const w = wrapper();
        await w.executeInTransaction(
            ctx,
            async () => {
                runner.data[TRANSACTION_NO_RETRY_KEY] = true;
                return 'charged';
            },
            'auto',
            undefined,
            connection,
        );
        runner.isReleased = false;
        let attempts = 0;
        const result = await w.executeInTransaction(
            ctx,
            async () => {
                attempts++;
                if (attempts === 1) {
                    throw deadlock();
                }
                return 'done';
            },
            'auto',
            undefined,
            connection,
        );

        expect(result).toBe('done');
        expect(attempts).toBe(2);
    });

    it('rethrows the original error and releases the connection when the rollback fails', async () => {
        const connection = mockConnection('mysql');
        runner.rollbackTransaction.mockImplementation(async () => {
            throw new Error('SAVEPOINT typeorm_1 does not exist');
        });
        await expect(
            wrapper().executeInTransaction(
                ctx,
                async () => {
                    throw new Error('bad input');
                },
                'auto',
                undefined,
                connection,
            ),
        ).rejects.toThrow('bad input');

        expect(runner.query).toHaveBeenCalledWith('ROLLBACK');
        expect(transactionSubscriber.announceRollback).toHaveBeenCalledWith(runner);
        expect(runner.release).toHaveBeenCalled();
    });

    describe('getRunningTransaction()', () => {
        it('returns nothing when no interceptor is configured', async () => {
            const connection = mockConnection();
            let seen: RequestContext | undefined;
            await wrapper().executeInTransaction(
                ctx,
                async () => {
                    seen = transactionStorage.getRunningTransaction(runner)?.ctx;
                },
                'auto',
                undefined,
                connection,
            );

            expect(seen).toBeUndefined();
        });

        it('returns the context of the work for its QueryRunner while the work runs', async () => {
            const connection = mockConnection();
            const w = wrapper(withInterceptor);
            let seen: Array<RequestContext | undefined> = [];
            let workCtx: RequestContext | undefined;
            await w.executeInTransaction(
                ctx,
                async c => {
                    workCtx = c;
                    seen = [
                        transactionStorage.getRunningTransaction(runner)?.ctx,
                        transactionStorage.getRunningTransaction(mockQueryRunner())?.ctx,
                    ];
                },
                'auto',
                undefined,
                connection,
            );

            expect(seen).toEqual([workCtx, undefined]);
            expect(transactionStorage.getRunningTransaction(runner)?.ctx).toBeUndefined();
        });

        it('returns nothing to code which the work started but which runs after the work ended', async () => {
            const connection = mockConnection('sqlite', undefined, { shared: true });
            const w = wrapper(withInterceptor);
            let afterWork: Promise<RequestContext | undefined> = Promise.resolve(undefined);
            await w.executeInTransaction(
                ctx,
                async () => {
                    afterWork = new Promise(resolve =>
                        setTimeout(() => resolve(transactionStorage.getRunningTransaction(runner)?.ctx), 10),
                    );
                },
                'auto',
                undefined,
                connection,
            );

            expect(await afterWork).toBeUndefined();
        });

        it('returns the context of the current attempt when the work is retried', async () => {
            const connection = mockConnection();
            const w = wrapper(withInterceptor);
            const seen: Array<{ found: RequestContext | undefined; ctx: RequestContext }> = [];
            await w.executeInTransaction(
                ctx,
                async c => {
                    seen.push({ found: transactionStorage.getRunningTransaction(runner)?.ctx, ctx: c });
                    if (seen.length === 1) {
                        throw deadlock();
                    }
                },
                'auto',
                undefined,
                connection,
            );

            expect(seen[1].found).toBe(seen[1].ctx);
            expect(seen[1].ctx).not.toBe(seen[0].ctx);
        });

        it('returns the context of a nested transaction inside it, and the outer one after it', async () => {
            const connection = mockConnection();
            const w = wrapper(withInterceptor);
            const seen: Record<string, RequestContext | undefined> = {};
            await w.executeInTransaction(
                ctx,
                async outer => {
                    seen.outer = outer;
                    await w.executeInTransaction(
                        outer,
                        async nested => {
                            seen.nested = nested;
                            seen.inNested = transactionStorage.getRunningTransaction(runner)?.ctx;
                        },
                        'auto',
                        undefined,
                        connection,
                    );
                    seen.afterNested = transactionStorage.getRunningTransaction(runner)?.ctx;
                },
                'auto',
                undefined,
                connection,
            );

            expect(seen.inNested).toBe(seen.nested);
            expect(seen.afterNested).toBe(seen.outer);
        });

        it('gives a nested transaction the API input of the transaction around it', async () => {
            const connection = mockConnection();
            const w = wrapper(withInterceptor);
            const apiInput = { apiType: 'admin' as const, operation: 'createTag', args: {} };
            let inNested: unknown;
            await w.executeInTransaction(
                ctx,
                outer =>
                    w.executeInTransaction(
                        outer,
                        async () => {
                            inNested = transactionStorage.getRunningTransaction(runner)?.apiInput;
                        },
                        'auto',
                        undefined,
                        connection,
                    ),
                'auto',
                undefined,
                connection,
                apiInput,
            );

            expect(inNested).toBe(apiInput);
        });

        it('returns the context of each request when two requests share a QueryRunner', async () => {
            const connection = mockConnection('sqlite', undefined, { shared: true });
            const w = wrapper(withInterceptor);
            let releaseFirst: () => void = () => undefined;
            const firstMayContinue = new Promise<void>(resolve => (releaseFirst = resolve));
            const seen: Record<string, RequestContext | undefined> = {};
            const works: Record<string, RequestContext | undefined> = {};

            const first = w.executeInTransaction(
                ctx,
                async c => {
                    works.first = c;
                    await firstMayContinue;
                    seen.first = transactionStorage.getRunningTransaction(runner)?.ctx;
                },
                'auto',
                undefined,
                connection,
            );
            await w.executeInTransaction(
                ctx,
                async c => {
                    works.second = c;
                    seen.second = transactionStorage.getRunningTransaction(runner)?.ctx;
                },
                'auto',
                undefined,
                connection,
            );
            releaseFirst();
            await first;

            expect(seen.first).toBe(works.first);
            expect(seen.second).toBe(works.second);
        });
    });

    describe('isolation level', () => {
        async function startedWith(type: string, requested?: any, configured?: any) {
            const connection = mockConnection(type);
            await wrapper(configured ? { transactionIsolationLevel: configured } : {}).executeInTransaction(
                ctx,
                async () => 'done',
                'auto',
                requested,
                connection,
            );
            return runner.startTransaction.mock.calls[0][0];
        }

        it('defaults to READ COMMITTED on MySQL and MariaDB', async () => {
            expect(await startedWith('mysql')).toBe('READ COMMITTED');
            expect(await startedWith('mariadb')).toBe('READ COMMITTED');
        });

        it('leaves the database default in place elsewhere', async () => {
            expect(await startedWith('postgres')).toBeUndefined();
            expect(await startedWith('sqljs')).toBeUndefined();
        });

        it('uses the configured level over the default', async () => {
            expect(await startedWith('mysql', undefined, 'REPEATABLE READ')).toBe('REPEATABLE READ');
            expect(await startedWith('postgres', undefined, 'SERIALIZABLE')).toBe('SERIALIZABLE');
        });

        it('keeps an isolation level set in dbConnectionOptions', async () => {
            const connection = mockConnection('mysql', 'SERIALIZABLE');
            await wrapper().executeInTransaction(ctx, async () => 'done', 'auto', undefined, connection);
            expect(runner.startTransaction.mock.calls[0][0]).toBe('SERIALIZABLE');
        });

        it('uses an explicitly requested level over the configured one', async () => {
            expect(await startedWith('mysql', 'SERIALIZABLE', 'REPEATABLE READ')).toBe('SERIALIZABLE');
        });

        it('records the level each transaction runs at on its QueryRunner, retries included', async () => {
            const connection = mockConnection('mysql');
            const recorded: unknown[] = [];
            await wrapper().executeInTransaction(
                ctx,
                async () => {
                    recorded.push(runner.data[TRANSACTION_ISOLATION_LEVEL_KEY]);
                    if (recorded.length === 1) {
                        throw deadlock();
                    }
                    return 'done';
                },
                'auto',
                'REPEATABLE READ',
                connection,
            );

            // TransactionalConnection.lockRow() reads it for requireReadCommitted.
            expect(recorded).toEqual(['REPEATABLE READ', 'REPEATABLE READ']);
        });

        it('keeps the level of the outer transaction when a nested one asks for another', async () => {
            const connection = mockConnection('mysql');
            const w = wrapper();
            let nestedLevel: unknown;
            await w.executeInTransaction(
                ctx,
                async outerCtx =>
                    w.executeInTransaction(
                        outerCtx,
                        async () => {
                            nestedLevel = runner.data[TRANSACTION_ISOLATION_LEVEL_KEY];
                        },
                        'auto',
                        'SERIALIZABLE',
                        connection,
                    ),
                'auto',
                undefined,
                connection,
            );

            // The nested transaction is a savepoint, which runs at the level of the transaction.
            expect(nestedLevel).toBe('READ COMMITTED');
        });
    });
});
