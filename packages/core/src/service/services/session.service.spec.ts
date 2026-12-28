import { Subject } from 'rxjs';
import { TransactionCommitEvent, TransactionRollbackEvent } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Logger } from '../../config/logger/vendure-logger';
import { CachedSession } from '../../config/session-cache/session-cache-strategy';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Order } from '../../entity/order/order.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';
import { User } from '../../entity/user/user.entity';
import { RoleAssignmentEvent } from '../../event-bus/events/role-assignment-event';
import { RoleEvent } from '../../event-bus/events/role-event';
import { StoreLinkEvent } from '../../event-bus/events/store-link-event';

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
    let primaryRead: Mock<() => Promise<AnonymousSession>>;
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

// An app that closes right after its work, such as the one `vendure superadmin restore` bootstraps,
// must not close the database while an eviction started by an event still queries it.
describe('SessionService shutdown', () => {
    const cases: Array<{ name: string; eventType: unknown; event: unknown }> = [
        { name: 'RoleAssignmentEvent', eventType: RoleAssignmentEvent, event: { user: { id: 1 } } },
        { name: 'RoleEvent', eventType: RoleEvent, event: { type: 'updated' } },
        {
            name: 'StoreLinkEvent of a Customer',
            eventType: StoreLinkEvent,
            event: { linkEntity: CustomerStore, rootId: 1 },
        },
    ];

    it.each(cases)(
        'waits for an eviction started by a $name delivered after shutdown began',
        async ({ eventType, event }) => {
            const events = new Subject<unknown>();
            const pendingWork = deferred();
            // Each eviction resolves to what its caller iterates or checks: sessions, a Customer, or nothing.
            const evictionWork = vi.fn(() =>
                pendingWork.promise.then(() => (eventType === RoleAssignmentEvent ? [] : null)),
            );
            const service = new SessionService(
                {
                    rawConnection: {
                        subscribers: [],
                        getRepository: () => ({ findOne: evictionWork, find: evictionWork }),
                    },
                } as any,
                {
                    authOptions: { sessionCacheStrategy: { clear: evictionWork }, sessionDuration: '1h' },
                } as any,
                {} as any,
                {} as any,
                {} as any,
                {} as any,
                { ofType: (type: unknown) => (type === eventType ? events : new Subject()) } as any,
            );
            // The EventBus delivers the event of a committed transaction one macrotask after the commit.
            setTimeout(() => events.next(event), 0);

            let shutDown = false;
            const shutdown = service.beforeApplicationShutdown().then(() => (shutDown = true));
            await new Promise(resolve => setTimeout(resolve, 10));

            expect(evictionWork).toHaveBeenCalled();
            expect(shutDown).toBe(false);
            pendingWork.resolve();
            await shutdown;
            expect(shutDown).toBe(true);
        },
    );
});

describe('SessionService.createNewAuthenticatedSession()', () => {
    let service: SessionService;
    let cacheStrategy: { get: any; set: ReturnType<typeof vi.fn>; delete: any; clear: any };
    let resolvePermissions: ReturnType<typeof vi.fn>;
    // The session rows which the database holds: a rollback removes the row of its session
    let rows: Map<string, any>;
    const user = new User({ id: 1, identifier: 'admin@example.com', verified: true });

    beforeEach(() => {
        rows = new Map();
        cacheStrategy = {
            get: vi.fn(),
            set: vi.fn(() => Promise.resolve()),
            delete: vi.fn(),
            clear: vi.fn(),
        };
        resolvePermissions = vi.fn(() =>
            Promise.resolve({ globalPermissions: [], storePermissions: [], sellerPermissions: [] }),
        );
        service = new SessionService(
            {
                getRepository: () => ({
                    save: (session: any) => {
                        rows.set(session.token, session);
                        return Promise.resolve(session);
                    },
                    findOne: () => Promise.resolve(null),
                }),
                rawConnection: {
                    subscribers: [],
                    getRepository: () => ({ findOne: () => Promise.resolve(null) }),
                },
            } as any,
            {
                authOptions: {
                    sessionCacheStrategy: cacheStrategy,
                    sessionDuration: '1h',
                    sessionCacheTTL: 60,
                },
            } as any,
            {
                getActiveOrderForUser: () => Promise.resolve(undefined),
                mergeOrders: () => Promise.resolve(undefined),
            } as any,
            {} as any,
            {} as any,
            { resolvePermissions } as any,
            { ofType: () => new Subject() } as any,
        );
    });

    async function createInTransaction() {
        const queryRunner = {
            isTransactionActive: true,
            manager: {
                getRepository: () => ({
                    findOne: ({ where }: { where: { token: string } }) =>
                        Promise.resolve(rows.get(where.token) ?? null),
                }),
            },
        };
        const ctx = RequestContext.empty();
        (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
        const session = await service.createNewAuthenticatedSession(ctx, user, 'test', undefined, 'admin');
        return { queryRunner, session };
    }

    // A login usually runs in a transaction which also assigns the User's Roles, e.g. for an
    // Administrator created on a first external login. Permissions read for a cache entry written
    // before the commit lack those Roles.
    it('caches a session created in a transaction after the commit, read on its connection', async () => {
        const { queryRunner, session } = await createInTransaction();
        expect(cacheStrategy.set).not.toHaveBeenCalled();
        expect(resolvePermissions).not.toHaveBeenCalled();

        queryRunner.isTransactionActive = false;
        await service.afterTransactionCommit({ queryRunner } as any);

        expect(cacheStrategy.set).toHaveBeenCalledTimes(1);
        expect(cacheStrategy.set).toHaveBeenCalledWith(
            expect.objectContaining({ token: session.token, user: expect.objectContaining({ id: 1 }) }),
        );
        const readCtx = resolvePermissions.mock.calls[0][1];
        expect(resolvePermissions).toHaveBeenCalledWith(1, readCtx);
        expect(readCtx[TRANSACTION_MANAGER_KEY]).toBe(queryRunner.manager);
    });

    it('does not cache before the outermost transaction has ended', async () => {
        const { queryRunner, session } = await createInTransaction();
        // The release of a savepoint leaves the transaction active
        await service.afterTransactionCommit({ queryRunner } as any);
        expect(cacheStrategy.set).not.toHaveBeenCalled();

        queryRunner.isTransactionActive = false;
        await service.afterTransactionCommit({ queryRunner } as any);
        expect(cacheStrategy.set).toHaveBeenCalledWith(expect.objectContaining({ token: session.token }));
    });

    it('does not cache a session whose savepoint rolled back when the outer transaction commits', async () => {
        const { queryRunner, session } = await createInTransaction();
        rows.delete(session.token);
        await service.afterTransactionRollback({ queryRunner } as any);

        queryRunner.isTransactionActive = false;
        await service.afterTransactionCommit({ queryRunner } as any);

        expect(cacheStrategy.set).not.toHaveBeenCalled();
    });

    it('does not cache a session created in a transaction which rolls back', async () => {
        const { queryRunner } = await createInTransaction();
        queryRunner.isTransactionActive = false;
        await service.afterTransactionRollback({ queryRunner } as any);
        await service.afterTransactionCommit({ queryRunner } as any);

        expect(cacheStrategy.set).not.toHaveBeenCalled();
    });

    it('caches a session created outside a transaction at once', async () => {
        const session = await service.createNewAuthenticatedSession(
            RequestContext.empty(),
            user,
            'test',
            undefined,
            'admin',
        );

        expect(cacheStrategy.set).toHaveBeenCalledWith(
            expect.objectContaining({ token: session.token, user: expect.objectContaining({ id: 1 }) }),
        );
    });
});
