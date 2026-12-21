import { BeforeApplicationShutdown, Injectable, OnModuleInit } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import crypto from 'crypto';
import ms, { type StringValue } from 'ms';
import { filter } from 'rxjs/operators';
import {
    Brackets,
    EntitySubscriberInterface,
    FindOptionsWhere,
    In,
    InsertEvent,
    IsNull,
    LessThan,
    Not,
    QueryRunner,
    RemoveEvent,
    TransactionCommitEvent,
    TransactionRollbackEvent,
    UpdateEvent,
} from 'typeorm';

import { ApiType } from '../../api/common/get-api-type';
import { DeserializedCachedSession, RequestContext } from '../../api/common/request-context';
import { IMPERSONATION_AUTH_STRATEGY_NAME, TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual } from '../../common/utils';
import { API_KEY_AUTH_STRATEGY_DEFAULT_DURATION_MS, API_KEY_AUTH_STRATEGY_NAME, Logger } from '../../config';
import { ConfigService } from '../../config/config.service';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    SessionCacheStrategy,
} from '../../config/session-cache/session-cache-strategy';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { CustomerImpersonationCode } from '../../entity/customer-impersonation-code/customer-impersonation-code.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { Order } from '../../entity/order/order.entity';
import { RoleAssignment } from '../../entity/role-assignment/role-assignment.entity';
import { Role } from '../../entity/role/role.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';
import { AuthenticatedSession } from '../../entity/session/authenticated-session.entity';
import { Session } from '../../entity/session/session.entity';
import { Store } from '../../entity/store/store.entity';
import { User } from '../../entity/user/user.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerImpersonationEvent } from '../../event-bus/events/customer-impersonation-event';
import { RoleAssignmentEvent } from '../../event-bus/events/role-assignment-event';
import { RoleEvent } from '../../event-bus/events/role-event';
import { StoreLinkEvent } from '../../event-bus/events/store-link-event';
import { JobQueue } from '../../job-queue/job-queue';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { RolePermissionResolver } from '../helpers/role-permission-resolver/role-permission-resolver';

import { OrderService } from './order.service';

/**
 * @description
 * Contains methods relating to {@link Session} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class SessionService implements EntitySubscriberInterface, OnModuleInit, BeforeApplicationShutdown {
    private sessionCacheStrategy: SessionCacheStrategy;
    private cleanSessionsJobQueue: JobQueue<{ batchSize: number }>;
    private readonly sessionDurationInMs: number;
    private readonly sessionCacheTimeoutMs = 50;
    private readonly pendingSessionCacheInvalidations = new WeakMap<QueryRunner, Set<string>>();
    /**
     * The cache evictions that an event started and that nothing awaits. Shutdown waits for them,
     * so that none of them queries the database after it was closed. That matters for a
     * short-lived app, such as one a CLI command bootstraps, which closes right after its work.
     */
    private readonly unawaitedEvictions = new Set<Promise<unknown>>();
    private readonly pendingSessionCacheWrites = new WeakMap<QueryRunner, Set<string>>();

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private orderService: OrderService,
        private jobQueueService: JobQueueService,
        private requestContextService: RequestContextService,
        private rolePermissionResolver: RolePermissionResolver,
        private eventBus: EventBus,
    ) {
        this.sessionCacheStrategy = this.configService.authOptions.sessionCacheStrategy;

        // The entity subscriber below evicts inside the transaction, before commit. A request
        // from the affected user arriving between that eviction and the commit re-serializes
        // the session from the old assignment rows, and the stale permissions then survive
        // for the full sessionCacheTTL. The EventBus delivers RoleAssignmentEvent after the
        // transaction has committed, so this second eviction removes such an entry.
        this.eventBus.ofType(RoleAssignmentEvent).subscribe(event => {
            this.trackEviction(this.clearSessionCacheForUser(event.user.id));
        });
        // The same applies to a Role whose permissions changed, which the entity subscriber
        // below answers by clearing the whole cache before commit. RoleEvent is also delivered
        // after the transaction has committed.
        this.eventBus
            .ofType(RoleEvent)
            .pipe(filter(event => event.type === 'updated' || event.type === 'deleted'))
            .subscribe(() => {
                this.trackEviction(this.withTimeout(this.sessionCacheStrategy.clear()));
            });
        // A Customer holds Authenticated in the Stores it is linked to, so a link adds or removes a
        // permission. The entity subscriber below does not observe links, so the Customer's cached
        // sessions are evicted here.
        this.eventBus
            .ofType(StoreLinkEvent)
            .pipe(filter(event => event.linkEntity === CustomerStore))
            .subscribe(event => {
                this.trackEviction(this.clearSessionCacheForCustomer(event.rootId));
            });

        const { sessionDuration } = this.configService.authOptions;
        this.sessionDurationInMs =
            typeof sessionDuration === 'string' ? ms(sessionDuration as StringValue) : sessionDuration;

        // This allows us to register this class as a TypeORM Subscriber while also allowing
        // the injection on dependencies. See https://docs.nestjs.com/techniques/database#subscribers
        this.connection.rawConnection.subscribers.push(this);
    }

    /**
     * Waits for the evictions that events started. The database connection is closed later, in
     * `onApplicationShutdown`.
     */
    async beforeApplicationShutdown() {
        // The EventBus delivers the event of a committed transaction after a `delay(0)` timer in
        // TransactionSubscriber.awaitTransactionEvent, so its eviction may not have started yet.
        // That timer was set before the one below, so the event is delivered and its eviction
        // tracked before `unawaitedEvictions` is read.
        await new Promise(resolve => setTimeout(resolve, 0));
        await Promise.allSettled(this.unawaitedEvictions);
    }

    private trackEviction(eviction: Promise<unknown>): void {
        this.unawaitedEvictions.add(eviction);
        // A failed eviction is not handled here, so it is still reported as before.
        void eviction.finally(() => this.unawaitedEvictions.delete(eviction));
    }

    async onModuleInit() {
        this.cleanSessionsJobQueue = await this.jobQueueService.createQueue({
            name: 'clean-sessions',
            process: async job => {
                const ctx = await this.requestContextService.create({
                    apiType: 'admin',
                    isGlobal: true,
                });
                const result = await this.cleanExpiredSessions(ctx, job.data.batchSize);
                return {
                    batchSize: job.data.batchSize,
                    sessionsRemoved: result,
                };
            },
        });
    }

    /** @internal */
    async afterInsert(event: InsertEvent<any>): Promise<any> {
        await this.clearSessionCacheOnDataChange(event, 'insert');
    }

    /** @internal */
    async afterRemove(event: RemoveEvent<any>): Promise<any> {
        await this.clearSessionCacheOnDataChange(event, 'remove');
    }

    /** @internal */
    async afterUpdate(event: UpdateEvent<any>): Promise<any> {
        await this.clearSessionCacheOnDataChange(event, 'update');
    }

    /** @internal */
    async afterTransactionCommit(event: TransactionCommitEvent): Promise<void> {
        await this.invalidateSessionCacheAfterTransaction(event.queryRunner);
        await this.writeSessionCacheAfterCommit(event.queryRunner);
    }

    /** @internal */
    async afterTransactionRollback(event: TransactionRollbackEvent): Promise<void> {
        await this.invalidateSessionCacheAfterTransaction(event.queryRunner);
        this.takePendingAfterTransaction(this.pendingSessionCacheWrites, event.queryRunner);
    }

    /**
     * The QueryRunner of the transaction which the context is in, if any.
     */
    private getActiveQueryRunner(ctx: RequestContext): QueryRunner | undefined {
        const queryRunner: QueryRunner | undefined = (ctx as any)[TRANSACTION_MANAGER_KEY]?.queryRunner;
        return queryRunner?.isTransactionActive ? queryRunner : undefined;
    }

    private deferUntilTransactionEnds(
        pending: WeakMap<QueryRunner, Set<string>>,
        ctx: RequestContext,
        token: string,
    ): boolean {
        const queryRunner = this.getActiveQueryRunner(ctx);
        if (!queryRunner) {
            return false;
        }
        let tokens = pending.get(queryRunner);
        if (!tokens) {
            tokens = new Set();
            pending.set(queryRunner, tokens);
        }
        tokens.add(token);
        return true;
    }

    /**
     * Removes and returns the tokens deferred on the QueryRunner once its outermost transaction has
     * ended. The commit or rollback of a savepoint leaves the transaction active, and the tokens
     * stay until it ends.
     */
    private takePendingAfterTransaction(
        pending: WeakMap<QueryRunner, Set<string>>,
        queryRunner: QueryRunner,
    ): Set<string> | undefined {
        if (queryRunner.isTransactionActive) {
            return;
        }
        const tokens = pending.get(queryRunner);
        pending.delete(queryRunner);
        return tokens;
    }

    /**
     * A session created inside a transaction is cached once the outermost transaction has
     * committed. serializeSession() reads the User's permissions outside the transaction, so an
     * entry written before the commit would lack the Roles which the same transaction assigns,
     * such as those of an Administrator created on a first external login.
     *
     * After the commit the session and its User's permissions are read again on the connection of
     * the committed transaction, which is on the primary: a replica may not have the commit yet. A
     * session whose row does not exist, because the transaction or a savepoint which created it
     * rolled back, is not cached.
     */
    private deferSessionCacheWrite(ctx: RequestContext, token: string): boolean {
        return this.deferUntilTransactionEnds(this.pendingSessionCacheWrites, ctx, token);
    }

    private async writeSessionCacheAfterCommit(queryRunner: QueryRunner): Promise<void> {
        const tokens = this.takePendingAfterTransaction(this.pendingSessionCacheWrites, queryRunner);
        if (!tokens?.size) {
            return;
        }
        // The connection of the committed transaction is on the primary and sees the commit
        // without waiting for another connection from the pool
        const readCtx = RequestContext.empty();
        (readCtx as any)[TRANSACTION_MANAGER_KEY] = queryRunner.manager;
        for (const token of tokens) {
            try {
                const session = await queryRunner.manager
                    .getRepository(AuthenticatedSession)
                    .findOne({ where: { token, invalidated: false }, relations: { user: true } });
                if (session) {
                    await this.withTimeout(
                        this.sessionCacheStrategy.set(await this.serializeSessionReading(session, readCtx)),
                    );
                }
            } catch (error: unknown) {
                // The database outcome is already final; the first request will cache the session.
                const message = error instanceof Error ? error.message : String(error);
                Logger.error(`Could not cache the new session after transaction: ${message}`);
            }
        }
    }

    private async invalidateSessionCacheAfterTransaction(queryRunner: QueryRunner): Promise<void> {
        const tokens = this.takePendingAfterTransaction(this.pendingSessionCacheInvalidations, queryRunner);
        if (tokens) {
            for (const token of tokens) {
                // Observe the deletion even if it rejects after the timeout. Its boolean result
                // distinguishes a completed delete from withTimeout() returning undefined.
                const deletion = Promise.resolve()
                    .then(() => this.sessionCacheStrategy.delete(token))
                    .then(
                        () => true,
                        (error: unknown) => {
                            // The database outcome is already final; a cache failure must not change it.
                            const message = error instanceof Error ? error.message : String(error);
                            Logger.error(`Could not invalidate session cache after transaction: ${message}`);
                            return false;
                        },
                    );
                if ((await this.withTimeout(deletion)) === undefined) {
                    Logger.warn(
                        `Session cache invalidation timed out after ${this.sessionCacheTimeoutMs}ms; ` +
                            'the cache entry may remain stale until it expires.',
                    );
                }
            }
        }
    }

    private deferSessionCacheInvalidation(ctx: RequestContext, token: string): boolean {
        // Publishing here would expose uncommitted state which might be rolled back. On
        // either outcome, invalidate so the next request reloads the committed session.
        return this.deferUntilTransactionEnds(this.pendingSessionCacheInvalidations, ctx, token);
    }

    private async clearSessionCacheOnDataChange(
        event: InsertEvent<any> | RemoveEvent<any> | UpdateEvent<any>,
        change: 'insert' | 'update' | 'remove',
    ) {
        if (event.entity) {
            // A Store or Role change can leave the permissions of any cached session wrong, so the
            // whole cache is cleared. Creating a Store is no such change: a global assignment
            // already covers a Store created later, and an assignment can only name an existing one.
            if ((event.entity instanceof Store && change !== 'insert') || event.entity instanceof Role) {
                await this.withTimeout(this.sessionCacheStrategy.clear());
            }
            // A RoleAssignment write only affects one user's permissions, so their cached
            // sessions are evicted individually. This subscriber is the single invalidation
            // path for assignment writes, which is why RoleAssignmentService performs them
            // through entity-based repository operations (a QueryBuilder or `delete(id)` call
            // would not fire it).
            if (event.entity instanceof RoleAssignment) {
                const userId = event.entity.userId ?? event.entity.user?.id;
                if (userId != null) {
                    await this.clearSessionCacheForUser(userId);
                }
            }
        }
    }

    /**
     * @description
     * Creates a new {@link AuthenticatedSession}. To be used after successful authentication.
     *
     * The `apiType` argument records the API the session belongs to. The AuthGuard refuses a session
     * on the Admin API unless it records the Admin API, so this argument is a security control: pass
     * it whenever the request context is not the API the caller authenticated against, for example a
     * REST controller which completes an SSO callback for the Shop API.
     *
     * When it is omitted, the API is taken from `ctx.apiType` if the context carries a request, which
     * covers every resolver and every REST route. A context with no request states nothing about the
     * caller: `RequestContext.empty()` hardcodes `apiType: 'admin'`, `RequestContextService.create()`
     * takes whatever the caller passed, and `RequestContext.deserialize()` drops the request, so a job
     * queue worker has none either. A session created from such a context records `shop`, the
     * lower-privilege API, so that omitting the argument fails closed rather than granting Admin API
     * access.
     */
    async createNewAuthenticatedSession(
        ctx: RequestContext,
        user: User,
        authenticationStrategyName: string,
        sessionToken?: string,
        apiType?: ApiType,
    ): Promise<AuthenticatedSession> {
        const token = sessionToken ?? (await this.generateSessionToken());
        // See the API rule in this method's docs: a context which carries no request states nothing
        // about the API the caller reached, so such a session belongs to the lower-privilege API.
        const sessionApiType = ctx.req ? ctx.apiType : 'shop';
        if (apiType == null && sessionApiType !== ctx.apiType) {
            Logger.warn(
                `Creating a session from a RequestContext with no request. Recording apiType ` +
                    `'${sessionApiType}' rather than '${ctx.apiType}'. Pass the apiType argument of ` +
                    `createNewAuthenticatedSession() to state which API the caller authenticated against.`,
            );
        }
        const guestOrder =
            ctx.session && ctx.session.activeOrderId
                ? await this.orderService.findOne(ctx, ctx.session.activeOrderId)
                : undefined;
        const existingOrder = await this.orderService.getActiveOrderForUser(ctx, user.id);
        const activeOrder = await this.orderService.mergeOrders(ctx, user, guestOrder, existingOrder);

        const expires = this.getExpiryDate(
            authenticationStrategyName === API_KEY_AUTH_STRATEGY_NAME
                ? API_KEY_AUTH_STRATEGY_DEFAULT_DURATION_MS
                : this.sessionDurationInMs,
        );

        const authenticatedSession = await this.connection.getRepository(ctx, AuthenticatedSession).save(
            new AuthenticatedSession({
                token,
                user,
                activeOrder,
                authenticationStrategy: authenticationStrategyName,
                expires,
                invalidated: false,
                apiType: apiType ?? sessionApiType,
            }),
        );
        if (!this.deferSessionCacheWrite(ctx, authenticatedSession.token)) {
            await this.withTimeout(
                this.sessionCacheStrategy.set(await this.serializeSession(authenticatedSession)),
            );
        }
        return authenticatedSession;
    }

    /**
     * @description
     * Creates an impersonation session: an {@link AuthenticatedSession} of the Customer's User
     * which records the Administrator who logged in as that User. The session belongs to the Shop
     * API and ends at `expires`, which is never extended. It takes the User's existing active
     * Order and does not merge the Order of the current anonymous session into it. With an
     * `impersonationStoreId`, the AuthGuard accepts the session only in that Store.
     *
     * @since 4.0.0
     */
    async createImpersonationSession(
        ctx: RequestContext,
        user: User,
        impersonatingAdministratorId: ID,
        expires: Date,
        impersonationStoreId: ID | null,
    ): Promise<AuthenticatedSession> {
        const activeOrder = await this.orderService.getActiveOrderForUser(ctx, user.id);
        const session = await this.connection.getRepository(ctx, AuthenticatedSession).save(
            new AuthenticatedSession({
                token: await this.generateSessionToken(),
                user,
                activeOrder: activeOrder ?? null,
                authenticationStrategy: IMPERSONATION_AUTH_STRATEGY_NAME,
                impersonatingAdministratorId,
                impersonationStoreId,
                expires,
                invalidated: false,
                apiType: 'shop',
            }),
        );
        await this.withTimeout(this.sessionCacheStrategy.set(await this.serializeSession(session)));
        return session;
    }

    /**
     * @description
     * Deletes one session and removes it from the session cache.
     *
     * @since 4.0.0
     */
    async deleteSession(ctx: RequestContext, session: Session): Promise<void> {
        await this.connection.getRepository(ctx, Session).delete({ id: session.id });
        await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
    }

    /**
     * @description
     * Create an {@link AnonymousSession} and caches it using the configured {@link SessionCacheStrategy},
     * and returns the cached session object.
     */
    async createAnonymousSession(): Promise<CachedSession> {
        const token = await this.generateSessionToken();
        const session = new AnonymousSession({
            token,
            expires: this.getExpiryDate(this.sessionDurationInMs),
            invalidated: false,
        });
        // save the new session
        const newSession = await this.connection.rawConnection.getRepository(AnonymousSession).save(session);
        const serializedSession = await this.serializeSession(newSession);
        await this.withTimeout(this.sessionCacheStrategy.set(serializedSession));
        return serializedSession;
    }

    /**
     * @description
     * Returns the cached session object matching the given session token.
     */
    async getSessionFromToken(sessionToken: string): Promise<CachedSession | undefined> {
        let serializedSession = await this.withTimeout(this.sessionCacheStrategy.get(sessionToken));
        const stale =
            !!serializedSession &&
            (serializedSession.cacheExpiry < new Date().getTime() / 1000 ||
                this.hasOutdatedShape(serializedSession));
        // A custom SessionCacheStrategy may return `expires` as a string
        const expired = !!(serializedSession && new Date(serializedSession.expires) < new Date());
        if (!serializedSession || stale || expired) {
            const session = await this.findSessionByToken(sessionToken);
            if (session) {
                serializedSession = await this.serializeSession(session);
                await this.withTimeout(this.sessionCacheStrategy.set(serializedSession));
                return serializedSession;
            } else {
                return;
            }
        }
        return serializedSession;
    }

    /**
     * A session cached by an earlier version of Vendure stores its user's permissions in another
     * shape, such as the per-Store `channelPermissions` before v4.0. Such an entry is read from
     * the database again, rather than read with the wrong shape.
     */
    private hasOutdatedShape(session: CachedSession): boolean {
        return !!session.user && session.user.shapeVersion !== CACHED_SESSION_USER_SHAPE_VERSION;
    }

    /**
     * @description
     * Serializes a {@link Session} instance into a simplified plain object suitable for caching.
     * The permissions of an authenticated session's user are resolved per scope from the user's
     * {@link RoleAssignment}s via the {@link RolePermissionResolver}.
     */
    async serializeSession(session: AuthenticatedSession | AnonymousSession): Promise<CachedSession> {
        return this.serializeSessionReading(session);
    }

    /**
     * As serializeSession(), reading the User's permissions and Customer through the context's
     * transaction manager if one is given, and otherwise through the raw connection.
     */
    private async serializeSessionReading(
        session: AuthenticatedSession | AnonymousSession,
        readCtx?: RequestContext,
    ): Promise<CachedSession> {
        const { sessionCacheTTL } = this.configService.authOptions;
        const sessionCacheTTLSeconds =
            typeof sessionCacheTTL === 'string' ? ms(sessionCacheTTL as StringValue) / 1000 : sessionCacheTTL;

        const expiry = new Date().getTime() / 1000 + sessionCacheTTLSeconds;
        const serializedSession: CachedSession = {
            cacheExpiry: expiry,
            id: session.id,
            token: session.token,
            expires: session.expires,
            activeOrderId: session.activeOrderId,
            activeStoreId: session.activeStoreId ?? undefined,
            activeMarketId: session.activeMarketId ?? undefined,
            activeSalesChannelId: session.activeSalesChannelId ?? undefined,
        };
        if (this.isAuthenticatedSession(session)) {
            serializedSession.authenticationStrategy = session.authenticationStrategy;
            serializedSession.apiType = session.apiType ?? undefined;
            if (session.impersonatingAdministratorId != null) {
                serializedSession.impersonatingAdministratorId = session.impersonatingAdministratorId;
            }
            if (session.impersonationStoreId != null) {
                serializedSession.impersonationStoreId = session.impersonationStoreId;
            }
            const { user } = session;
            const { globalPermissions, storePermissions, sellerPermissions } =
                await this.rolePermissionResolver.resolvePermissions(user.id, readCtx);
            const customerRepository = readCtx
                ? this.connection.getRepository(readCtx, Customer)
                : this.connection.rawConnection.getRepository(Customer);
            const customer = await customerRepository.findOne({
                where: { user: { id: user.id }, deletedAt: IsNull() },
                select: { id: true, poolId: true },
            });
            serializedSession.user = {
                id: user.id,
                identifier: user.identifier,
                verified: user.verified,
                shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                globalPermissions,
                storePermissions,
                sellerPermissions,
                customerPoolId: customer?.poolId ?? null,
            };
        }
        return serializedSession;
    }

    /**
     * If the session cache is taking longer than say 50ms then something is wrong - it is supposed to
     * be very fast after all! So we will return undefined and let the request continue without a cached session.
     */
    private withTimeout<T>(maybeSlow: Promise<T> | T): Promise<T | undefined> {
        return Promise.race([
            new Promise<undefined>(resolve =>
                setTimeout(() => resolve(undefined), this.sessionCacheTimeoutMs),
            ),
            maybeSlow,
        ]);
    }

    /**
     * Looks for a valid session with the given token and returns one if found.
     */
    private async findSessionByToken(token: string): Promise<Session | undefined> {
        // A cache refill after commit must not cache an active-order link from a lagging replica.
        const queryRunner = this.connection.rawConnection.createQueryRunner('master');
        let session: Session | null;
        try {
            session = await queryRunner.manager
                .getRepository(Session)
                .createQueryBuilder('session')
                .leftJoinAndSelect('session.user', 'user')
                .where('session.token = :token', { token })
                .andWhere('session.invalidated = false')
                .getOne();
        } finally {
            await queryRunner.release();
        }

        if (session && session.expires > new Date()) {
            await this.updateSessionExpiry(session);
            return session;
        }
    }

    /**
     * @description
     * Sets the `activeOrder` on the given cached session object and updates the cache.
     *
     * Accepts the session of a deserialized {@link RequestContext} too, which has no token. The
     * returned session is re-read from the database, so it does have one, unless the session row
     * no longer exists, in which case the input is returned as is.
     */
    async setActiveOrder<T extends CachedSession | DeserializedCachedSession>(
        ctx: RequestContext,
        serializedSession: T,
        order: Order,
    ): Promise<CachedSession | T> {
        const session = await this.connection.getRepository(ctx, Session).findOne({
            where: { id: serializedSession.id },
            relations: findOptionsArrayToObject<Session>(['user']),
        });
        if (session) {
            session.activeOrder = order;
            await this.connection.getRepository(ctx, Session).save(session, { reload: false });
            const updatedSerializedSession = await this.serializeSession(session);
            if (!this.deferSessionCacheInvalidation(ctx, updatedSerializedSession.token)) {
                await this.withTimeout(this.sessionCacheStrategy.set(updatedSerializedSession));
            }
            return updatedSerializedSession;
        }
        return serializedSession;
    }

    /**
     * @description
     * Clears the `activeOrder` on the given cached session object and updates the cache.
     *
     * Accepts the session of a deserialized {@link RequestContext} too, see {@link setActiveOrder}.
     */
    async unsetActiveOrder<T extends CachedSession | DeserializedCachedSession>(
        ctx: RequestContext,
        serializedSession: T,
    ): Promise<CachedSession | T> {
        if (serializedSession.activeOrderId) {
            const session = await this.connection.getRepository(ctx, Session).findOne({
                where: { id: serializedSession.id },
                relations: findOptionsArrayToObject<Session>(['user']),
            });
            if (session) {
                session.activeOrder = null;
                await this.connection.getRepository(ctx, Session).save(session);
                const updatedSerializedSession = await this.serializeSession(session);
                if (!this.deferSessionCacheInvalidation(ctx, updatedSerializedSession.token)) {
                    await this.sessionCacheStrategy.set(updatedSerializedSession);
                }
                return updatedSerializedSession;
            }
        }
        return serializedSession;
    }

    /**
     * @description
     * Sets the active Store, Market and SalesChannel of the session to those of the given
     * context, and updates the cache. A context without one of them clears it on the session. The
     * AuthGuard calls it when a request's Store differs from the session's active Store.
     *
     * @since 4.0.0
     */
    async setActiveScope(ctx: RequestContext, serializedSession: CachedSession): Promise<CachedSession> {
        const session = await this.connection.rawConnection.getRepository(Session).findOne({
            where: { id: serializedSession.id },
            relations: findOptionsArrayToObject<Session>(['user']),
        });
        if (session) {
            // null, not undefined: save() leaves out a column whose value is undefined
            session.activeStoreId = ctx.store?.id ?? null;
            session.activeMarketId = ctx.market?.id ?? null;
            session.activeSalesChannelId = ctx.salesChannel?.id ?? null;
            await this.connection.rawConnection.getRepository(Session).save(session, { reload: false });
            const updatedSerializedSession = await this.serializeSession(session);
            await this.withTimeout(this.sessionCacheStrategy.set(updatedSerializedSession));
            return updatedSerializedSession;
        }
        return serializedSession;
    }

    /**
     * @description
     * Deletes all existing sessions for the given user.
     */
    async deleteSessionsByUser(ctx: RequestContext, user: User): Promise<void> {
        await this.deleteAuthenticatedSessions(ctx, { user: { id: user.id } });
    }

    /**
     * @description
     * Deletes the sessions a User created by logging in, for use after their credentials change.
     * Sessions belonging to the User's API keys are kept, because deleting them would make the keys
     * unusable. If `exceptSessionToken` is given, that session is kept too, so that the User who
     * changed their own password stays logged in.
     *
     * @since 3.8.3
     */
    async deleteLoginSessionsByUser(
        ctx: RequestContext,
        userId: ID,
        options: { exceptSessionToken?: string } = {},
    ): Promise<void> {
        await this.deleteAuthenticatedSessions(ctx, {
            user: { id: userId },
            authenticationStrategy: Not(API_KEY_AUTH_STRATEGY_NAME),
            ...(options.exceptSessionToken ? { token: Not(options.exceptSessionToken) } : {}),
        });
    }

    private async deleteAuthenticatedSessions(
        ctx: RequestContext,
        where: FindOptionsWhere<AuthenticatedSession>,
    ): Promise<void> {
        const repository = this.connection.getRepository(ctx, AuthenticatedSession);
        const sessions = await repository.find({ where });
        await repository.remove(sessions);
        // Inside a transaction, a concurrent request could re-cache a session from the database
        // before the deletion commits, so the cache entries are evicted once the transaction ends.
        const tokensToEvictNow = sessions
            .map(session => session.token)
            .filter(token => !this.deferSessionCacheInvalidation(ctx, token));
        await Promise.all(
            tokensToEvictNow.map(token => this.withTimeout(this.sessionCacheStrategy.delete(token))),
        );
    }

    /**
     * Evicts the cached sessions of the Customer's User, if it has one.
     */
    private async clearSessionCacheForCustomer(customerId: ID): Promise<void> {
        const customer = await this.connection.rawConnection
            .getRepository(Customer)
            .findOne({ where: { id: customerId }, relations: { user: true } });
        if (customer?.user) {
            await this.clearSessionCacheForUser(customer.user.id);
        }
    }

    /**
     * @description
     * Evicts all cached sessions of the given user from the session cache without deleting
     * the sessions themselves, so the user stays logged in. The next request on each session
     * re-serializes it via {@link SessionService.serializeSession}, resolving fresh
     * permissions. Use after changing data which affects a user's permissions.
     *
     * @since 4.0.0
     */
    async clearSessionCacheForUser(userId: ID): Promise<void> {
        const userSessions = await this.connection.rawConnection
            .getRepository(AuthenticatedSession)
            .find({ where: { user: { id: userId } }, select: { id: true, token: true } });
        for (const session of userSessions) {
            await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
        }
    }

    /**
     * @description
     * Deletes session related to API-Key
     */
    async deleteApiKeySession(ctx: RequestContext, apiKey: ApiKey): Promise<void> {
        await this.connection.getRepository(ctx, AuthenticatedSession).delete({
            token: apiKey.apiKeyHash,
            user: { id: apiKey.userId },
            authenticationStrategy: API_KEY_AUTH_STRATEGY_NAME,
        });
        await this.withTimeout(this.sessionCacheStrategy.delete(apiKey.apiKeyHash));
    }

    /**
     * @description
     * Deletes all existing sessions with the given activeOrder.
     */
    async deleteSessionsByActiveOrderId(ctx: RequestContext, activeOrderId: ID): Promise<void> {
        const sessions = await this.connection
            .getRepository(ctx, Session)
            // Using a query builder here because sessions utilize @TableInheritance,
            // `authenticationStrategy` only exists on `AuthenticatedSession`
            .createQueryBuilder('s')
            .where('s.activeOrderId = :activeOrderId', { activeOrderId })
            // Specifically do not delete api key based sessions,
            // else the api key becomes unusable!
            .andWhere('(s.authenticationStrategy != :name OR s.authenticationStrategy IS NULL)', {
                name: API_KEY_AUTH_STRATEGY_NAME,
            })
            .getMany();
        await this.connection.getRepository(ctx, Session).remove(sessions);
        for (const session of sessions) {
            await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
        }
    }

    /**
     * @description
     * Triggers the clean sessions job.
     */
    async triggerCleanSessionsJob(batchSize: number) {
        await this.cleanSessionsJobQueue.add({ batchSize });
    }

    /**
     * @description
     * Cleans expired sessions from the database & the session cache.
     */
    async cleanExpiredSessions(ctx: RequestContext, batchSize: number) {
        const sessions = await this.connection
            .getRepository(ctx, Session)
            .createQueryBuilder('session')
            .where('session.expires < :now', { now: new Date() })
            .orWhere(
                new Brackets(qb1 => {
                    qb1.where('session.userId IS NULL')
                        .andWhere('session.activeOrderId IS NULL')
                        .andWhere('session.updatedAt < :updatedAt', {
                            updatedAt: new Date(Date.now() - ms('7d')),
                        });
                }),
            )
            .take(batchSize)
            .getMany();
        Logger.verbose(`Cleaning ${sessions.length} expired sessions`);
        const expiredImpersonations = await this.getExpiredImpersonations(ctx, sessions);
        await this.connection.getRepository(ctx, Session).remove(sessions);
        for (const session of sessions) {
            await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
        }
        Logger.verbose(`Cleaned ${sessions.length} expired sessions`);
        for (const impersonation of expiredImpersonations) {
            await this.eventBus.publish(
                new CustomerImpersonationEvent(ctx, 'ended', impersonation, 'expired'),
            );
        }
        await this.connection
            .getRepository(ctx, CustomerImpersonationCode)
            .delete({ expiresAt: LessThan(new Date()) });
        return sessions.length;
    }

    /**
     * The impersonation sessions among the given sessions which have expired, with the Customer of
     * each, for the `ended` event.
     */
    private async getExpiredImpersonations(
        ctx: RequestContext,
        sessions: Session[],
    ): Promise<Array<{ sessionId: ID; administratorId: ID; customerId: ID }>> {
        const ids = sessions
            .filter(
                session =>
                    (session as AuthenticatedSession).impersonatingAdministratorId != null &&
                    session.expires < new Date(),
            )
            .map(session => session.id);
        if (!ids.length) {
            return [];
        }
        const impersonations = await this.connection
            .getRepository(ctx, AuthenticatedSession)
            .find({ where: { id: In(ids) }, relations: { user: true } });
        const customers = await this.connection.getRepository(ctx, Customer).find({
            where: { user: { id: In(impersonations.map(session => session.user.id)) } },
            relations: { user: true },
        });
        return impersonations.flatMap(session => {
            const customer = customers.find(c => idsAreEqual(c.user?.id, session.user.id));
            return customer && session.impersonatingAdministratorId != null
                ? [
                      {
                          sessionId: session.id,
                          administratorId: session.impersonatingAdministratorId,
                          customerId: customer.id,
                      },
                  ]
                : [];
        });
    }
    /**
     * If we are over half way to the current session's expiry date, then we update it.
     *
     * This ensures that the session will not expire when in active use, but prevents us from
     * needing to run an update query on *every* request.
     */
    private async updateSessionExpiry(session: Session) {
        if (this.isAuthenticatedSession(session) && session.impersonatingAdministratorId != null) {
            // An impersonation session has a fixed time limit
            return;
        }
        const isApiKeySession =
            this.isAuthenticatedSession(session) &&
            session.authenticationStrategy === API_KEY_AUTH_STRATEGY_NAME;
        const ttlMs = isApiKeySession ? API_KEY_AUTH_STRATEGY_DEFAULT_DURATION_MS : this.sessionDurationInMs;

        if (session.expires.getTime() - Date.now() < ttlMs / 2) {
            const newExpiryDate = this.getExpiryDate(ttlMs);
            session.expires = newExpiryDate;
            await this.connection.rawConnection
                .getRepository(Session)
                .update({ id: session.id }, { expires: newExpiryDate });
        }
    }

    /**
     * Returns a future expiry date according timeToExpireInMs in the future.
     */
    private getExpiryDate(timeToExpireInMs: number): Date {
        return new Date(Date.now() + timeToExpireInMs);
    }

    /**
     * Generates a random session token.
     */
    private generateSessionToken(): Promise<string> {
        return new Promise((resolve, reject) => {
            crypto.randomBytes(32, (err, buf) => {
                if (err) {
                    reject(err);
                }
                resolve(buf.toString('hex'));
            });
        });
    }

    private isAuthenticatedSession(session: Session): session is AuthenticatedSession {
        return session.hasOwnProperty('user') && !!(session as AuthenticatedSession).user;
    }
}
