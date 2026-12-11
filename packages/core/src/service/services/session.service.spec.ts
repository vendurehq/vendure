import { Subject } from 'rxjs';
import { TransactionCommitEvent, TransactionRollbackEvent } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Logger } from '../../config/logger/vendure-logger';
import { CachedSession } from '../../config/session-cache/session-cache-strategy';
import { Order } from '../../entity/order/order.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';
import { CustomerStoreEvent } from '../../event-bus/events/customer-store-event';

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
        service = new SessionService(
            connection as any,
            {
                authOptions: {
                    sessionCacheStrategy: cacheStrategy,
                    sessionDuration: '1h',
                    sessionCacheTTL: 60,
                },
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { ofType: () => new Subject() } as any,
        );
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    async function primeCache() {
        const session = await service.serializeSession(row);
        cache.set(session.token, session);
        return session;
    }

    async function prepareTransaction() {
        const queryRunner = { isTransactionActive: true };
        const ctx = RequestContext.empty();
        (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
        await service.unsetActiveOrder(ctx, await primeCache());
        queryRunner.isTransactionActive = false;
        return { queryRunner } as TransactionCommitEvent & TransactionRollbackEvent;
    }

    it('refills a cache miss from the primary rather than a lagging replica', async () => {
        const session = await service.getSessionFromToken(row.token);

        expect(session?.activeOrderId).toBe(123);
        expect(cache.get(row.token)?.activeOrderId).toBe(123);
        expect(createQueryRunner).toHaveBeenCalledWith('master');
        expect(release).toHaveBeenCalledOnce();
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
        const result = service.unsetActiveOrder(RequestContext.empty(), await primeCache()).then(() => {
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
        const result = service.unsetActiveOrder(RequestContext.empty(), await primeCache()).then(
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
        const result = service.setActiveOrder(
            RequestContext.empty(),
            await primeCache(),
            new Order({ id: 456 }),
        );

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

// OSS-1879 — an app that closes right after its work, such as the one `vendure superadmin restore`
// bootstraps, must not close the database while an eviction started by an event still queries it.
describe('SessionService shutdown', () => {
    it('waits for an eviction started by an event delivered after shutdown began', async () => {
        const customerStoreEvents = new Subject<CustomerStoreEvent>();
        const customerQuery = deferred();
        const findOne = vi.fn(() => customerQuery.promise.then(() => null));
        const service = new SessionService(
            { rawConnection: { subscribers: [], getRepository: () => ({ findOne }) } } as any,
            { authOptions: { sessionCacheStrategy: {}, sessionDuration: '1h' } } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {
                ofType: (type: unknown) =>
                    type === CustomerStoreEvent ? customerStoreEvents : new Subject(),
            } as any,
        );
        // The EventBus delivers the event of a committed transaction one macrotask after the commit.
        setTimeout(() => customerStoreEvents.next({ customerId: 1 } as CustomerStoreEvent), 0);

        let shutDown = false;
        const shutdown = service.beforeApplicationShutdown().then(() => (shutDown = true));
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(findOne).toHaveBeenCalled();
        expect(shutDown).toBe(false);
        customerQuery.resolve();
        await shutdown;
        expect(shutDown).toBe(true);
    });
});
