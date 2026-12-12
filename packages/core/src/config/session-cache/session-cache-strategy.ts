import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { ApiType } from '../../api/common/get-api-type';
import { InjectableStrategy } from '../../common/types/injectable-strategy';

/**
 * @description
 * The permissions of a user on a specific Channel, as the deprecated `CurrentUser.channels`
 * field lists them. The session cache stores {@link UserStorePermissions} and
 * {@link UserSellerPermissions} instead.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 */
export interface UserChannelPermissions {
    id: ID;
    token: string;
    code: string;
    permissions: Permission[];
}

/**
 * @description
 * The permissions which a user's Store-scope role assignments grant in one Store. Permissions
 * which apply only at the global scope are left out, because they grant nothing in a Store.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 * @since 4.0.0
 */
export interface UserStorePermissions {
    storeId: ID;
    permissions: Permission[];
}

/**
 * @description
 * The permissions which a user's Seller-scope role assignments grant for one Seller. Permissions
 * which do not apply at the Seller scope are left out.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 * @since 4.0.0
 */
export interface UserSellerPermissions {
    sellerId: ID;
    permissions: Permission[];
}

/**
 * @description
 * The version of the {@link CachedSessionUser} shape. A cached session whose user has another
 * `shapeVersion`, or none, was cached by an earlier version of Vendure, and is treated as stale:
 * the session is read from the database again.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 * @since 4.0.0
 */
export const CACHED_SESSION_USER_SHAPE_VERSION = 2;

/**
 * @description
 * A simplified representation of the User associated with the
 * current Session.
 *
 * The permissions are stored per scope, as the user's role assignments grant them: the global
 * permissions apply in every Store and for every Seller, including those created after the
 * session was cached, and the Store and Seller entries apply in their Store or for their Seller
 * only. A permission check combines the entries which cover its target, see
 * `RequestContext.userHasPermissions()`.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 */
export type CachedSessionUser = {
    id: ID;
    identifier: string;
    verified: boolean;
    /**
     * @description
     * The version of this shape, see {@link CACHED_SESSION_USER_SHAPE_VERSION}.
     *
     * @since 4.0.0
     */
    shapeVersion: number;
    /**
     * @description
     * The permissions the user holds globally, in every Store and for every Seller: the
     * permissions of the user's global role assignments, and every assignable permission for a
     * SuperAdmin.
     *
     * @since 4.0.0
     */
    globalPermissions: Permission[];
    /**
     * @description
     * The permissions the user holds in single Stores, one entry per Store.
     *
     * @since 4.0.0
     */
    storePermissions: UserStorePermissions[];
    /**
     * @description
     * The permissions the user holds for single Sellers, one entry per Seller.
     *
     * @since 4.0.0
     */
    sellerPermissions: UserSellerPermissions[];
    /**
     * @description
     * The id of the {@link CustomerPool} of the User's Customer, or `null` if the User has no
     * Customer. In a Store of another pool the session is treated as anonymous: the same email
     * address may be a different Customer there. Missing only on entries cached before the field
     * existed, whose pool is then looked up.
     *
     * @since 4.0.0
     */
    customerPoolId?: ID | null;
};

/**
 * @description
 * A simplified representation of a Session which is easy to
 * store.
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 */
export type CachedSession = {
    /**
     * @description
     * The timestamp after which this cache entry is considered stale and
     * a fresh copy of the data will be set. Based on the `sessionCacheTTL`
     * option.
     */
    cacheExpiry: number;
    id: ID;
    token: string;
    expires: Date;
    activeOrderId?: ID;
    authenticationStrategy?: string;
    user?: CachedSessionUser;
    /**
     * @deprecated Not set since 4.0.0. Use `activeStoreId`, `activeMarketId` and
     * `activeSalesChannelId`.
     */
    activeChannelId?: ID;
    /**
     * @description
     * The Store, Market and SalesChannel of the last request made with this session. See
     * {@link Session}.
     *
     * @since 4.0.0
     */
    activeStoreId?: ID;
    /**
     * @description
     * See `activeStoreId`.
     *
     * @since 4.0.0
     */
    activeMarketId?: ID;
    /**
     * @description
     * See `activeStoreId`.
     *
     * @since 4.0.0
     */
    activeSalesChannelId?: ID;
    /**
     * @description
     * The API on which this session was created. Used by the AuthGuard to reject a session which is
     * replayed against the Admin API. Undefined for anonymous sessions and for sessions created
     * before this field existed.
     *
     * @since 3.8.0
     */
    apiType?: ApiType;
    /**
     * @description
     * The id of the {@link Administrator} who logged in as the session's User, if the session is
     * an impersonation session.
     *
     * @since 4.0.0
     */
    impersonatingAdministratorId?: ID;
    /**
     * @description
     * The id of the {@link Store} to which an impersonation session is bound. Not set for other
     * sessions, and for an impersonation session which is valid in every Store of the
     * Customer's pool.
     *
     * @since 4.0.0
     */
    impersonationStoreId?: ID;
};

/**
 * @description
 * This strategy defines how sessions get cached. Since most requests will need the Session
 * object for permissions data, it can become a bottleneck to go to the database and do a multi-join
 * SQL query each time. Therefore, we cache the session data only perform the SQL query once and upon
 * invalidation of the cache.
 *
 * The Vendure default from v3.1+ is to use a the {@link DefaultSessionCacheStrategy}, which delegates
 * to the configured {@link CacheStrategy} to store the session data. This should be suitable
 * for most use-cases.
 *
 * :::note
 *
 * If you are using v3.1 or later, you should not normally need to implement a custom `SessionCacheStrategy`,
 * since this is now handled by the {@link DefaultSessionCacheStrategy}.
 *
 * :::
 *
 * Prior to v3.1, the default was to use the {@link InMemorySessionCacheStrategy}, which is fast but suitable for
 * single-instance deployments.
 *
 * :::info
 *
 * This is configured via the `authOptions.sessionCacheStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * Here's an example implementation using Redis. To use this, you need to add the
 * [ioredis package](https://www.npmjs.com/package/ioredis) as a dependency.
 *
 * @example
 * ```ts
 * import { CachedSession, Logger, SessionCacheStrategy, VendurePlugin } from '\@vendure/core';
 * import { Redis, RedisOptions } from 'ioredis';
 *
 * export interface RedisSessionCachePluginOptions {
 *   namespace?: string;
 *   redisOptions?: RedisOptions;
 * }
 * const loggerCtx = 'RedisSessionCacheStrategy';
 * const DEFAULT_NAMESPACE = 'vendure-session-cache';
 * const DEFAULT_TTL = 86400;
 *
 * export class RedisSessionCacheStrategy implements SessionCacheStrategy {
 *   private client: Redis;
 *   constructor(private options: RedisSessionCachePluginOptions) {}
 *
 *   init() {
 *     this.client = new Redis(this.options.redisOptions as RedisOptions);
 *     this.client.on('error', err => Logger.error(err.message, loggerCtx, err.stack));
 *   }
 *
 *   async destroy() {
 *     await this.client.quit();
 *   }
 *
 *   async get(sessionToken: string): Promise<CachedSession | undefined> {
 *     try {
 *       const retrieved = await this.client.get(this.namespace(sessionToken));
 *       if (retrieved) {
 *         try {
 *           return JSON.parse(retrieved);
 *         } catch (e: any) {
 *           Logger.error(`Could not parse cached session data: ${e.message}`, loggerCtx);
 *         }
 *       }
 *     } catch (e: any) {
 *       Logger.error(`Could not get cached session: ${e.message}`, loggerCtx);
 *     }
 *   }
 *
 *   async set(session: CachedSession) {
 *     try {
 *       await this.client.set(this.namespace(session.token), JSON.stringify(session), 'EX', DEFAULT_TTL);
 *     } catch (e: any) {
 *       Logger.error(`Could not set cached session: ${e.message}`, loggerCtx);
 *     }
 *   }
 *
 *   async delete(sessionToken: string) {
 *     try {
 *       await this.client.del(this.namespace(sessionToken));
 *     } catch (e: any) {
 *       Logger.error(`Could not delete cached session: ${e.message}`, loggerCtx);
 *     }
 *   }
 *
 *   clear() {
 *     // not implemented
 *   }
 *
 *   private namespace(key: string) {
 *     return `${this.options.namespace ?? DEFAULT_NAMESPACE}:${key}`;
 *   }
 * }
 *
 * \@VendurePlugin({
 *   configuration: config => {
 *     config.authOptions.sessionCacheStrategy = new RedisSessionCacheStrategy(
 *       RedisSessionCachePlugin.options,
 *     );
 *     return config;
 *   },
 * })
 * export class RedisSessionCachePlugin {
 *   static options: RedisSessionCachePluginOptions;
 *   static init(options: RedisSessionCachePluginOptions) {
 *     this.options = options;
 *     return this;
 *   }
 * }
 * ```
 *
 * @docsCategory auth
 * @docsPage SessionCacheStrategy
 * @docsWeight 0
 */
export interface SessionCacheStrategy extends InjectableStrategy {
    /**
     * @description
     * Store the session in the cache. When caching a session, the data
     * should not be modified apart from performing any transforms needed to
     * get it into a state to be stored, e.g. JSON.stringify().
     */
    set(session: CachedSession): void | Promise<void>;

    /**
     * @description
     * Retrieve the session from the cache
     */
    get(sessionToken: string): CachedSession | undefined | Promise<CachedSession | undefined>;

    /**
     * @description
     * Delete a session from the cache
     */
    delete(sessionToken: string): void | Promise<void>;

    /**
     * @description
     * Clear the entire cache
     */
    clear(): void | Promise<void>;
}
