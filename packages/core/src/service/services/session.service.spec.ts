import { TransactionCommitEvent, TransactionRollbackEvent } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Logger } from '../../config/logger/vendure-logger';
import { InMemorySessionCacheStrategy } from '../../config/session-cache/in-memory-session-cache-strategy';
import { CachedSession, SessionCacheStrategy } from '../../config/session-cache/session-cache-strategy';
import { Order } from '../../entity/order/order.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';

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
    let row: AnonymousSession;
    let cache: Map<string, CachedSession>;
    let backingCache: InMemorySessionCacheStrategy;
    let createService: (strategy?: SessionCacheStrategy) => SessionService;
    let cacheStrategy: {
        get: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
        clear: ReturnType<typeof vi.fn>;
        prepareRefill: ReturnType<typeof vi.fn>;
    };
    let primaryRead: ReturnType<typeof vi.fn>;
    let createQueryRunner: ReturnType<typeof vi.fn>;
    let release: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        backingCache = new InMemorySessionCacheStrategy();
        cache = (backingCache as any).cache;
        row = new AnonymousSession({
            id: 1,
            token: 'session-token',
            expires: new Date(Date.now() + 3_600_000),
            invalidated: false,
            activeOrderId: 123,
            activeOrder: new Order({ id: 123 }),
        });
        cacheStrategy = {
            get: vi.fn((token: string) => Promise.resolve(backingCache.get(token))),
            set: vi.fn((session: CachedSession) => {
                backingCache.set(session);
                return Promise.resolve();
            }),
            delete: vi.fn((token: string) => {
                backingCache.delete(token);
                return Promise.resolve();
            }),
            clear: vi.fn(() => {
                backingCache.clear();
                return Promise.resolve();
            }),
            prepareRefill: vi.fn((token: string) => backingCache.prepareRefill(token)),
        };
        primaryRead = vi.fn(() => Promise.resolve(row.invalidated ? null : new AnonymousSession(row)));
        function queryBuilder(getOne: () => Promise<AnonymousSession | null>) {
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
        createService = (strategy = cacheStrategy) =>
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
        service = createService();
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

    it.each(['miss', 'stale', 'expired'] as const)(
        'validates and refills a %s from the primary rather than a lagging replica',
        async state => {
            if (state !== 'miss') {
                const cached = primeCache();
                if (state === 'stale') {
                    cached.cacheExpiry = Date.now() / 1000 - 1;
                } else {
                    cached.expires = new Date(Date.now() - 1);
                }
            }
            const session = await service.getSessionFromToken(row.token);

            expect(session?.activeOrderId).toBe(123);
            expect(cache.get(row.token)?.activeOrderId).toBe(123);
            expect(createQueryRunner).toHaveBeenCalledWith('master');
            expect(primaryRead).toHaveBeenCalledTimes(2);
            expect(release).toHaveBeenCalledTimes(2);
        },
    );

    // #5859: a rejected source session must not reserve, tag, or prune cache entries.
    it.each(
        (['missing', 'expired', 'invalidated'] as const).flatMap(reason =>
            (['miss', 'stale', 'expired'] as const).map(state => ({ reason, state })),
        ),
    )('does not prepare a refill for a $reason session after a cache $state', async ({ reason, state }) => {
        if (state !== 'miss') {
            const cached = primeCache();
            if (state === 'stale') {
                cached.cacheExpiry = Date.now() / 1000 - 1;
            } else {
                cached.expires = new Date(Date.now() - 1);
            }
        }
        const cachedBefore = cache.get(row.token);
        if (reason === 'missing') {
            primaryRead.mockResolvedValue(null);
        } else if (reason === 'expired') {
            row.expires = new Date(Date.now() - 1);
        } else {
            row.invalidated = true;
        }

        expect(await service.getSessionFromToken(row.token)).toBeUndefined();
        expect(primaryRead).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(cacheStrategy.prepareRefill).not.toHaveBeenCalled();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(cacheStrategy.delete).not.toHaveBeenCalled();
        expect(cacheStrategy.clear).not.toHaveBeenCalled();
        expect(cache.get(row.token)).toBe(cachedBefore);
    });

    it('rereads after reservation acknowledgement instead of publishing the first snapshot', async () => {
        const preparation = deferred();
        const started = deferred();
        cacheStrategy.prepareRefill.mockImplementation(async (token: string) => {
            started.resolve();
            await preparation.promise;
            return backingCache.prepareRefill(token);
        });
        const pending = service.getSessionFromToken(row.token);
        await started.promise;
        expect(primaryRead).toHaveBeenCalledOnce();

        await service.setActiveOrder(
            RequestContext.empty(),
            service.serializeSession(row),
            new Order({ id: 456 }),
        );
        preparation.resolve();

        expect((await pending)?.activeOrderId).toBe(456);
        expect(primaryRead).toHaveBeenCalledTimes(2);
        expect(backingCache.get(row.token)?.activeOrderId).toBe(456);
    });

    it.each(['missing', 'expired', 'invalidated'] as const)(
        'returns no session when it becomes %s before the guarded read',
        async reason => {
            const publish = vi.fn();
            cacheStrategy.prepareRefill.mockImplementation(async (token: string) => {
                const refill = await backingCache.prepareRefill(token);
                if (reason === 'missing') {
                    primaryRead.mockResolvedValue(null);
                } else if (reason === 'expired') {
                    row.expires = new Date(Date.now() - 1);
                } else {
                    row.invalidated = true;
                }
                return { set: publish.mockImplementation(session => refill?.set(session)) };
            });

            expect(await service.getSessionFromToken(row.token)).toBeUndefined();
            expect(primaryRead).toHaveBeenCalledTimes(2);
            expect(publish).not.toHaveBeenCalled();
            expect(cacheStrategy.set).not.toHaveBeenCalled();
            expect(backingCache.get(row.token)).toBeUndefined();
        },
    );

    // #5859: permission acquired before a read must be revoked by a newer update.
    it.each(['commit', 'write'] as const)(
        'rejects an older refill after a successful %s in another service instance',
        async update => {
            row.activeOrderId = undefined;
            row.activeOrder = null;
            const inputSession = service.serializeSession(row);
            const started = deferred();
            const finish = deferred();
            const publish = vi.fn();
            const reader = createService({
                ...cacheStrategy,
                async prepareRefill(token) {
                    const refill = await backingCache.prepareRefill(token);
                    expect(refill).toBeDefined();
                    return {
                        async set(session) {
                            started.resolve();
                            await finish.promise;
                            const accepted = await refill?.set(session);
                            publish(accepted);
                            return accepted;
                        },
                    };
                },
            });
            const pending = reader.getSessionFromToken(row.token);
            await started.promise;

            const ctx = RequestContext.empty();
            const queryRunner = { isTransactionActive: true };
            if (update === 'commit') {
                (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
            }
            await service.setActiveOrder(ctx, inputSession, new Order({ id: 123 }));
            if (update === 'commit') {
                queryRunner.isTransactionActive = false;
                await service.afterTransactionCommit({ queryRunner } as TransactionCommitEvent);
            }
            const ordinaryWrites = cacheStrategy.set.mock.calls.length;
            finish.resolve();
            await pending;

            expect(row.activeOrderId).toBe(123);
            expect(publish).toHaveBeenCalledWith(false);
            expect(cacheStrategy.set).toHaveBeenCalledTimes(ordinaryWrites);
            expect(backingCache.get(row.token)?.activeOrderId).toBe(update === 'commit' ? undefined : 123);
            expect((await service.getSessionFromToken(row.token))?.activeOrderId).toBe(123);
            expect(backingCache.get(row.token)?.activeOrderId).toBe(123);
        },
    );

    it('does not reserve or query the database on a cache hit', async () => {
        const cached = primeCache();

        expect(await service.getSessionFromToken(row.token)).toBe(cached);
        expect(cacheStrategy.prepareRefill).not.toHaveBeenCalled();
        expect(primaryRead).not.toHaveBeenCalled();
    });

    it('loads uncached when a legacy strategy cannot guard refills', async () => {
        const { prepareRefill, ...legacy } = cacheStrategy;
        const reader = createService(legacy);

        expect((await reader.getSessionFromToken(row.token))?.activeOrderId).toBe(123);
        expect(primaryRead).toHaveBeenCalledOnce();
        expect(cache.size).toBe(0);
        expect(cacheStrategy.set).not.toHaveBeenCalled();
    });

    it('returns the initial result uncached when another refill already owns the reservation', async () => {
        const existing = await backingCache.prepareRefill(row.token);

        expect((await service.getSessionFromToken(row.token))?.activeOrderId).toBe(123);
        expect(primaryRead).toHaveBeenCalledOnce();
        expect(cacheStrategy.prepareRefill).toHaveBeenCalledOnce();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(backingCache.get(row.token)).toBeUndefined();
        expect(await existing?.set(service.serializeSession(row))).toBe(true);
    });

    it('declines an inherited refill capability when a subclass changes its storage methods', async () => {
        class ExternalSessionCache extends InMemorySessionCacheStrategy {
            readonly externalSessions = new Map<string, CachedSession>();
            get(token: string) {
                return this.externalSessions.get(token);
            }
            set(session: CachedSession) {
                this.externalSessions.set(session.token, session);
            }
            delete(token: string) {
                this.externalSessions.delete(token);
            }
            clear() {
                this.externalSessions.clear();
            }
        }
        const preparation = vi.spyOn(InMemorySessionCacheStrategy.prototype, 'prepareRefill');
        const strategy = new ExternalSessionCache();
        const reader = createService(strategy);

        expect((await reader.getSessionFromToken(row.token))?.activeOrderId).toBe(123);
        expect(primaryRead).toHaveBeenCalledOnce();
        expect(preparation).not.toHaveBeenCalled();
        expect(strategy.externalSessions.size).toBe(0);
    });

    it('does not cache a result using a reservation acknowledged after its timeout', async () => {
        const preparation = deferred();
        const latePublish = vi.fn();
        cacheStrategy.prepareRefill.mockImplementation(async (token: string) => {
            await preparation.promise;
            const refill = await backingCache.prepareRefill(token);
            return { set: latePublish.mockImplementation(session => refill?.set(session)) };
        });
        const result = service.getSessionFromToken(row.token);

        await vi.advanceTimersByTimeAsync(50);
        expect((await result)?.activeOrderId).toBe(123);
        expect(primaryRead).toHaveBeenCalledOnce();
        preparation.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(latePublish).not.toHaveBeenCalled();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(backingCache.get(row.token)).toBeUndefined();
    });

    it('does not apply the cache timeout to the database lookup', async () => {
        const database = deferred();
        primaryRead.mockImplementation(async () => {
            await database.promise;
            return new AnonymousSession(row);
        });
        let completed = false;
        const result = service.getSessionFromToken(row.token).then(session => {
            completed = true;
            return session;
        });

        await vi.advanceTimersByTimeAsync(100);
        expect(completed).toBe(false);
        database.resolve();
        expect((await result)?.activeOrderId).toBe(123);
        expect(backingCache.get(row.token)?.activeOrderId).toBe(123);
    });

    it('continues uncached after a synchronous preparation failure', async () => {
        const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        cacheStrategy.prepareRefill.mockImplementation(() => {
            throw new Error('Reservation unavailable');
        });

        expect((await service.getSessionFromToken(row.token))?.activeOrderId).toBe(123);
        expect(primaryRead).toHaveBeenCalledOnce();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Reservation unavailable'));
    });

    it('logs a late publication rejection without failing the completed lookup', async () => {
        const publication = deferred();
        const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        cacheStrategy.prepareRefill.mockResolvedValue({ set: () => publication.promise });
        const result = service.getSessionFromToken(row.token);

        await vi.advanceTimersByTimeAsync(50);
        expect((await result)?.activeOrderId).toBe(123);
        publication.reject(new Error('Late publication failure'));
        await vi.advanceTimersByTimeAsync(0);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Late publication failure'));
        expect(cacheStrategy.set).not.toHaveBeenCalled();
    });

    it('releases the primary connection if the refill query fails', async () => {
        primaryRead.mockRejectedValueOnce(new Error('Primary unavailable'));

        await expect(service.getSessionFromToken(row.token)).rejects.toThrow('Primary unavailable');
        expect(release).toHaveBeenCalledOnce();
        expect(cacheStrategy.prepareRefill).not.toHaveBeenCalled();
    });

    it('releases the primary connection and does not reuse the first snapshot if the guarded read fails', async () => {
        primaryRead
            .mockResolvedValueOnce(new AnonymousSession(row))
            .mockRejectedValueOnce(new Error('Guarded read unavailable'));

        await expect(service.getSessionFromToken(row.token)).rejects.toThrow('Guarded read unavailable');
        expect(primaryRead).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(2);
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(backingCache.get(row.token)).toBeUndefined();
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
        cacheStrategy.set.mockImplementation(() => write.promise);
        const result = service.unsetActiveOrder(RequestContext.empty(), primeCache()).then(
            () => undefined,
            (cause: Error) => cause,
        );

        await vi.advanceTimersByTimeAsync(75);
        const error = new Error('Cache write failed');
        write.reject(error);
        expect(await result).toBe(error);
    });

    it('keeps the existing timeout for a non-transactional set cache write', async () => {
        const write = deferred();
        cacheStrategy.set.mockImplementation(() => write.promise);
        const result = service.setActiveOrder(RequestContext.empty(), primeCache(), new Order({ id: 456 }));

        await vi.advanceTimersByTimeAsync(50);
        expect((await result).activeOrderId).toBe(456);
        write.resolve();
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
            expect(error).not.toHaveBeenCalled();

            deletion.reject(new Error('Late delete failure'));
            await vi.advanceTimersByTimeAsync(0);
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
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Delete failed'));
    });
});
