import { Permission } from '@vendure/common/lib/generated-types';
import { TransactionCommitEvent, TransactionRollbackEvent, UpdateEvent } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Logger } from '../../config/logger/vendure-logger';
import { NoopSessionCacheStrategy } from '../../config/session-cache/noop-session-cache-strategy';
import { CachedSession, SessionCacheStrategy } from '../../config/session-cache/session-cache-strategy';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { Order } from '../../entity/order/order.entity';
import { Role } from '../../entity/role/role.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';
import { AuthenticatedSession } from '../../entity/session/authenticated-session.entity';
import { User } from '../../entity/user/user.entity';

import { SessionService } from './session.service';

function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

// #5625: preserve committed session state and the existing cache completion behavior.
describe('SessionService active order caching', () => {
    let service: SessionService;
    let createService: (strategy: SessionCacheStrategy) => SessionService;
    let row: AnonymousSession;
    let cache: Map<string, CachedSession>;
    let cacheStrategy: {
        get: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
        clear: ReturnType<typeof vi.fn>;
    };
    let primaryRead: ReturnType<typeof vi.fn>;
    let createQueryRunner: ReturnType<typeof vi.fn>;
    let release: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        cache = new Map();
        row = new AnonymousSession({
            id: 1,
            token: 'session-token',
            expires: new Date(Date.now() + 3_600_000),
            invalidated: false,
            activeOrderId: 123,
            activeOrder: new Order({ id: 123 }),
        });
        cacheStrategy = {
            get: vi.fn((token: string) => Promise.resolve(cache.get(token))),
            set: vi.fn((session: CachedSession) => {
                cache.set(session.token, session);
                return Promise.resolve();
            }),
            delete: vi.fn((token: string) => {
                cache.delete(token);
                return Promise.resolve();
            }),
            clear: vi.fn(() => {
                cache.clear();
                return Promise.resolve();
            }),
        };
        primaryRead = vi.fn(() => Promise.resolve(new AnonymousSession(row)));
        function queryBuilder(getOne: () => Promise<AnonymousSession>) {
            return {
                leftJoinAndSelect() {
                    return this;
                },
                where() {
                    return this;
                },
                andWhere() {
                    return this;
                },
                getOne,
                getMany: () => Promise.resolve([new AnonymousSession(row)]),
            };
        }
        const repository = {
            findOne: () => Promise.resolve(new AnonymousSession(row)),
            save: (session: AnonymousSession) => {
                Object.assign(session, { activeOrderId: session.activeOrder?.id ?? null });
                Object.assign(row, session);
                return Promise.resolve(session);
            },
            createQueryBuilder: () => queryBuilder(primaryRead),
            delete: vi.fn(() => Promise.resolve()),
            remove: vi.fn(() => Promise.resolve()),
        };
        release = vi.fn(() => Promise.resolve());
        createQueryRunner = vi.fn(() => ({ manager: { getRepository: () => repository }, release }));
        const connection = {
            getRepository: () => repository,
            rawConnection: {
                subscribers: [],
                createQueryRunner,
                // A lagging replica has not received the committed active-order link.
                getRepository: () => ({
                    createQueryBuilder: () =>
                        queryBuilder(() =>
                            Promise.resolve(new AnonymousSession({ ...row, activeOrderId: undefined })),
                        ),
                }),
            },
        };
        createService = strategy =>
            new SessionService(
                connection as any,
                {
                    authOptions: {
                        sessionCacheStrategy: strategy,
                        sessionDuration: '1h',
                        sessionCacheTTL: 60,
                    },
                } as any,
                {} as any,
                {} as any,
                {} as any,
            );
        service = createService(cacheStrategy);
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function primeCache() {
        const session = service.serializeSession(row);
        cache.set(session.token, session);
        return session;
    }

    async function prepareTransaction() {
        const queryRunner = { isTransactionActive: true };
        const ctx = RequestContext.empty();
        (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
        await service.unsetActiveOrder(ctx, primeCache());
        queryRunner.isTransactionActive = false;
        return { queryRunner } as TransactionCommitEvent & TransactionRollbackEvent;
    }

    it('refills a cache miss from the primary rather than a lagging replica', async () => {
        const session = await service.getSessionFromToken(row.token);

        expect(session?.activeOrderId).toBe(123);
        expect(cache.get(row.token)?.activeOrderId).toBe(123);
        expect(createQueryRunner.mock.calls).toEqual([['master'], ['master']]);
        expect(primaryRead).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(2);
        expect(cacheStrategy.delete).not.toHaveBeenCalled();
    });

    it('reads the primary only once when session caching is disabled', async () => {
        service = createService(new NoopSessionCacheStrategy());
        expect(await service.getSessionFromToken(row.token)).toBeDefined();
        expect(primaryRead).toHaveBeenCalledOnce();
    });

    it('still verifies a subclass that replaces the no-op writer', async () => {
        class CustomCache extends NoopSessionCacheStrategy {
            set(session: CachedSession) {
                cache.set(session.token, session);
                return undefined;
            }
        }
        service = createService(new CustomCache());
        await service.getSessionFromToken(row.token);
        expect(cache.has(row.token)).toBe(true);
        expect(primaryRead).toHaveBeenCalledTimes(2);
    });

    it('evicts an unverified refill when the primary read stalls', async () => {
        const verification = deferred();
        primaryRead.mockResolvedValueOnce(row).mockReturnValueOnce(verification.promise.then(() => row));
        const refill = service.getSessionFromToken(row.token);
        try {
            await vi.advanceTimersByTimeAsync(49);
            expect(cache.has(row.token)).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            expect(await refill).toBeDefined();
            expect(cache.has(row.token)).toBe(false);
            expect(release).toHaveBeenCalledOnce();
        } finally {
            verification.resolve();
            await vi.advanceTimersByTimeAsync(0);
        }
        expect(release).toHaveBeenCalledTimes(2);
        expect(cacheStrategy.delete).toHaveBeenCalledOnce();
        expect(cache.has(row.token)).toBe(false);
    });

    // #5859: the existing four-method custom strategy still refills normally.
    it('does not verify a valid cache hit against the database', async () => {
        const cached = primeCache();
        expect(await service.getSessionFromToken(row.token)).toEqual(cached);
        expect(primaryRead).not.toHaveBeenCalled();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
    });

    it.each(['logout', 'active-order change'] as const)('evicts a delayed refill after %s', async change => {
        const write = deferred();
        cacheStrategy.set.mockImplementation(async (session: CachedSession) => {
            await write.promise;
            cache.set(session.token, session);
        });

        const refill = service.getSessionFromToken(row.token);

        try {
            await vi.advanceTimersByTimeAsync(0);

            expect(primaryRead).toHaveBeenCalledOnce();
            expect(cacheStrategy.set).toHaveBeenCalledWith(expect.objectContaining({ activeOrderId: 123 }));

            if (change === 'logout') {
                primaryRead.mockResolvedValue(null);
                await cacheStrategy.delete(row.token);
            } else {
                const queryRunner = { isTransactionActive: true };
                const ctx = RequestContext.empty();
                (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };

                await service.setActiveOrder(ctx, service.serializeSession(row), new Order({ id: 456 }));

                queryRunner.isTransactionActive = false;
                await service.afterTransactionCommit({
                    queryRunner,
                } as TransactionCommitEvent);

                expect(row.activeOrderId).toBe(456);
            }

            expect(cacheStrategy.delete).toHaveBeenCalledWith(row.token);
            expect(cache.has(row.token)).toBe(false);

            cacheStrategy.delete.mockClear();
        } finally {
            write.resolve();
            await refill;
        }

        expect(cacheStrategy.delete).toHaveBeenCalledWith(row.token);
        expect(cache.has(row.token)).toBe(false);
    });

    it.each([
        {
            name: 'changed',
            permissions: [Permission.ReadOrder],
            retained: false,
        },
        {
            name: 'reordered',
            permissions: [Permission.UpdateOrder, Permission.ReadOrder],
            retained: true,
        },
    ])('handles $name channel permissions', async ({ permissions, retained }) => {
        const snapshot = (rolePermissions: Permission[]) =>
            new AuthenticatedSession({
                id: row.id,
                token: row.token,
                expires: row.expires,
                invalidated: false,
                authenticationStrategy: 'native',
                apiType: 'admin',
                user: new User({
                    id: 1,
                    identifier: 'test-user',
                    verified: true,
                    roles: [
                        new Role({
                            permissions: rolePermissions,
                            channels: [
                                new Channel({
                                    id: 1,
                                    code: 'default',
                                    token: 'channel-token',
                                }),
                            ],
                        }),
                    ],
                }),
            });

        primaryRead
            .mockResolvedValueOnce(snapshot([Permission.ReadOrder, Permission.UpdateOrder]))
            .mockResolvedValueOnce(snapshot(permissions));

        await service.getSessionFromToken(row.token);

        expect(cache.has(row.token)).toBe(retained);
        expect(cacheStrategy.delete).toHaveBeenCalledTimes(retained ? 0 : 1);
    });

    it('evicts a stale refill when a custom cache stores then rejects', async () => {
        const write = deferred();
        vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        cacheStrategy.set.mockImplementation(async (session: CachedSession) => {
            await write.promise;
            cache.set(session.token, session);
            throw new Error('Cache write failed after storing');
        });

        const refill = service.getSessionFromToken(row.token);
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(primaryRead).toHaveBeenCalledOnce();
            expect(cacheStrategy.set).toHaveBeenCalledOnce();

            primaryRead.mockResolvedValue(null);
            await cacheStrategy.delete(row.token);
            cacheStrategy.delete.mockClear();

            await vi.advanceTimersByTimeAsync(50);
            expect(await refill).toBeDefined();
        } finally {
            write.resolve();
            await refill;
            await vi.advanceTimersByTimeAsync(0);
        }

        expect(cache.has(row.token)).toBe(false);
        expect(cacheStrategy.delete).toHaveBeenCalledWith(row.token);
        expect(primaryRead).toHaveBeenCalledTimes(2);
    });

    it('does not keep a refill which cannot be verified', async () => {
        primaryRead
            .mockResolvedValueOnce(new AnonymousSession(row))
            .mockRejectedValueOnce(new Error('Verification unavailable'));
        const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        expect(await service.getSessionFromToken(row.token)).toBeDefined();
        expect(cache.has(row.token)).toBe(false);
        expect(release).toHaveBeenCalledTimes(2);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Verification unavailable'));
    });

    it('keeps a refill if only the session expiry has been extended', async () => {
        primaryRead
            .mockResolvedValueOnce(new AnonymousSession(row))
            .mockResolvedValueOnce(
                new AnonymousSession({ ...row, expires: new Date(Date.now() + 7_200_000) }),
            );
        await service.getSessionFromToken(row.token);
        expect(cache.has(row.token)).toBe(true);
        expect(cacheStrategy.delete).not.toHaveBeenCalled();
    });

    it('verifies a slow write after the request timeout', async () => {
        const write = deferred();
        cacheStrategy.set.mockImplementation(async (session: CachedSession) => {
            await write.promise;
            cache.set(session.token, session);
        });
        const result = service.getSessionFromToken(row.token);

        await vi.advanceTimersByTimeAsync(50);
        expect(await result).toBeDefined();
        expect(primaryRead).toHaveBeenCalledOnce();

        write.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(primaryRead).toHaveBeenCalledTimes(2);
        expect(cache.has(row.token)).toBe(true);
    });

    it('releases the primary connection if the refill query fails', async () => {
        primaryRead.mockRejectedValueOnce(new Error('Primary unavailable'));

        await expect(service.getSessionFromToken(row.token)).rejects.toThrow('Primary unavailable');
        expect(release).toHaveBeenCalledOnce();
    });

    it('waits for a non-transactional unset cache write even after 50ms', async () => {
        const write = deferred();
        cacheStrategy.set.mockImplementation(async (session: CachedSession) => {
            await write.promise;
            cache.set(session.token, session);
        });
        let completed = false;
        const result = service.unsetActiveOrder(RequestContext.empty(), primeCache()).then(() => {
            completed = true;
        });

        await vi.advanceTimersByTimeAsync(75);
        expect(completed).toBe(false);
        expect(cache.get(row.token)?.activeOrderId).toBe(123);
        write.resolve();
        await result;
        expect(cache.get(row.token)?.activeOrderId).toBeNull();
    });

    it('propagates a late non-transactional unset cache write rejection', async () => {
        const write = deferred();
        const verification = deferred();
        primaryRead.mockReturnValueOnce(verification.promise.then(() => null));
        cacheStrategy.set.mockImplementation(() => write.promise);
        const result = service.unsetActiveOrder(RequestContext.empty(), primeCache()).then(
            () => undefined,
            (cause: Error) => cause,
        );

        await vi.advanceTimersByTimeAsync(75);
        const error = new Error('Cache write failed');
        write.reject(error);
        try {
            expect(await result).toBe(error);
            expect(primaryRead).toHaveBeenCalledOnce();
        } finally {
            verification.resolve();
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(cache.has(row.token)).toBe(false);
    });

    it('keeps the existing timeout for a non-transactional set cache write', async () => {
        const write = deferred();
        cacheStrategy.set.mockImplementation(() => write.promise);
        const result = service.setActiveOrder(RequestContext.empty(), primeCache(), new Order({ id: 456 }));

        await vi.advanceTimersByTimeAsync(50);
        expect((await result).activeOrderId).toBe(456);
        write.resolve();
        await vi.advanceTimersByTimeAsync(0);
    });

    it.each(['commit', 'rollback'] as const)(
        'defers Role and Channel cache clears until the outer %s',
        async outcome => {
            const queryRunner = { isTransactionActive: true };
            const event = { queryRunner } as UpdateEvent<Role | Channel>;
            const finish = () =>
                outcome === 'commit'
                    ? service.afterTransactionCommit(event)
                    : service.afterTransactionRollback(event);

            await service.afterUpdate({ ...event, entity: new Role() });
            await service.afterUpdate({ ...event, entity: new Channel() });
            expect(cacheStrategy.clear).not.toHaveBeenCalled();
            await finish();
            expect(cacheStrategy.clear).not.toHaveBeenCalled();

            queryRunner.isTransactionActive = false;
            await finish();
            expect(cacheStrategy.clear).toHaveBeenCalledOnce();
            await finish();
            expect(cacheStrategy.clear).toHaveBeenCalledOnce();
        },
    );

    it.each(['api-key', 'active-order'] as const)(
        'defers %s session invalidation until transaction completion',
        async kind => {
            const queryRunner = { isTransactionActive: true };
            const ctx = RequestContext.empty();
            (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
            primeCache();

            if (kind === 'api-key') {
                await service.deleteApiKeySession(ctx, new ApiKey({ apiKeyHash: row.token, userId: 1 }));
            } else {
                await service.deleteSessionsByActiveOrderId(ctx, 123);
            }
            expect(cacheStrategy.delete).not.toHaveBeenCalled();
            queryRunner.isTransactionActive = false;
            await service.afterTransactionCommit({ queryRunner } as TransactionCommitEvent);
            expect(cacheStrategy.delete).toHaveBeenCalledWith(row.token);
            expect(cache.has(row.token)).toBe(false);
        },
    );

    it.each(['clear', 'delete'] as const)('retries a transient post-commit %s failure once', async op => {
        const queryRunner = { isTransactionActive: true };
        const event = { queryRunner } as UpdateEvent<Role>;
        primeCache();
        const invalidate = cacheStrategy[op];
        invalidate.mockRejectedValueOnce(new Error('Cache temporarily unavailable'));
        if (op === 'clear') {
            await service.afterUpdate({ ...event, entity: new Role() });
        } else {
            const ctx = RequestContext.empty();
            (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
            await service.deleteSessionsByActiveOrderId(ctx, 123);
        }
        expect(invalidate).not.toHaveBeenCalled();
        queryRunner.isTransactionActive = false;
        await service.afterTransactionCommit(event);
        expect(invalidate).toHaveBeenCalledTimes(2);
        expect(cache.size).toBe(0);
    });

    it.each(['commit', 'rollback'] as const)(
        'logs a timed-out deletion and its late rejection after %s',
        async outcome => {
            const event = await prepareTransaction();
            const deletion = deferred();
            cacheStrategy.delete.mockImplementation(() => deletion.promise);
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
            let completed = false;
            const result = (
                outcome === 'commit'
                    ? service.afterTransactionCommit(event)
                    : service.afterTransactionRollback(event)
            ).then(() => {
                completed = true;
            });

            await vi.advanceTimersByTimeAsync(49);
            expect(completed).toBe(false);
            expect(warn).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await result;
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'));
            expect(cacheStrategy.delete).toHaveBeenCalledOnce();
            expect(error).not.toHaveBeenCalled();

            deletion.reject(new Error('Late delete failure'));
            await vi.advanceTimersByTimeAsync(0);
            expect(cacheStrategy.delete).toHaveBeenCalledTimes(2);
            expect(error).toHaveBeenCalledWith(expect.stringContaining('Late delete failure'));
        },
    );

    it('does not report a successful deletion as a timeout', async () => {
        const event = await prepareTransaction();
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);

        await service.afterTransactionCommit(event);

        expect(cache.has(row.token)).toBe(false);
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
    });

    it('logs a synchronous deletion error without rejecting the transaction hook', async () => {
        const event = await prepareTransaction();
        cacheStrategy.delete.mockImplementation(() => {
            throw new Error('Delete failed');
        });
        const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);

        await expect(service.afterTransactionCommit(event)).resolves.toBeUndefined();
        expect(cacheStrategy.delete).toHaveBeenCalledTimes(2);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Delete failed'));
    });
});
