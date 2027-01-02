import { Injectable, OnModuleInit } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import crypto from 'crypto';
import ms, { type StringValue } from 'ms';
import { isDeepStrictEqual } from 'node:util';
import {
    Brackets,
    EntitySubscriberInterface,
    FindOptionsWhere,
    InsertEvent,
    Not,
    QueryRunner,
    RemoveEvent,
    TransactionCommitEvent,
    TransactionRollbackEvent,
    UpdateEvent,
} from 'typeorm';

import { ApiType } from '../../api/common/get-api-type';
import { DeserializedCachedSession, RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Instrument } from '../../common/instrument-decorator';
import { API_KEY_AUTH_STRATEGY_DEFAULT_DURATION_MS, API_KEY_AUTH_STRATEGY_NAME, Logger } from '../../config';
import { ConfigService } from '../../config/config.service';
import { NoopSessionCacheStrategy } from '../../config/session-cache/noop-session-cache-strategy';
import { CachedSession, SessionCacheStrategy } from '../../config/session-cache/session-cache-strategy';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { Order } from '../../entity/order/order.entity';
import { Role } from '../../entity/role/role.entity';
import { AnonymousSession } from '../../entity/session/anonymous-session.entity';
import { AuthenticatedSession } from '../../entity/session/authenticated-session.entity';
import { Session } from '../../entity/session/session.entity';
import { User } from '../../entity/user/user.entity';
import { JobQueue } from '../../job-queue/job-queue';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { getUserChannelsPermissions } from '../helpers/utils/get-user-channels-permissions';

import { OrderService } from './order.service';

/**
 * @description
 * Contains methods relating to {@link Session} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class SessionService implements EntitySubscriberInterface, OnModuleInit {
    private sessionCacheStrategy: SessionCacheStrategy;
    private cleanSessionsJobQueue: JobQueue<{ batchSize: number }>;
    private readonly sessionDurationInMs: number;
    private readonly sessionCacheTimeoutMs = 50;
    private readonly pendingSessionCacheInvalidations = new WeakMap<QueryRunner, Set<string>>();
    private readonly pendingSessionCacheClears = new WeakSet<QueryRunner>();
    /**
     * `user` is declared on AuthenticatedSession, not the abstract Session queried here, so an
     * object literal typed against Session does not compile.
     */
    private readonly userRelations = findOptionsArrayToObject<Session>([
        'user',
        'user.roles',
        'user.roles.channels',
    ]);

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private orderService: OrderService,
        private jobQueueService: JobQueueService,
        private requestContextService: RequestContextService,
    ) {
        this.sessionCacheStrategy = this.configService.authOptions.sessionCacheStrategy;

        const { sessionDuration } = this.configService.authOptions;
        this.sessionDurationInMs =
            typeof sessionDuration === 'string' ? ms(sessionDuration as StringValue) : sessionDuration;

        // This allows us to register this class as a TypeORM Subscriber while also allowing
        // the injection on dependencies. See https://docs.nestjs.com/techniques/database#subscribers
        this.connection.rawConnection.subscribers.push(this);
    }

    async onModuleInit() {
        this.cleanSessionsJobQueue = await this.jobQueueService.createQueue({
            name: 'clean-sessions',
            process: async job => {
                const ctx = await this.requestContextService.create({
                    apiType: 'admin',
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
        await this.clearSessionCacheOnDataChange(event);
    }

    /** @internal */
    async afterRemove(event: RemoveEvent<any>): Promise<any> {
        await this.clearSessionCacheOnDataChange(event);
    }

    /** @internal */
    async afterUpdate(event: UpdateEvent<any>): Promise<any> {
        await this.clearSessionCacheOnDataChange(event);
    }

    /** @internal */
    async afterTransactionCommit(event: TransactionCommitEvent): Promise<void> {
        await this.invalidateSessionCacheAfterTransaction(event.queryRunner);
    }

    /** @internal */
    async afterTransactionRollback(event: TransactionRollbackEvent): Promise<void> {
        await this.invalidateSessionCacheAfterTransaction(event.queryRunner);
    }

    private async invalidateSessionCacheAfterTransaction(queryRunner: QueryRunner): Promise<void> {
        // Savepoints do not finish the outer transaction. Keep its invalidations until it ends.
        if (queryRunner.isTransactionActive) {
            return;
        }
        const tokens = this.pendingSessionCacheInvalidations.get(queryRunner);
        this.pendingSessionCacheInvalidations.delete(queryRunner);
        if (this.pendingSessionCacheClears.delete(queryRunner)) {
            await this.runDeferredSessionCacheInvalidation(() => this.sessionCacheStrategy.clear());
        }
        if (tokens) {
            for (const token of tokens) {
                await this.runDeferredSessionCacheInvalidation(() => this.sessionCacheStrategy.delete(token));
            }
        }
    }

    private async runDeferredSessionCacheInvalidation(invalidate: () => void | Promise<void>): Promise<void> {
        // Observe failures even if the operation completes after the timeout.
        const invalidation = Promise.resolve()
            .then(invalidate)
            // Retry a failed clear or delete once within the same wait budget.
            // A timeout alone does not mean the first operation has stopped.
            .catch(() => invalidate())
            .then(
                () => true,
                (error: unknown) => {
                    const message = error instanceof Error ? error.message : String(error);
                    Logger.error(`Could not invalidate session cache after transaction: ${message}`);
                    return false;
                },
            );
        if ((await this.withTimeout(invalidation)) === undefined) {
            Logger.warn(
                `Session cache invalidation timed out after ${this.sessionCacheTimeoutMs}ms; ` +
                    'the cache entry may remain stale until it expires.',
            );
        }
    }

    private deferSessionCacheInvalidation(ctx: RequestContext, token: string): boolean {
        const queryRunner: QueryRunner | undefined = (ctx as any)[TRANSACTION_MANAGER_KEY]?.queryRunner;
        if (!queryRunner?.isTransactionActive) {
            return false;
        }
        // Publishing here would expose uncommitted state which might be rolled back. On
        // either outcome, invalidate so the next request reloads the committed session.
        let tokens = this.pendingSessionCacheInvalidations.get(queryRunner);
        if (!tokens) {
            tokens = new Set();
            this.pendingSessionCacheInvalidations.set(queryRunner, tokens);
        }
        tokens.add(token);
        return true;
    }

    private async clearSessionCacheOnDataChange(
        event: InsertEvent<any> | RemoveEvent<any> | UpdateEvent<any>,
    ) {
        if (event.entity) {
            // If a Channel or Role changes, potentially all the cached permissions in the
            // session cache will be wrong, so we just clear the entire cache. It should however
            // be a very rare occurrence in normal operation, once initial setup is complete.
            if (event.entity instanceof Channel || event.entity instanceof Role) {
                if (event.queryRunner?.isTransactionActive) {
                    this.pendingSessionCacheClears.add(event.queryRunner);
                    return;
                }
                await this.withTimeout(this.sessionCacheStrategy.clear());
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
        await this.withTimeout(this.sessionCacheStrategy.set(this.serializeSession(authenticatedSession)));
        return authenticatedSession;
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
        const serializedSession = this.serializeSession(newSession);
        await this.withTimeout(this.sessionCacheStrategy.set(serializedSession));
        return serializedSession;
    }

    /**
     * @description
     * Returns the cached session object matching the given session token.
     */
    async getSessionFromToken(sessionToken: string): Promise<CachedSession | undefined> {
        let serializedSession = await this.withTimeout(this.sessionCacheStrategy.get(sessionToken));
        const stale = !!(serializedSession && serializedSession.cacheExpiry < new Date().getTime() / 1000);
        const expired = !!(serializedSession && serializedSession.expires < new Date());
        if (!serializedSession || stale || expired) {
            const session = await this.findSessionByToken(sessionToken);
            if (session) {
                serializedSession = this.serializeSession(session);
                await this.withTimeout(
                    this.setAndCheckSessionCache(serializedSession).catch((error: unknown) => {
                        const message = error instanceof Error ? error.message : String(error);
                        Logger.error(`Could not refill session cache: ${message}`);
                    }),
                );
                return serializedSession;
            } else {
                return;
            }
        }
        return serializedSession;
    }

    /**
     * Keep the verification attached to the actual write, even if the request times out.
     */
    private async setAndCheckSessionCache(written: CachedSession): Promise<void> {
        await this.writeSessionCache(written);
        await this.evictIfChanged(written);
    }

    private async writeSessionCache(written: CachedSession): Promise<void> {
        try {
            await this.sessionCacheStrategy.set(written);
        } catch (error: unknown) {
            // A cache can store the entry before reporting failure. Check it without
            // delaying the original error past the caller's timeout.
            void this.evictIfChanged(written);
            throw error;
        }
    }

    private async evictIfChanged(written: CachedSession): Promise<void> {
        // A subclass can override set() to store entries and still needs verification.
        if (this.sessionCacheStrategy.set === NoopSessionCacheStrategy.prototype.set) {
            return;
        }
        try {
            // Bound verification separately, starting only once the write settles.
            const latest = await this.withTimeout(this.readSessionByToken(written.token));
            if (latest && latest.expires > new Date()) {
                const current = this.serializeSession(latest);
                if (this.isSameCachedSession(written, current)) {
                    return;
                }
            }
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            Logger.error(`Could not re-check session cache refill: ${message}`);
        }
        try {
            await this.sessionCacheStrategy.delete(written.token);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            Logger.error(`Could not evict stale session cache entry: ${message}`);
        }
    }

    private isSameCachedSession(written: CachedSession, current: CachedSession): boolean {
        // Ignore the two independently refreshed expiry fields. Permission order
        // is not significant, but every permission and channel field is compared.
        const state = (session: CachedSession) => ({
            ...session,
            cacheExpiry: 0,
            expires: undefined,
            user: session.user && {
                ...session.user,
                channelPermissions: session.user.channelPermissions.map(channel => ({
                    ...channel,
                    permissions: [...channel.permissions].sort(),
                })),
            },
        });
        return isDeepStrictEqual(state(written), state(current));
    }

    /**
     * @description
     * Serializes a {@link Session} instance into a simplified plain object suitable for caching.
     */
    serializeSession(session: AuthenticatedSession | AnonymousSession): CachedSession {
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
            activeChannelId: session.activeChannelId,
        };
        if (this.isAuthenticatedSession(session)) {
            serializedSession.authenticationStrategy = session.authenticationStrategy;
            serializedSession.apiType = session.apiType ?? undefined;
            const { user } = session;
            serializedSession.user = {
                id: user.id,
                identifier: user.identifier,
                verified: user.verified,
                channelPermissions: getUserChannelsPermissions(user),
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
        const session = await this.readSessionByToken(token);
        if (session && session.expires > new Date()) {
            await this.updateSessionExpiry(session);
            return session;
        }
    }

    private async readSessionByToken(token: string): Promise<Session | undefined> {
        // A cache refill after commit must not cache an active-order link from a lagging replica.
        const queryRunner = this.connection.rawConnection.createQueryRunner('master');
        let session: Session | null;
        try {
            session = await queryRunner.manager
                .getRepository(Session)
                .createQueryBuilder('session')
                .leftJoinAndSelect('session.user', 'user')
                .leftJoinAndSelect('user.roles', 'roles')
                .leftJoinAndSelect('roles.channels', 'channels')
                .where('session.token = :token', { token })
                .andWhere('session.invalidated = false')
                .getOne();
        } finally {
            await queryRunner.release();
        }

        return session ?? undefined;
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
            relations: this.userRelations,
        });
        if (session) {
            session.activeOrder = order;
            await this.connection.getRepository(ctx, Session).save(session, { reload: false });
            const updatedSerializedSession = this.serializeSession(session);
            if (!this.deferSessionCacheInvalidation(ctx, updatedSerializedSession.token)) {
                await this.withTimeout(this.setAndCheckSessionCache(updatedSerializedSession));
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
                relations: this.userRelations,
            });
            if (session) {
                session.activeOrder = null;
                await this.connection.getRepository(ctx, Session).save(session);
                const updatedSerializedSession = this.serializeSession(session);
                if (!this.deferSessionCacheInvalidation(ctx, updatedSerializedSession.token)) {
                    await this.writeSessionCache(updatedSerializedSession);
                    await this.withTimeout(this.evictIfChanged(updatedSerializedSession));
                }
                return updatedSerializedSession;
            }
        }
        return serializedSession;
    }

    /**
     * @description
     * Sets the `activeChannel` on the given cached session object and updates the cache.
     */
    async setActiveChannel(serializedSession: CachedSession, channel: Channel): Promise<CachedSession> {
        const session = await this.connection.rawConnection.getRepository(Session).findOne({
            where: { id: serializedSession.id },
            relations: this.userRelations,
        });
        if (session) {
            session.activeChannel = channel;
            await this.connection.rawConnection.getRepository(Session).save(session, { reload: false });
            const updatedSerializedSession = this.serializeSession(session);
            await this.withTimeout(this.setAndCheckSessionCache(updatedSerializedSession));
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
     * @description
     * Deletes session related to API-Key
     */
    async deleteApiKeySession(ctx: RequestContext, apiKey: ApiKey): Promise<void> {
        await this.connection.getRepository(ctx, AuthenticatedSession).delete({
            token: apiKey.apiKeyHash,
            user: { id: apiKey.userId },
            authenticationStrategy: API_KEY_AUTH_STRATEGY_NAME,
        });
        if (!this.deferSessionCacheInvalidation(ctx, apiKey.apiKeyHash)) {
            await this.withTimeout(this.sessionCacheStrategy.delete(apiKey.apiKeyHash));
        }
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
            if (!this.deferSessionCacheInvalidation(ctx, session.token)) {
                await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
            }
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
        await this.connection.getRepository(ctx, Session).remove(sessions);
        for (const session of sessions) {
            if (!this.deferSessionCacheInvalidation(ctx, session.token)) {
                await this.withTimeout(this.sessionCacheStrategy.delete(session.token));
            }
        }
        Logger.verbose(`Cleaned ${sessions.length} expired sessions`);
        return sessions.length;
    }
    /**
     * If we are over half way to the current session's expiry date, then we update it.
     *
     * This ensures that the session will not expire when in active use, but prevents us from
     * needing to run an update query on *every* request.
     */
    private async updateSessionExpiry(session: Session) {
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
