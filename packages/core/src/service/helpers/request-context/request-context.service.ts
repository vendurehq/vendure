import { Injectable } from '@nestjs/common';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { Request } from 'express';
import { GraphQLResolveInfo } from 'graphql';
import ms from 'ms';
import { EntityManager } from 'typeorm';

import { ApiType, getApiType } from '../../../api/common/get-api-type';
import {
    RequestContext,
    RequestContextScope,
    SerializedRequestContext,
} from '../../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../../common/constants';
import {
    ChannelNotFoundError,
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    UserInputError,
} from '../../../common/error/errors';
import { parseAcceptLanguage } from '../../../common/parse-accept-language';
import {
    holdsAnyPermission,
    holdsSomePermissionFor,
    PermissionTarget,
} from '../../../common/permission-coverage';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { getDefaultMarket } from '../../../config/market/default-market';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { User } from '../../../entity/user/user.entity';
import { ChannelService } from '../../services/channel.service';
import { RolePermissionResolver } from '../role-permission-resolver/role-permission-resolver';
import { compareIdsForLockOrder } from '../utils/stock-lock-order';

/**
 * The Store, Market and SalesChannel of a new context, and whether it is global.
 */
interface ResolvedScope {
    scope: RequestContextScope;
    isGlobal: boolean;
}

/**
 * @description
 * Creates new {@link RequestContext} instances.
 *
 * A context's Store, Market and SalesChannel come from what it names: a Store, or a SalesChannel
 * by its token. An Admin API or created context which names neither is global, when its user has
 * global permissions or there is no user; Shop API and Seller contexts never are. When the
 * installation has exactly one Store, a context which names no Store still has that Store, its
 * default Market and its default SalesChannel (the single-Store rule), so code written for one
 * Store needs no Store. Once there is a second Store, a context which names none has none, and
 * Store-scoped work in it throws a clear error rather than falling back to a Store. The
 * exception, for now, is a global context which does not ask for the global scope with
 * `isGlobal: true`: it still gets the default Store, as before v4.0. This fallback is
 * deprecated and logged once, so name the Store.
 *
 * @docsCategory request
 */
@Injectable()
export class RequestContextService {
    private loggedWithoutStore = false;
    private readonly loggedFallbacks = new Set<'create' | 'request'>();

    /** @internal */
    constructor(
        private channelService: ChannelService,
        private configService: ConfigService,
        private rolePermissionResolver: RolePermissionResolver,
        private connection: TransactionalConnection,
    ) {}

    /**
     * @description
     * Creates a RequestContext based on the config provided. This can be useful when interacting
     * with services outside the request-response cycle, for example in stand-alone scripts or in
     * worker jobs.
     *
     * Without a `user`, the resulting context is anonymous and carries no permissions, which
     * services that perform permission checks will reject. Pass the `User` the context should act
     * as — commonly the superadmin for administrative scripts. Its permissions are resolved from
     * its role assignments:
     *
     * ```ts
     * const { superadminCredentials } = this.configService.authOptions;
     * const superAdminUser = await this.connection.rawConnection.getRepository(User).findOneOrFail({
     *     where: { identifier: superadminCredentials.identifier },
     * });
     *
     * const ctx = await this.requestContextService.create({
     *     apiType: 'admin',
     *     user: superAdminUser,
     * });
     * ```
     *
     * With a `store`, the context is scoped to that Store, its default Market and its default
     * SalesChannel. With a SalesChannel token as `channelOrToken`, it is scoped to that
     * SalesChannel, its Store and its default Market. A token which names no SalesChannel throws a
     * ChannelNotFoundError, except in an installation with a single Store, where it is ignored as
     * before v4.0.
     *
     * Without either, the context is global. When the installation has a single Store, a global
     * context also has that Store, its default Market and its default SalesChannel (the
     * single-Store rule). With several Stores, it gets the default Store, as before v4.0. This
     * fallback is deprecated: such a context will have no Store, so that `ctx.storeId` throws.
     * Pass the `store` the work is for, or `isGlobal: true` for a global context without a Store.
     * A context which is not global and names no Store has none with several Stores; the first
     * one is logged, once.
     *
     * A context which names a Store is not global, unless `isGlobal: true` is passed.
     *
     * With a `seller`, the context is a Seller context for that Seller, see
     * {@link RequestContext.seller}. It is never global. It has the Store it names, if any, and
     * otherwise no Store, as an Admin API request of a Seller without a Store header.
     *
     * The context is in the currency of its Market: the Store's default Market, or the default
     * Market of the SalesChannel which the token names. Pass `currencyCode` for a Market of the
     * Store in that currency, as {@link RequestContextService.forCurrency} chooses it. It throws
     * when the Store has no Market in that currency. A global context without a Store has no
     * Market, and takes `currencyCode` as given. Pass `marketCode` for the Market of the Store with
     * that code instead. It throws when the Store has no such Market, or when `currencyCode` is
     * given too and is not the currency of that Market. A context without a Store has no Markets,
     * so `marketCode` throws there too.
     *
     * The context is authorized, as one of a request which passed the auth guard. A plugin which
     * authenticates its own requests, such as one which reads an access token, passes the `session`
     * it resolved and the `isAuthorized` and `authorizedAsOwnerOnly` of that request, instead of a
     * `user`. The context has the translation function of the `req`, if it has one.
     *
     * @since 1.5.0
     */
    async create(config: {
        req?: Request;
        apiType: ApiType;
        /**
         * @description
         * The Store of the context, or its id. Since 4.0.0.
         */
        store?: Store | ID;
        /**
         * @description
         * A SalesChannel token, which names the SalesChannel and its Store.
         *
         * A Channel is deprecated: it names the Store with its id. The default Channel gives a
         * global context with the default Channel's Store, as before v4.0. Pass the store option instead.
         */
        channelOrToken?: Channel | string;
        languageCode?: LanguageCode;
        currencyCode?: CurrencyCode;
        user?: User;
        activeOrderId?: ID;
        /**
         * @description
         * Whether the context is global. By default, a context which names no Store is global, and
         * one which names a Store is not. Since 4.0.0.
         */
        isGlobal?: boolean;
        /**
         * @description
         * Creates a Seller context for this Seller. It is never global, so isGlobal is ignored
         * with it. Since 4.0.0.
         */
        seller?: Seller;
        /**
         * @description
         * The context of the caller. The new context reads and writes through the caller's
         * transaction, so it finds a Store which was created in that transaction, and its
         * writes are rolled back with it. Since 4.0.0.
         */
        ctx?: RequestContext;
        /**
         * @description
         * The session of the context, in place of the one which is created for the user. Since 4.0.0.
         */
        session?: CachedSession;
        /**
         * @description
         * Whether the context is authorized, as RequestContext.isAuthorized. Since 4.0.0.
         *
         * @default true
         */
        isAuthorized?: boolean;
        /**
         * @description
         * Whether the context is authorized only as the owner of the entities it reads, as
         * RequestContext.authorizedAsOwnerOnly. Since 4.0.0.
         *
         * @default false
         */
        authorizedAsOwnerOnly?: boolean;
        /**
         * @description
         * The code of the Market of the context, one of the Store's Markets. Since 4.0.0.
         */
        marketCode?: string;
    }): Promise<RequestContext> {
        const { req, apiType, languageCode, currencyCode, user, activeOrderId, seller, marketCode } = config;
        let session: CachedSession | undefined = config.session;
        if (user && !session) {
            const { globalPermissions, storePermissions, sellerPermissions } =
                await this.rolePermissionResolver.resolvePermissions(user.id);
            session = {
                user: {
                    id: user.id,
                    identifier: user.identifier,
                    verified: user.verified,
                    shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
                    globalPermissions,
                    storePermissions,
                    sellerPermissions,
                },
                id: '__dummy_session_id__',
                token: '__dummy_session_token__',
                expires: new Date(Date.now() + ms('1y')),
                cacheExpiry: ms('1y'),
                activeOrderId,
            };
        }
        const { scope, isGlobal } = await this.resolveCreatedScope(config, session?.user);
        const ctx = new RequestContext({
            req,
            apiType,
            channel: await this.legacyChannelOf(config.ctx, scope.store),
            withoutStore: !scope.store,
            ...scope,
            seller,
            isGlobal,
            languageCode: languageCode ?? (!scope.store ? this.configService.defaultLanguageCode : undefined),
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            currencyCode: scope.market ? undefined : currencyCode,
            session,
            isAuthorized: config.isAuthorized ?? true,
            authorizedAsOwnerOnly: config.authorizedAsOwnerOnly ?? false,
            translationFn: (req as any)?.t,
        });
        const transactionManager: EntityManager | undefined =
            config.ctx && (config.ctx as any)[TRANSACTION_MANAGER_KEY];
        if (transactionManager?.queryRunner && !transactionManager.queryRunner.isReleased) {
            (ctx as any)[TRANSACTION_MANAGER_KEY] = transactionManager;
        }
        if (marketCode != null) {
            return this.forMarketCode(ctx, marketCode, currencyCode, languageCode != null);
        }
        return currencyCode && ctx.market ? this.forCurrency(ctx, currencyCode) : ctx;
    }

    /**
     * The scope of a context from create(): the Store it names, or else the Store of an unnamed
     * scope, see getStoreIdOfUnnamedScope().
     */
    private async resolveCreatedScope(
        config: Parameters<RequestContextService['create']>[0],
        user: CachedSessionUser | undefined,
    ): Promise<ResolvedScope> {
        const { apiType, seller, channelOrToken, store, ctx } = config;
        let scope: RequestContextScope | undefined;
        let namesDefaultChannel = false;
        if (store != null) {
            scope = await this.requireStoreScope(ctx, store instanceof Store ? store.id : store);
        } else if (channelOrToken instanceof Channel) {
            if (channelOrToken.id != null) {
                scope = await this.requireStoreScope(ctx, channelOrToken.id);
                namesDefaultChannel = channelOrToken.code === DEFAULT_CHANNEL_CODE;
            }
        } else if (channelOrToken) {
            const salesChannel = await this.findToken(ctx, channelOrToken, false);
            if (salesChannel?.storeId != null) {
                const storeScope = await this.requireStoreScope(ctx, salesChannel.storeId);
                scope = await this.scopeOfSalesChannel(ctx, storeScope, salesChannel);
                namesDefaultChannel = this.isDefaultChannelSalesChannel(storeScope, salesChannel);
            }
        }
        const mayBeGlobal = RequestContext.canBeGlobal(apiType, seller);
        if (scope) {
            return {
                scope,
                isGlobal:
                    mayBeGlobal &&
                    (config.isGlobal ?? (namesDefaultChannel && this.hasGlobalPermission(user))),
            };
        }
        // A Seller context has a Store only when it names one: the single-Store rule would give
        // it the Store's records, such as its Orders, which are not the Seller's
        if (seller) {
            return { scope: {}, isGlobal: false };
        }
        const isGlobal = mayBeGlobal && (config.isGlobal ?? this.hasGlobalPermission(user));
        // A context created with isGlobal: true asks for the global scope, without a Store
        const storeId = await this.getStoreIdOfUnnamedScope(
            ctx,
            isGlobal && config.isGlobal !== true,
            'create',
        );
        if (storeId == null && !isGlobal) {
            this.logWithoutStore();
        }
        return { scope: storeId != null ? await this.requireStoreScope(ctx, storeId) : {}, isGlobal };
    }

    /**
     * A copy of the context in the Market of its Store with the given code, for create().
     */
    private async forMarketCode<T extends RequestContext>(
        ctx: T,
        marketCode: string,
        currencyCode: CurrencyCode | undefined,
        keepLanguage: boolean,
    ): Promise<T> {
        const market =
            ctx.store &&
            (await this.channelService.getStoreMarkets(ctx, ctx.store.id)).find(m => m.code === marketCode);
        if (!ctx.store || !market) {
            throw new UserInputError('error.market-code-not-found', {
                marketCode,
                storeCode: ctx.store?.code ?? '',
            });
        }
        // As in a request: a Shop API context is in a Market its SalesChannel allows
        const allowed = (ctx.apiType !== 'admin' && ctx.salesChannel?.allowedMarkets) || [];
        if (ctx.salesChannel && allowed.length && !allowed.some(a => idsAreEqual(a.id, market.id))) {
            throw new UserInputError('error.market-not-allowed-in-sales-channel', {
                marketCode: market.code,
                salesChannelCode: ctx.salesChannel.code,
            });
        }
        if (currencyCode && market.currencyCode !== currencyCode) {
            throw new UserInputError('error.currency-not-available', { currencyCode });
        }
        // In the Market's language, as a request which names the Market, unless one was given
        const scope = { store: ctx.store, market, salesChannel: ctx.salesChannel };
        return ctx.copy(scope, { keepCurrencyAndLanguage: keepLanguage }) as T;
    }

    /**
     * @description
     * Creates a new RequestContext based on an Express request object. This is used internally
     * in the API layer by the AuthGuard, and creates the RequestContext which is then passed
     * to all resolvers & controllers.
     *
     * A request names its SalesChannel, and so its Store, by the token in the SalesChannel token
     * header (`apiOptions.salesChannelTokenKey`), or in the deprecated Channel token header
     * (`apiOptions.channelTokenKey`). A token which names no SalesChannel fails, except in the
     * deprecated header of an installation with a single Store, where it is ignored as before v4.0.
     * A Shop API request without a token has the only SalesChannel of the installation, and fails
     * when there are several. A custom route (a REST controller) needs no token: it serves the
     * webhooks of payment and other providers, which cannot send one.
     *
     * An Admin API request of an active user may name its Store in the Store header
     * (`apiOptions.storeHeaderKey`) and its Seller in the Seller header
     * (`apiOptions.sellerHeaderKey`), each by id. The user must hold a role assignment which covers
     * what the header names: a global assignment, or one in that Store or for that Seller.
     * Otherwise the request fails with a `ForbiddenError`. The same holds for the Store of a token.
     * A user whose only role assignments are for one Seller is in that Seller's context without the
     * header. An Admin API request which names no Store is global, with the only Store of an
     * installation with one.
     */
    async fromRequest(
        req: Request,
        info?: GraphQLResolveInfo,
        requiredPermissions?: Permission[],
        session?: CachedSession,
    ): Promise<RequestContext> {
        const apiType = getApiType(info);
        // Only an Admin API request of an active user names its scope by header. An anonymous one
        // may only log in or run other public operations, so it has no scope to check.
        const scopeUser = apiType === 'admin' ? session?.user : undefined;
        const seller = scopeUser && (await this.resolveSellerOfRequest(req, scopeUser));
        const resolved = await this.resolveRequestScope(req, apiType, {
            user: scopeUser,
            sessionUser: session?.user,
            seller,
            requiredPermissions,
        });
        // A copy: the scope is the cached object
        const scope: RequestContextScope = { ...resolved.scope };
        scope.market = await this.resolveMarket(req, apiType, scope);

        const hasOwnerPermission = !!requiredPermissions && requiredPermissions.includes(Permission.Owner);
        const languageCode = this.getLanguageCode(req, scope);
        this.checkRequestedCurrency(req, scope.market);
        const translationFn = (req as any).t;
        const options: ConstructorParameters<typeof RequestContext>[0] = {
            req,
            apiType,
            channel: await this.legacyChannelOf(undefined, scope.store),
            withoutStore: !scope.store,
            ...scope,
            seller,
            isGlobal: resolved.isGlobal,
            languageCode,
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            session,
            isAuthorized: false,
            authorizedAsOwnerOnly: false,
            translationFn,
        };
        // The context's own check decides, at the context's default target
        const isAuthorized = new RequestContext(options).userHasPermissions(requiredPermissions ?? []);
        return new RequestContext({
            ...options,
            isAuthorized,
            authorizedAsOwnerOnly: !isAuthorized && hasOwnerPermission,
        });
    }

    /**
     * @description
     * Rebuilds a RequestContext from a serialized object created by `RequestContext.serialize()`,
     * for example in a job queue worker. This is the way for a worker to get its context: it has
     * the full Store, Market and SalesChannel rows, with their custom fields, the Market's zones
     * and the Store's pool. The serialized object holds only their ids and scalar columns, which
     * is all that the static `RequestContext.deserialize()` gives.
     *
     * The rows are those of the serialized Store's id, or for a context serialized before v4.0,
     * of its Channel's id, which the upgrade gave the Channel's Store. The Market and SalesChannel
     * are those the context was serialized in, or the Store's default ones if they have been
     * deleted since. They come from the same per-process cache as a request's, so this queries the
     * database at most once per Store and cache period. A context without a Store gets none. A
     * Store which no longer exists throws an EntityNotFoundError.
     *
     * The context keeps the language and currency it was serialized with. Since v4.0, that is the
     * currency of the request which enqueued the job; before, a worker ran in the Channel's
     * default currency.
     *
     * Pass `MutableRequestContext` (or another subclass with a static `deserialize()`) as
     * `contextType` to get an instance of it.
     *
     * @example
     * ```ts
     * process: async job => {
     *     const ctx = await this.requestContextService.deserialize(job.data.ctx);
     *     // ...
     * }
     * ```
     *
     * @since 4.0.0
     */
    async deserialize<T extends RequestContext = RequestContext>(
        serialized: SerializedRequestContext,
        contextType: { deserialize(serialized: SerializedRequestContext): T } = RequestContext as any,
    ): Promise<T> {
        const ctx = contextType.deserialize(serialized);
        if (ctx.store?.id == null) {
            return ctx;
        }
        const stored = await this.requireStoreScope(ctx, ctx.store.id);
        const market = await this.findSerialized(ctx, stored, 'market');
        // A context serialized before v4.0 has no Market, but the currency it was enqueued in
        const currencyCode = ctx.market ? undefined : ctx.currencyCode;
        const scope = {
            ...stored,
            market: currencyCode
                ? await this.marketForKeptCurrency(ctx, { ...stored, market }, currencyCode)
                : market,
            salesChannel: await this.findSerialized(ctx, stored, 'salesChannel'),
        };
        // The full rows, in the language and currency the job was enqueued with
        return ctx.copy(scope, { keepCurrencyAndLanguage: true }) as T;
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the given Store and to its default Market and
     * SalesChannel. This is the way to switch a context to another Store without copying internal
     * transaction symbols.
     *
     * The copy preserves the caller's user, session, authorization state, and active database
     * transaction (`TRANSACTION_MANAGER`), so writes made through both the original context and
     * the returned context participate in the same transaction and commit or roll back atomically.
     * The Store, Market and SalesChannel are loaded through the context's transaction, so a Store
     * created or updated earlier in the same transaction is found.
     *
     * Throws an {@link EntityNotFoundError} if no Store exists with the given id.
     *
     * By default the copy switches to the target Store's default language and currency (from its
     * default Market). Pass `{ keepCurrencyAndLanguage: true }` to keep the caller's language and
     * currency, in a Market of the target Store in that currency, as
     * {@link RequestContextService.forCurrency} chooses it. It throws when the target Store has no
     * Market in that currency. When the target Store is the context's own, the copy then keeps the
     * context's Market and SalesChannel.
     *
     * A global context stays global in its own Store; a copy in another Store is not global. A
     * Seller context keeps its Seller and is never global.
     *
     * @example
     * ```ts
     * // Atomic cross-Store order transfer inside a single transaction:
     * await this.connection.withTransaction(ctx, async txCtx => {
     *     const targetCtx = await this.requestContextService.forStore(txCtx, targetStoreId, {
     *         keepCurrencyAndLanguage: true,
     *     });
     *     // Both txCtx (source branch) and targetCtx (target branch) share the same
     *     // database transaction: if either step fails, both roll back together.
     *     await this.cancelInSourceBranch(txCtx, orderId);
     *     await this.createInTargetBranch(targetCtx, orderData);
     * });
     * ```
     *
     * @since 4.0.0
     */
    async forStore<T extends RequestContext>(
        ctx: T,
        storeOrId: Store | ID,
        options?: { keepCurrencyAndLanguage?: boolean },
    ): Promise<T> {
        const storeId = storeOrId instanceof Store ? storeOrId.id : storeOrId;
        if (storeId == null || storeId === '') {
            throw new EntityNotFoundError('Store', storeId ?? '');
        }
        if (options?.keepCurrencyAndLanguage && ctx.store && idsAreEqual(ctx.store.id, storeId)) {
            return ctx.copy() as T;
        }
        return this.copyToScope(ctx, await this.requireStoreScope(ctx, storeId), {
            keepCurrencyAndLanguage: options?.keepCurrencyAndLanguage,
            requireCurrency: true,
        });
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the Store with the id of the given Channel, and to
     * its default Market and SalesChannel.
     *
     * A global context stays global in the default Channel. A global context without a Store
     * keeps none there, unless `{ withStore: true }` is passed: the copy then has the default
     * Channel's Store, and stays global.
     *
     * By default the copy switches to the Store's default language and currency. Pass
     * `{ keepCurrencyAndLanguage: true }` to keep the context's own.
     *
     * @deprecated Use {@link RequestContextService.forStore}. Channel is removed in v4.0.
     * @since 4.0.0
     */
    async forChannel<T extends RequestContext>(
        ctx: T,
        channel: Channel,
        options?: { keepCurrencyAndLanguage?: boolean; withStore?: boolean },
    ): Promise<T> {
        // TODO(v4-channels P11-2): goes with Channel.
        const isDefaultChannel = channel.code === DEFAULT_CHANNEL_CODE;
        if (!options?.withStore && (ctx.isGlobal || ctx.isSellerContext) && !ctx.store && isDefaultChannel) {
            return ctx.copy() as T;
        }
        return this.copyToScope(ctx, await this.requireStoreScope(ctx, channel.id), {
            keepCurrencyAndLanguage: options?.keepCurrencyAndLanguage,
            isGlobal: ctx.isGlobal && (isDefaultChannel || idsAreEqual(channel.id, ctx.store?.id)),
            channel,
        });
    }

    /**
     * A copy of the context in the given Store scope. With `keepCurrencyAndLanguage`, the copy is
     * in a Market of the Store with the context's currency, which with `requireCurrency` must
     * exist.
     */
    private async copyToScope<T extends RequestContext>(
        ctx: T,
        storeScope: RequestContextScope,
        options: {
            keepCurrencyAndLanguage?: boolean;
            requireCurrency?: boolean;
            isGlobal?: boolean;
            channel?: Channel;
        },
    ): Promise<T> {
        const currencyCode = ctx.currencyCode;
        const scope =
            options.keepCurrencyAndLanguage && currencyCode
                ? {
                      ...storeScope,
                      market: await this.marketForKeptCurrency(
                          ctx,
                          storeScope,
                          currencyCode,
                          options.requireCurrency,
                      ),
                  }
                : storeScope;
        return ctx.copy(scope, {
            keepCurrencyAndLanguage: options.keepCurrencyAndLanguage,
            isGlobal: options.isGlobal,
            channel: options.channel ?? (await this.legacyChannelOf(ctx, scope.store)),
        }) as T;
    }

    /**
     * @description
     * Returns a copy of the context in a Market of its Store whose currency is the given one, or
     * the context itself if its Market has that currency. Since v4.0 a Market has one currency, so
     * this is the way to work in another currency of the Store, for example to price an Order in
     * the currency it was created in.
     *
     * The Market is the context's own if it has the currency, else the Store's default Market if
     * it has the currency, else the first Market of the Store (by id) with that currency. A Store
     * without a Market in the currency throws an error.
     *
     * @since 4.0.0
     */
    async forCurrency<T extends RequestContext>(ctx: T, currencyCode: CurrencyCode): Promise<T> {
        if (ctx.currencyCode === currencyCode) {
            return ctx;
        }
        const market = ctx.store && (await this.findMarketInCurrency(ctx, ctx.store, currencyCode));
        if (!market) {
            throw new UserInputError('error.currency-not-available', { currencyCode });
        }
        const scope = { store: ctx.store, market, salesChannel: ctx.salesChannel };
        return ctx.copy(scope, { keepCurrencyAndLanguage: true }) as T;
    }

    /**
     * The Market of the Store with the given currency, as {@link RequestContextService.forCurrency}
     * chooses it, preferring `preferred` (the context's Market) and then the Store's default.
     */
    private async findMarketInCurrency(
        ctx: RequestContext | undefined,
        store: Store,
        currencyCode: CurrencyCode,
        preferred?: Market,
    ): Promise<Market | undefined> {
        if (preferred?.currencyCode === currencyCode) {
            return preferred;
        }
        const inCurrency = (await this.channelService.getStoreMarkets(ctx, store.id))
            .filter(m => m.currencyCode === currencyCode)
            .sort((a, b) => compareIdsForLockOrder(a.id, b.id));
        return inCurrency.find(m => idsAreEqual(m.id, store.defaultMarketId)) ?? inCurrency[0];
    }

    /**
     * The Market in which a copy keeps the currency of its context: a Market of the new Store with
     * that currency. A Store without one keeps its default Market, with the kept currency, or with
     * `requireCurrency` throws.
     */
    private async marketForKeptCurrency(
        ctx: RequestContext,
        scope: RequestContextScope,
        currencyCode: CurrencyCode,
        requireCurrency = false,
    ): Promise<Market | undefined> {
        if (!scope.store || scope.market?.currencyCode === currencyCode) {
            return scope.market;
        }
        const market = await this.findMarketInCurrency(ctx, scope.store, currencyCode);
        if (!market && requireCurrency) {
            throw new UserInputError('error.currency-not-available', { currencyCode });
        }
        if (market || !scope.market) {
            return market ?? scope.market;
        }
        // Only for prices in this context: the Market is not stored, and no Order records it. A
        // seller Order gets a real Market of its Store in the currency before its context is made.
        return new Market({ ...scope.market, currencyCode });
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the Store, Market and SalesChannel the Order
     * records, as {@link RequestContextService.forOrderMarket} does. It keeps the transaction,
     * user and session of the given context.
     *
     * An Administrator in a global context can settle, fulfil, modify or cancel Orders of any
     * Store. Stock decisions (which StockLocations apply, whether inventory is tracked) must follow
     * the Order's own Store, not the scope of whoever triggers the action. A seller Order belongs
     * to the Store of its aggregate Order. The context itself is returned when it is already in the
     * Order's Store, Market and SalesChannel, or there is no such Order.
     *
     * @since 4.0.0
     */
    async forOrder<T extends RequestContext>(ctx: T, orderId: ID): Promise<T> {
        const order = await this.connection.getRepository(ctx, Order).findOne({
            where: { id: orderId },
            select: { id: true, storeId: true, marketId: true, salesChannelId: true },
            loadEagerRelations: false,
        });
        if (!order) {
            return ctx;
        }
        return this.forOrderMarket(ctx, order);
    }

    /**
     * The SalesChannel which has the token, or undefined for an empty token. A token which names
     * none throws, except in the deprecated Channel token key (`strict` false) and in create() of
     * an installation with a single Store, where it is ignored: the v3 fallback for a single
     * Channel, which existing clients rely on. The Dashboard, for one, recovers through it when its
     * active Channel was deleted.
     */
    private async findToken(
        ctx: RequestContext | undefined,
        token: string,
        strict: boolean,
    ): Promise<SalesChannel | undefined> {
        if (!token) {
            return undefined;
        }
        const ofToken = await this.channelService.getSalesChannelFromToken(ctx, token);
        if (ofToken) {
            return ofToken.salesChannel;
        }
        if (strict || (await this.channelService.getOnlyStoreId(ctx)) == null) {
            throw new ChannelNotFoundError(token);
        }
        return undefined;
    }

    /**
     * Whether the SalesChannel has the token of the default Channel. Before v4.0, the default
     * Channel stood for the global scope, so an Admin API request or a created context with its
     * token stays global, with the default Channel's Store.
     *
     * TODO(v4-channels P11-2): goes with the default Channel, once clients stop sending its token
     * for the global scope.
     */
    private isDefaultChannelSalesChannel(storeScope: RequestContextScope, salesChannel: SalesChannel) {
        const { store } = storeScope;
        return (
            store?.code === DEFAULT_CHANNEL_CODE && idsAreEqual(store.defaultSalesChannelId, salesChannel.id)
        );
    }

    /**
     * The scope of a context created for the given SalesChannel of the Store: the SalesChannel,
     * and its default Market, as a request without a Market header gets.
     */
    private async scopeOfSalesChannel(
        ctx: RequestContext | undefined,
        storeScope: RequestContextScope,
        salesChannel: SalesChannel,
    ): Promise<RequestContextScope> {
        if (!storeScope.store) {
            return storeScope;
        }
        const markets = await this.channelService.getStoreMarkets(ctx, storeScope.store.id);
        const market =
            markets.find(m => idsAreEqual(m.id, salesChannel.defaultMarketId)) ?? storeScope.market;
        return { ...storeScope, salesChannel, market };
    }

    /**
     * @description
     * Returns a copy of the context in the Market and SalesChannel the Order records, so that its
     * prices, currency, promotions, shipping and taxes are those of the Order's Market, whichever
     * Market the request is in. The copy keeps the language of the context. The context itself is
     * returned when it is already in the Order's Store, Market and SalesChannel, or the Order
     * records none of them (one created in a context without a Store). For an Order which records
     * its Store but no Market (an Order of a v3 database which `migrateOrdersToStores()` has not
     * fully reached), a context in that Store is returned as it is, and a context in another Store
     * moves to the default Market of the Order's Store.
     *
     * A context in another Store, such as an Administrator's in the default Store acting on an
     * Order of another Store, is first scoped to the Order's Store, as
     * {@link RequestContextService.forStore} does.
     *
     * @since 4.0.0
     */
    async forOrderMarket<T extends RequestContext>(
        ctx: T,
        order: Pick<Order, 'marketId' | 'storeId'> & Partial<Pick<Order, 'salesChannelId'>>,
    ): Promise<T> {
        const { marketId, storeId, salesChannelId } = order;
        const inStore = storeId == null || idsAreEqual(ctx.store?.id, storeId);
        const inMarket = marketId == null || idsAreEqual(ctx.market?.id, marketId);
        const inSalesChannel = salesChannelId == null || idsAreEqual(ctx.salesChannel?.id, salesChannelId);
        if (inStore && inMarket && inSalesChannel) {
            return ctx;
        }
        const storeCtx =
            storeId != null && !idsAreEqual(ctx.store?.id, storeId)
                ? await this.copyToScope(ctx, await this.requireStoreScope(ctx, storeId), {})
                : ctx;
        const market =
            marketId == null
                ? storeCtx.market
                : storeCtx.store &&
                  (await this.channelService.getStoreMarkets(ctx, storeCtx.store.id)).find(m =>
                      idsAreEqual(m.id, marketId),
                  );
        if (marketId != null && !market) {
            throw new InternalServerError('error.entity-with-id-not-found', {
                entityName: 'Market',
                id: marketId,
            });
        }
        // The SalesChannel the Order was placed through, while it is one of the Store's
        const salesChannel =
            salesChannelId == null ||
            idsAreEqual(storeCtx.salesChannel?.id, salesChannelId) ||
            !storeCtx.store
                ? storeCtx.salesChannel
                : ((await this.channelService.getStoreSalesChannels(ctx, storeCtx.store.id)).find(sc =>
                      idsAreEqual(sc.id, salesChannelId),
                  ) ?? storeCtx.salesChannel);
        // Copied from the given context, so that it keeps its language
        const scope = { store: storeCtx.store, market, salesChannel };
        return ctx.copy(scope, {
            keepCurrencyAndLanguage: true,
            isGlobal: storeCtx.isGlobal,
            channel: storeCtx.channel,
        }) as T;
    }

    /**
     * The Market of a request, which the MarketResolutionStrategy picks among the Markets of the
     * request's Store which its SalesChannel allows. An Admin API request may work in any Market of
     * the Store: an administrator manages them all, not only those one SalesChannel sells in. A
     * request without a Store, such as a global admin's with several Stores, has no Market. The
     * strategy returns undefined for the default Market among the allowed ones, as
     * DefaultMarketResolutionStrategy picks it.
     */
    private async resolveMarket(
        req: Request,
        apiType: ApiType,
        scope: RequestContextScope,
    ): Promise<Market | undefined> {
        const { store, salesChannel } = scope;
        if (!store) {
            return scope.market;
        }
        const storeMarkets = await this.channelService.getStoreMarkets(undefined, store.id);
        const allowed = (apiType !== 'admin' && salesChannel?.allowedMarkets) || [];
        const isAllowed = (candidate: Market) =>
            !allowed.length || allowed.some(a => idsAreEqual(a.id, candidate.id));
        const markets = storeMarkets.filter(isAllowed);
        const resolved = await this.configService.apiOptions.marketResolutionStrategy.resolveMarket({
            req,
            apiType,
            marketCode: this.getMarketCode(req),
            store,
            salesChannel,
            markets,
        });
        if (resolved && !idsAreEqual(resolved.storeId, store.id)) {
            throw new InternalServerError('error.market-not-in-store', {
                marketId: String(resolved.id),
                storeCode: store.code,
            });
        }
        // A strategy which returns undefined gets the default Market, as
        // DefaultMarketResolutionStrategy picks it
        const market = resolved ?? getDefaultMarket({ store, salesChannel, markets }) ?? scope.market;
        if (market && salesChannel && !isAllowed(market)) {
            throw new UserInputError('error.market-not-allowed-in-sales-channel', {
                marketCode: market.code,
                salesChannelCode: salesChannel.code,
            });
        }
        return market;
    }

    /**
     * The Market or SalesChannel a serialized context was in, loaded again with its relations. One
     * which was deleted since gives the Store's default one, with a warning.
     */
    private async findSerialized<K extends 'market' | 'salesChannel'>(
        ctx: RequestContext,
        scope: RequestContextScope,
        field: K,
    ): Promise<RequestContextScope[K]> {
        const serializedId = ctx[field]?.id;
        if (serializedId == null || !scope.store || idsAreEqual(serializedId, scope[field]?.id)) {
            return scope[field];
        }
        const rows =
            field === 'market'
                ? await this.channelService.getStoreMarkets(ctx, scope.store.id)
                : await this.channelService.getStoreSalesChannels(ctx, scope.store.id);
        const row = rows.find(r => idsAreEqual(r.id, serializedId));
        if (!row) {
            const name = field === 'market' ? 'Market' : 'SalesChannel';
            Logger.warn(
                `The ${name} ${String(serializedId)} of a serialized context no longer exists in the Store ` +
                    `"${scope.store.code}", so the context has the Store's default ${name}.`,
            );
            return scope[field];
        }
        return row as RequestContextScope[K];
    }

    /**
     * The scope of a Shop API request which sends no token: the only SalesChannel of the
     * installation, with its Store and default Market, or undefined when there are several.
     * Several SalesChannels could each have their own Markets and assortment, so the request must
     * say which.
     */
    private async getOnlySalesChannelScope(): Promise<RequestContextScope | undefined> {
        const storeId = await this.channelService.getOnlyStoreId();
        if (storeId == null) {
            return undefined;
        }
        const salesChannels = await this.channelService.getStoreSalesChannels(undefined, storeId);
        if (salesChannels.length !== 1) {
            return undefined;
        }
        return this.scopeOfSalesChannel(
            undefined,
            await this.requireStoreScope(undefined, storeId),
            salesChannels[0],
        );
    }

    /**
     * The Store with the given id, with its pool, its default Market and its default
     * SalesChannel. A Store which does not exist throws an EntityNotFoundError. A Store without
     * its default Market or SalesChannel is a data error, which a fallback would hide. The rows are
     * cached per process, so the result is a copy.
     */
    private async requireStoreScope(
        ctx: RequestContext | undefined,
        storeId: ID,
    ): Promise<RequestContextScope> {
        const scope = await this.channelService.getStoreMirror(ctx, storeId);
        if (!scope.store) {
            throw new EntityNotFoundError('Store', storeId);
        }
        if (!scope.market || !scope.salesChannel) {
            throw new InternalServerError('error.store-scope-not-found', {
                storeCode: scope.store.code,
                storeId: String(storeId),
            });
        }
        return { ...scope };
    }

    /**
     * The Channel of the Store, which has the Store's id, or the default Channel for a context
     * without a Store, as before v4.0. Only for code which still reads `ctx.channel`: the
     * context's own logic does not read it, and a context without a Store is created with
     * `withoutStore`, so that it does not get the default Channel's Store.
     *
     * TODO(v4-channels P11-2): goes with Channel.
     */
    private async legacyChannelOf(
        ctx: RequestContext | undefined,
        store: Store | undefined,
    ): Promise<Channel | undefined> {
        return store
            ? this.channelService.getChannelOfStore(ctx, store.id)
            : this.channelService.getDefaultChannel(ctx);
    }

    /** Whether a context of the user may be global: one without a user, or with global permissions. */
    private hasGlobalPermission(user: CachedSessionUser | undefined): boolean {
        return !user || !!user.globalPermissions?.length;
    }

    /**
     * The Store of a context which names none: the only Store of an installation with one (the
     * single-Store rule). With several Stores, a global context gets the default Store, and any
     * other context none.
     *
     * TODO(v4-channels P11-2) global-default-store fallback: with several Stores, a global
     * context which names no Store gets the default Store. It covers exactly: an Admin API request
     * or custom route with neither a token nor a Store header, from a user with global permissions
     * (or none); and create() without a store, token, Channel or `isGlobal: true`, for such a
     * user. Remove it once the services handle a global context without a Store (ctx.storeId) and
     * the Dashboard's All Stores scope works with one; such a context then has no Store.
     */
    private async getStoreIdOfUnnamedScope(
        ctx: RequestContext | undefined,
        isGlobal: boolean,
        source: 'create' | 'request',
    ): Promise<ID | undefined> {
        const onlyStoreId = await this.channelService.getOnlyStoreId(ctx);
        if (onlyStoreId != null || !isGlobal) {
            return onlyStoreId ?? undefined;
        }
        this.logDefaultStoreFallback(source);
        // The default Channel's Store has the Channel's id
        return (await this.channelService.getDefaultChannel(ctx)).id;
    }

    /** Logs the deprecated global-default-store fallback, once per process for each source. */
    private logDefaultStoreFallback(source: 'create' | 'request') {
        if (this.loggedFallbacks.has(source)) {
            return;
        }
        this.loggedFallbacks.add(source);
        const { storeHeaderKey, salesChannelTokenKey } = this.configService.apiOptions;
        const how =
            source === 'create'
                ? 'Pass a store to RequestContextService.create(), or isGlobal: true for work on global data.'
                : `Name the Store in the "${storeHeaderKey}" header, or send a token in the "${salesChannelTokenKey}" header.`;
        Logger.warn(
            `A global context which names no Store was given the default Store, because there are several Stores. ` +
                `This fallback is deprecated and will be removed. ${how} This is logged once.`,
        );
    }

    private logWithoutStore() {
        if (this.loggedWithoutStore) {
            return;
        }
        this.loggedWithoutStore = true;
        Logger.info(
            'A context created without a Store, which is not global, has none when there are several ' +
                'Stores, so its storeId, marketId and salesChannelId throw. Pass a store to ' +
                'RequestContextService.create() for work in one Store. This is logged once.',
        );
    }

    /**
     * The Seller of an Admin API request: the one its Seller header names, which the user must
     * cover, or else the only Seller of a user whose role assignments are all for that Seller. The
     * second needs no query beyond the Seller itself, which is cached: the session has the
     * assignments.
     */
    private async resolveSellerOfRequest(req: Request, user: CachedSessionUser): Promise<Seller | undefined> {
        const sellerId =
            this.getCoveredIdOfHeader(req, user, this.configService.apiOptions.sellerHeaderKey, 'sellerId') ??
            this.getOnlySellerId(user);
        if (sellerId == null) {
            return undefined;
        }
        const seller = await this.channelService.getSellerOfContext(undefined, sellerId);
        if (!seller) {
            throw new EntityNotFoundError('Seller', sellerId);
        }
        return seller;
    }

    /**
     * The Seller of a user whose role assignments are all for one Seller. A user with a global or
     * a Store assignment is not in a Seller context unless the request names the Seller.
     */
    private getOnlySellerId(user: CachedSessionUser): ID | undefined {
        const { globalPermissions, storePermissions, sellerPermissions } = user;
        if (globalPermissions?.length || storePermissions?.length || sellerPermissions?.length !== 1) {
            return undefined;
        }
        return sellerPermissions[0].sellerId;
    }

    /**
     * The scope of a request, and whether it is global:
     *
     * - An Admin API request with a Store header: that Store, checked against the user's role
     *   assignments, and the SalesChannel of the token in the SalesChannel token key, which must be
     *   one of the Store's. Not global.
     * - A request with a token: the SalesChannel of the token and its Store, which the user must
     *   cover. In a Seller context, the Seller must sell in the Store. Not global, except with the
     *   token of the default Channel on the Admin API or a custom route.
     * - A Seller context which names neither: no Store.
     * - A Shop API request without a token: the only SalesChannel of the installation, or an error.
     * - An Admin API request or a custom route without either: global, with the only Store of an
     *   installation with one (the single-Store rule), or with several the default Store (a
     *   deprecated fallback, see getStoreIdOfUnnamedScope()). Not global for a user without
     *   global permissions, and then without a Store when there are several.
     *
     * A context is global only when the session's user, if any, holds global permissions which
     * cover the request. The Store header and the token are checked against the user only on the
     * Admin API (`user`).
     */
    private async resolveRequestScope(
        req: Request,
        apiType: ApiType,
        options: {
            user: CachedSessionUser | undefined;
            sessionUser: CachedSessionUser | undefined;
            seller: Seller | undefined;
            requiredPermissions: Permission[] | undefined;
        },
    ): Promise<ResolvedScope> {
        const { user, sessionUser, seller, requiredPermissions } = options;
        const { storeHeaderKey, salesChannelTokenKey } = this.configService.apiOptions;
        const storeId = user && (await this.getStoreIdOfHeader(req, user, seller));
        if (storeId != null) {
            const scope = await this.requireStoreScope(undefined, storeId);
            const salesChannelToken = this.getQueryOrHeader(req, salesChannelTokenKey);
            if (!salesChannelToken) {
                return { scope, isGlobal: false };
            }
            const ofToken = await this.channelService.getSalesChannelFromToken(undefined, salesChannelToken);
            if (!ofToken || !idsAreEqual(ofToken.salesChannel.storeId, storeId)) {
                throw new UserInputError('error.sales-channel-not-in-store', {
                    header: salesChannelTokenKey,
                    storeHeader: storeHeaderKey,
                    storeId: String(storeId),
                });
            }
            return {
                scope: await this.scopeOfSalesChannel(undefined, scope, ofToken.salesChannel),
                isGlobal: false,
            };
        }
        const mayBeGlobal =
            RequestContext.canBeGlobal(apiType, seller) &&
            (!sessionUser || this.userHasGlobalPermissionForRequest(sessionUser, requiredPermissions));
        const { token, inSalesChannelKey } = this.getSalesChannelToken(req);
        const salesChannel = await this.findToken(undefined, token, inSalesChannelKey);
        if (salesChannel?.storeId != null) {
            const storeScope = await this.requireStoreScope(undefined, salesChannel.storeId);
            const namesDefaultChannel =
                apiType !== 'shop' && this.isDefaultChannelSalesChannel(storeScope, salesChannel);
            if (user && seller) {
                // In a Seller context, the default Channel's token names no Store
                if (namesDefaultChannel) {
                    return { scope: {}, isGlobal: false };
                }
                await this.assertSellerSellsIn(seller.id, salesChannel.storeId);
            } else if (user) {
                this.assertCovers(user, { storeId: salesChannel.storeId });
            }
            return {
                scope: await this.scopeOfSalesChannel(undefined, storeScope, salesChannel),
                isGlobal: namesDefaultChannel && mayBeGlobal,
            };
        }
        if (seller) {
            return { scope: {}, isGlobal: false };
        }
        if (apiType === 'shop') {
            const scope = await this.getOnlySalesChannelScope();
            if (!scope) {
                throw new UserInputError('error.sales-channel-token-required', {
                    header: salesChannelTokenKey,
                });
            }
            return { scope, isGlobal: false };
        }
        const unnamedStoreId = await this.getStoreIdOfUnnamedScope(undefined, mayBeGlobal, 'request');
        return {
            scope: unnamedStoreId != null ? await this.requireStoreScope(undefined, unnamedStoreId) : {},
            isGlobal: mayBeGlobal,
        };
    }

    /**
     * The Store which the request names in the Store header, once checked: a Store the user
     * covers, or in a Seller context a Store in which the Seller has an `APPROVED` Listing. A
     * Store which fails the check fails with a `ForbiddenError`.
     */
    private async getStoreIdOfHeader(
        req: Request,
        user: CachedSessionUser,
        seller: Seller | undefined,
    ): Promise<ID | undefined> {
        const storeHeaderKey = this.configService.apiOptions.storeHeaderKey;
        if (!seller) {
            return this.getCoveredIdOfHeader(req, user, storeHeaderKey, 'storeId');
        }
        const storeId = this.getIdOfHeader(req, storeHeaderKey);
        if (storeId != null) {
            await this.assertSellerSellsIn(seller.id, storeId);
        }
        return storeId;
    }

    /**
     * A Seller context reaches the Stores in which the Seller sells: those of its approved
     * Listings. Its reads there are still only the Seller's own rows.
     */
    private async assertSellerSellsIn(sellerId: ID, storeId: ID): Promise<void> {
        if (!(await this.channelService.sellerSellsInStore(undefined, sellerId, storeId))) {
            throw new ForbiddenError();
        }
    }

    /**
     * The id which the request names in the given header or query parameter, once checked against
     * the user's role assignments, or undefined when it names none. An id which the user does not
     * cover, or which is not a valid id, fails with a `ForbiddenError`, so the response does not
     * tell whether the Store or Seller exists.
     */
    private getCoveredIdOfHeader(
        req: Request,
        user: CachedSessionUser,
        key: string | undefined,
        kind: 'storeId' | 'sellerId',
    ): ID | undefined {
        const id = this.getIdOfHeader(req, key);
        if (id != null) {
            this.assertCovers(user, kind === 'storeId' ? { storeId: id } : { sellerId: id });
        }
        return id;
    }

    /**
     * The id in the given header or query parameter, or undefined when the request sends none. A
     * value which is not a valid id fails with a `ForbiddenError`.
     */
    private getIdOfHeader(req: Request, key: string | undefined): ID | undefined {
        const value = this.getQueryOrHeader(req, key);
        if (!value) {
            return undefined;
        }
        const id = this.decodeId(value);
        if (id == null) {
            throw new ForbiddenError();
        }
        return id;
    }

    private assertCovers(user: CachedSessionUser, target: PermissionTarget) {
        if (!holdsSomePermissionFor(user, target)) {
            throw new ForbiddenError();
        }
    }

    /**
     * True if the active user holds global permissions covering the request's required permissions.
     * Used so an Admin API request which names no Store is only global when the user actually acts
     * under a global grant, never under a role assignment in one Store.
     */
    private userHasGlobalPermissionForRequest(
        user: CachedSessionUser,
        requiredPermissions?: Permission[],
    ): boolean {
        if (!user.globalPermissions?.length) {
            return false;
        }
        if (!requiredPermissions?.length || requiredPermissions.includes(Permission.Public)) {
            return true;
        }
        return holdsAnyPermission(
            user,
            requiredPermissions,
            'global',
            this.configService.authOptions?.customPermissions ?? [],
        );
    }

    /**
     * An id of the API, as the entity id strategy encodes it, or undefined if it is not one: it
     * must also be a valid primary key, so that the lookup of the id cannot fail in the database.
     */
    private decodeId(value: string): ID | undefined {
        const strategy = this.configService.entityOptions?.entityIdStrategy;
        let id: ID;
        try {
            id = strategy ? strategy.decodeId(value) : value;
        } catch {
            return undefined;
        }
        return isValidPrimaryKey(id, strategy?.primaryKeyType ?? 'increment') ? id : undefined;
    }

    private getQueryOrHeader(
        req: Request<any, any, any, { [key: string]: any }>,
        key: string | undefined,
    ): string | undefined {
        if (!key) {
            return undefined;
        }
        // An array (a repeated query parameter) or an empty value does not hide the header
        return [req?.query?.[key], req?.headers?.[key]].find(
            (candidate): candidate is string => typeof candidate === 'string' && !!candidate,
        );
    }

    /**
     * The token of the request's SalesChannel: in the SalesChannel token header or query
     * parameter, or else in the deprecated Channel token one, whose tokens are those of the
     * Channels' SalesChannels. Each is read from the query first, then from the header.
     */
    private getSalesChannelToken(req: Request<any, any, any, { [key: string]: any }>): {
        token: string;
        inSalesChannelKey: boolean;
    } {
        const { salesChannelTokenKey, channelTokenKey } = this.configService.apiOptions;
        for (const key of [salesChannelTokenKey, channelTokenKey]) {
            const value = this.getQueryOrHeader(req, key);
            if (value) {
                return { token: value, inSalesChannelKey: key === salesChannelTokenKey };
            }
        }
        return { token: '', inSalesChannelKey: false };
    }

    private getMarketCode(req: Request<any, any, any, { [key: string]: any }>): string | undefined {
        const key = this.configService.apiOptions.marketCodeKey;
        const value = req?.query?.[key] ?? req?.headers?.[key];
        return typeof value === 'string' && value ? value : undefined;
    }

    private getLanguageCode(req: Request, scope: RequestContextScope): LanguageCode | undefined {
        const queryLanguageCode = req.query?.languageCode as string | undefined;
        // We use a format check rather than an enum check to allow for custom/extended
        // language codes while still blocking any SQL injection payloads.
        const isValidFormat = queryLanguageCode && /^[a-zA-Z0-9_-]+$/.test(queryLanguageCode);
        return (
            (isValidFormat ? (queryLanguageCode as LanguageCode) : undefined) ??
            scope.market?.defaultLanguageCode ??
            scope.store?.defaultLanguageCode ??
            this.configService.defaultLanguageCode
        );
    }

    private getAcceptedLanguageCodes(req: Request | undefined): LanguageCode[] {
        return parseAcceptLanguage(req?.headers?.['accept-language']);
    }

    /**
     * Since v4.0 the currency of a request is its Market's. The v3 `currencyCode` query parameter
     * is accepted when it names that currency, so that a storefront which always sends it keeps
     * working. Any other value is rejected rather than ignored: the storefront would otherwise show
     * prices in a currency it did not ask for.
     */
    private checkRequestedCurrency(req: Request, market: Market | undefined) {
        const requested = req.query?.currencyCode;
        if (requested && requested !== market?.currencyCode) {
            throw new UserInputError('error.currency-not-in-market', {
                currencyCode: String(requested),
                marketCurrencyCode: market?.currencyCode ?? '',
                header: this.configService.apiOptions.marketCodeKey,
            });
        }
    }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True if the id is a valid primary key of the given type: a positive integer for an
 * auto-increment key, and a UUID for a uuid key.
 */
function isValidPrimaryKey(id: ID, primaryKeyType: string): boolean {
    if (primaryKeyType === 'uuid') {
        return typeof id === 'string' && UUID_PATTERN.test(id);
    }
    const numeric = typeof id === 'number' ? id : /^\d+$/.test(id) ? Number(id) : NaN;
    return Number.isSafeInteger(numeric) && 0 < numeric;
}
