import { Injectable } from '@nestjs/common';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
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
 * @description
 * Creates new {@link RequestContext} instances.
 *
 * @docsCategory request
 */
@Injectable()
export class RequestContextService {
    /** The deprecated default-Channel fallbacks which have been logged, so each is logged once. */
    private loggedFallbacks = new Set<'create' | 'request'>();
    private loggedGlobalWithoutStore = false;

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
     * With a `channelOrToken`, the context is scoped to the Store, Market and SalesChannel which
     * mirror that Channel. A token may also be that of another SalesChannel of the Store, as in a
     * request: the context then has that SalesChannel and its default Market. As for a Channel
     * token before v4.0, a token which names neither gives the default Channel while it is the
     * only one, and otherwise throws a ChannelNotFoundError.
     *
     * Without a `channelOrToken`, the context is global. When the installation has a single Store,
     * a global context also has that Store, its Market and its SalesChannel (the single-Store
     * rule), so code written for one Store needs no Channel here.
     *
     * When the installation has several Stores, a context created without a Channel still falls
     * back to the default Channel and its Store. This fallback is deprecated, and is logged once:
     * pass the Channel of the Store the work is for, or pass `isGlobal: true` for work on global
     * data. A context created with `isGlobal: true` has no Store, Market or SalesChannel when there
     * are several Stores, so `ctx.storeId` throws, and its language defaults to the
     * `defaultLanguageCode` of the config. So adding a second Store changes such a context: code
     * which read its `storeId` with one Store throws once there are two. The first such context is
     * logged, once.
     *
     * While Channel still exists, a global context is in the default Channel, so `isGlobal: true`
     * with any other Channel throws. `isGlobal: true` with the default Channel itself gives a
     * global context with the default Channel's Store, whatever the number of Stores: it names that
     * Store, which is also the Store the single-Store rule and the default Channel's global scope
     * both give.
     *
     * With a `seller`, the context is a Seller context for that Seller, see
     * {@link RequestContext.seller}. It is never global. It has the Store of its `channelOrToken`,
     * if any, and otherwise no Store when there are several Stores, as an Admin API request of a
     * Seller without a Store header.
     *
     * The context is in the currency of its Market: the Store's default Market, or the default
     * Market of the SalesChannel which the token names. Pass `currencyCode` for a Market of the
     * Store in that currency, as {@link RequestContextService.forCurrency} chooses it. It throws
     * when the Store has no Market in that currency. A global context without a Store has no
     * Market, and takes `currencyCode` as given. Pass `marketCode` for the Market of the Store with
     * that code instead. It throws when the Store has no such Market, or when `currencyCode` is
     * given too and is not the currency of that Market. A context without a Store, such as a
     * global admin context of an install with several Stores, has no Markets, so `marketCode`
     * throws there too.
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
        channelOrToken?: Channel | string;
        languageCode?: LanguageCode;
        currencyCode?: CurrencyCode;
        user?: User;
        activeOrderId?: ID;
        /**
         * @description
         * Creates a global context with no fallback to the default Channel's Store. With
         * several Stores, the context then has no Store, unless channelOrToken names the
         * default Channel. Since 4.0.0.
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
         * transaction, so it finds a Channel which was created in that transaction, and its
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
        const {
            req,
            apiType,
            channelOrToken,
            languageCode,
            currencyCode,
            user,
            activeOrderId,
            seller,
            marketCode,
        } = config;
        const explicitlyGlobal = !seller && apiType !== 'shop' && (config.isGlobal ?? false);
        let channel: Channel;
        let salesChannelOfToken: SalesChannel | undefined;
        if (channelOrToken instanceof Channel) {
            channel = channelOrToken;
        } else if (typeof channelOrToken === 'string') {
            ({ channel, salesChannel: salesChannelOfToken } = await this.findToken(
                config.ctx,
                channelOrToken,
                false,
            ));
        } else {
            channel = await this.channelService.getDefaultChannel(config.ctx);
        }
        const namesStore = !!channelOrToken;
        RequestContext.assertGlobalInDefaultChannel(explicitlyGlobal, channel);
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
        const mirror = await this.resolveScope(
            channel,
            namesStore,
            explicitlyGlobal,
            'create',
            config.ctx,
            !!seller,
        );
        const scope = salesChannelOfToken
            ? await this.scopeOfSalesChannel(config.ctx, mirror, salesChannelOfToken)
            : mirror;
        const ctx = new RequestContext({
            req,
            apiType,
            channel,
            ...scope,
            seller,
            // Otherwise derived from the Channel: the default Channel stands for the global scope
            isGlobal: this.resolveIsGlobal({
                apiType,
                seller,
                explicitIsGlobal: config.isGlobal,
                user: session?.user,
            }),
            languageCode:
                languageCode ??
                (explicitlyGlobal && !scope.store ? this.configService.defaultLanguageCode : undefined),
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
        return ctx.copy(ctx.channel, scope, { keepCurrencyAndLanguage: keepLanguage }) as T;
    }

    /**
     * @description
     * Creates a new RequestContext based on an Express request object. This is used internally
     * in the API layer by the AuthGuard, and creates the RequestContext which is then passed
     * to all resolvers & controllers.
     *
     * An Admin API request of an active user may name its Store in the Store header
     * (`apiOptions.storeHeaderKey`) and its Seller in the Seller header
     * (`apiOptions.sellerHeaderKey`), each by id. The user must hold a role assignment which covers
     * what the header names: a global assignment, or one in that Store or for that Seller.
     * Otherwise the request fails with a `ForbiddenError`. A user whose only role assignments are
     * for one Seller is in that Seller's context without the header. A request without a Store
     * header may still name its Store with the deprecated Channel token, as before v4.0.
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
        const ofToken = await this.resolveChannelOfRequest(req, scopeUser, seller);
        const { channel } = ofToken;
        const mirror = await this.resolveScope(
            channel,
            ofToken.namesStore,
            false,
            'request',
            undefined,
            !!seller,
        );
        // A copy: the mirror is the cached object
        const scope: RequestContextScope = {
            ...mirror,
            salesChannel:
                ofToken.salesChannel ?? (await this.resolveSalesChannelWithoutToken(apiType, mirror)),
        };
        scope.market = await this.resolveMarket(req, apiType, scope);

        const hasOwnerPermission = !!requiredPermissions && requiredPermissions.includes(Permission.Owner);
        const languageCode = this.getLanguageCode(req, channel, scope);
        this.checkRequestedCurrency(req, scope.market);
        const translationFn = (req as any).t;
        const options: ConstructorParameters<typeof RequestContext>[0] = {
            req,
            apiType,
            channel,
            ...scope,
            seller,
            isGlobal: this.resolveIsGlobal({
                apiType,
                seller,
                namedByStoreHeader: ofToken.namedByStoreHeader,
                user: session?.user,
                requiredPermissions,
            }),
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
     * of its Channel's id, which the mirror shares. The Market and SalesChannel are those the
     * context was serialized in, or the Store's default ones if they have been deleted since. They come
     * from the same per-process cache as a request's, so this queries the database at most once
     * per Channel and cache period. A global context without a Store gets none. A Store without
     * its Market or SalesChannel throws an error, as in `create()`: the mirror is complete after
     * startup, so a missing row is a data error.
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
        const scopeId = ctx.store?.id ?? ctx.channel?.id;
        // A global or Seller context without a Store (several Stores) stays without one
        if (((ctx.isGlobal || ctx.isSellerContext) && !ctx.store) || scopeId == null) {
            return ctx;
        }
        const mirror = await this.getStoreMirror(ctx.channel, ctx, scopeId);
        const market = await this.findSerialized(ctx, mirror, 'market');
        // A context serialized before v4.0 has no Market, but the currency it was enqueued in
        const currencyCode = ctx.market ? undefined : ctx.currencyCode;
        const scope = {
            ...mirror,
            market: currencyCode
                ? await this.marketForKeptCurrency(ctx, { ...mirror, market }, currencyCode)
                : market,
            salesChannel: await this.findSerialized(ctx, mirror, 'salesChannel'),
        };
        // The full rows, in the language and currency the job was enqueued with
        return ctx.copy(ctx.channel, scope, { keepCurrencyAndLanguage: true }) as T;
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the given Store and to its default Market and
     * SalesChannel (and while {@link Channel} still exists, its mirrored Channel). This is the
     * preferred way in v4 to switch a context to another Store without touching `Channel` or
     * copying internal transaction symbols.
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
     * A global context copied to a non-default Store becomes non-global. A global context without
     * a Store copied to the default Store receives that Store's scope while remaining global. A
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
        const channel = await this.channelService.getChannelOfStore(ctx, storeId);
        if (!channel) {
            throw new EntityNotFoundError('Store', storeId);
        }
        return this.copyForChannel(ctx, channel, {
            keepCurrencyAndLanguage: options?.keepCurrencyAndLanguage,
            withStore: true,
            requireCurrency: true,
        });
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the given Channel and to its Store, Market and
     * SalesChannel. When working with Stores rather than the deprecated {@link Channel} entity,
     * prefer {@link RequestContextService.forStore}.
     *
     * The Store, Market and SalesChannel are loaded through the context's transaction, so a
     * Channel created or changed in it is found. A Channel with an id but no Store, Market or
     * SalesChannel throws an error.
     *
     * While Channel still exists, a global context is in the default Channel, so a copy for
     * another Channel is not global, and gets that Channel's Store, Market and SalesChannel. A
     * copy for the default Channel stays global. A global context without a Store (several
     * Stores) keeps none in it.
     *
     * By default the copy switches to the Channel's default language and currency. Pass
     * `{ keepCurrencyAndLanguage: true }` to keep the context's own, as a seller's Order must keep
     * the buyer's currency.
     *
     * Pass `{ withStore: true }` for work in the Channel's Store, as the search index's
     * IndexerController does for each Channel's rows. The copy then always has the Channel's
     * Store, Market and SalesChannel, also when a global context without a Store is copied to the
     * default Channel. It stays global there.
     *
     * @example
     * ```ts
     * const sellerChannel = await channelService.getChannelFromToken(ctx, sellerChannelToken);
     * const sellerCtx = await requestContextService.forChannel(ctx, sellerChannel, {
     *     keepCurrencyAndLanguage: true,
     * });
     * ```
     *
     * @since 4.0.0
     */
    async forChannel<T extends RequestContext>(
        ctx: T,
        channel: Channel,
        options?: { keepCurrencyAndLanguage?: boolean; withStore?: boolean },
    ): Promise<T> {
        return this.copyForChannel(ctx, channel, options);
    }

    /**
     * forChannel(), and with `requireCurrency` a kept currency must be one of a Market of the
     * Store, as forStore() needs.
     */
    private async copyForChannel<T extends RequestContext>(
        ctx: T,
        channel: Channel,
        options?: { keepCurrencyAndLanguage?: boolean; withStore?: boolean; requireCurrency?: boolean },
    ): Promise<T> {
        // A global context without a Store is in the default Channel, and stays without one there,
        // unless the caller needs the Channel's Store
        const keepsNoStore =
            !options?.withStore &&
            (ctx.isGlobal || ctx.isSellerContext) &&
            !ctx.store &&
            idsAreEqual(channel.id, ctx.channelId);
        const mirror = keepsNoStore ? undefined : await this.getStoreMirror(channel, ctx);
        const currencyCode = ctx.currencyCode;
        const scope =
            mirror && options?.keepCurrencyAndLanguage && currencyCode
                ? {
                      ...mirror,
                      market: await this.marketForKeptCurrency(
                          ctx,
                          mirror,
                          currencyCode,
                          options?.requireCurrency,
                      ),
                  }
                : mirror;
        return ctx.copy(channel, scope, options) as T;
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
        return ctx.copy(ctx.channel, scope, { keepCurrencyAndLanguage: true }) as T;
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
     * Returns a copy of the context, scoped to the Channel the Order belongs to and to its Store
     * and SalesChannel, as {@link RequestContextService.forChannel} does, and to the Market the
     * Order records, as {@link RequestContextService.forOrderMarket} does. It keeps the
     * transaction, user and session of the given context.
     *
     * Every Order is also assigned to the default Channel, so an Administrator working in the
     * default Channel can settle, fulfil, modify or cancel Orders of any Channel. Stock decisions
     * (which StockLocations apply, whether inventory is tracked) must follow the Order's own
     * Channel, not the Channel of whoever triggers the action.
     *
     * The Order's Channel is the Channel of its Store, also for a seller Order, which belongs to the
     * Store of its aggregate Order. For an Order with no Store, it is its non-default Channel: if a
     * plugin has assigned the Order to several, the one with the lowest id is used, so the choice is
     * stable. The default Channel is used when it is the only one. The
     * context itself is returned when it is already in that Channel and Market, or the Order has
     * no Channel and no Market.
     *
     * The Channel is taken from the ChannelService cache, so it is fully loaded (zones, seller,
     * custom fields), just like `ctx.channel` of a normal request.
     *
     * @since 4.0.0
     */
    async forOrder<T extends RequestContext>(ctx: T, orderId: ID): Promise<T> {
        const order = await this.connection.getRepository(ctx, Order).findOne({
            where: { id: orderId },
            relations: { channels: true },
            loadEagerRelations: false,
        });
        if (!order) {
            return ctx;
        }
        return this.forOrderMarket(await this.forOrderChannel(ctx, order), order);
    }

    private async forOrderChannel<T extends RequestContext>(ctx: T, order: Order): Promise<T> {
        if (!order.channels?.length) {
            return ctx;
        }
        // The Channel of the Order's Store. A seller Order belongs to the Store of its aggregate
        // Order, and is also assigned to the Seller's own Channels, which do not decide its scope.
        // TODO(v4-channels P11-2): relies on a Store having the id of its Channel.
        const storeChannel =
            order.storeId != null ? order.channels.find(c => idsAreEqual(c.id, order.storeId)) : undefined;
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        // An Order with no Store: its non-default Channel, or the default Channel
        const nonDefault = order.channels
            .filter(c => !idsAreEqual(c.id, defaultChannel.id))
            .sort((a, b) => compareIdsForLockOrder(a.id, b.id));
        const orderChannel =
            storeChannel ?? nonDefault[0] ?? order.channels.find(c => idsAreEqual(c.id, defaultChannel.id));
        if (!orderChannel || idsAreEqual(orderChannel.id, ctx.channelId)) {
            return ctx;
        }
        const channel = await this.channelService.getChannelFromToken(ctx, orderChannel.token);
        return this.inScopeOf(ctx, await this.forChannel(ctx, channel));
    }

    /**
     * A copy of the context in the Channel, Store, Market and SalesChannel of `scoped`, which keeps
     * the language of the context. The currency is that of the Market.
     */
    private inScopeOf<T extends RequestContext>(ctx: T, scoped: RequestContext): T {
        const scope = { store: scoped.store, market: scoped.market, salesChannel: scoped.salesChannel };
        return ctx.copy(scoped.channel, scope, { keepCurrencyAndLanguage: true }) as T;
    }

    /**
     * The Channel of a token, and the SalesChannel when the token is a SalesChannel's. An empty
     * token gives the default Channel. With a single Channel, getChannelFromToken() gives it for
     * any token. A token sent in the SalesChannel token key which names neither is rejected: it is
     * a mistake, which would otherwise show only once a second Channel exists. The deprecated
     * Channel token key and create() keep the fallback, which existing clients rely on: the
     * Dashboard, for one, recovers through it when its active Channel was deleted.
     */
    private async findToken(
        ctx: RequestContext | undefined,
        token: string,
        strict: boolean,
    ): Promise<{ channel: Channel; salesChannel?: SalesChannel }> {
        const ofToken = await this.channelService.getSalesChannelFromToken(ctx, token);
        if (ofToken) {
            return ofToken;
        }
        const channel = ctx
            ? await this.channelService.getChannelFromToken(ctx, token)
            : await this.channelService.getChannelFromToken(token);
        if (strict && token && channel.token !== token) {
            throw new ChannelNotFoundError(token);
        }
        return { channel };
    }

    /**
     * The scope of a context created for the given SalesChannel of the Store: the SalesChannel,
     * and its default Market, as a request without a Market header gets.
     */
    private async scopeOfSalesChannel(
        ctx: RequestContext | undefined,
        mirror: RequestContextScope,
        salesChannel: SalesChannel,
    ): Promise<RequestContextScope> {
        if (!mirror.store) {
            return mirror;
        }
        const markets = await this.channelService.getStoreMarkets(ctx, mirror.store.id);
        const market = markets.find(m => idsAreEqual(m.id, salesChannel.defaultMarketId)) ?? mirror.market;
        return { ...mirror, salesChannel, market };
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
     * A context in another Store, such as an Administrator's in the default Channel acting on an
     * Order of another Channel, is first scoped to the Order's Store, as
     * {@link RequestContextService.forChannel} does.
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
        let storeCtx = ctx;
        if (storeId != null && !idsAreEqual(ctx.store?.id, storeId)) {
            // TODO(v4-channels P11-2): the Store's Channel has the Store's id; scope to the Store itself once Channel goes.
            const channel = await this.channelService.getChannelOfStore(ctx, storeId);
            if (channel) {
                storeCtx = await this.forChannel(ctx, channel, { withStore: true });
            }
        }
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
        return ctx.copy(storeCtx.channel, scope, { keepCurrencyAndLanguage: true }) as T;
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
     * The SalesChannel of a request which names none by its token: the Store's default
     * SalesChannel, which a Shop API request may use only when it is the Store's only one. Several
     * SalesChannels could each have their own Markets and assortment, so the request must say
     * which. Admin API requests and custom routes (REST controllers) keep the default one: custom
     * routes include webhooks of payment and other providers, which cannot send the header.
     */
    private async resolveSalesChannelWithoutToken(
        apiType: ApiType,
        scope: RequestContextScope,
    ): Promise<RequestContextScope['salesChannel']> {
        const { store } = scope;
        if (apiType !== 'shop' || !store) {
            return scope.salesChannel;
        }
        // TODO(v4-channels P11-2): count the SalesChannels of the installation once a request without a token no longer falls back to the default Channel's Store.
        const salesChannels = await this.channelService.getStoreSalesChannels(undefined, store.id);
        if (1 < salesChannels.length) {
            throw new UserInputError('error.sales-channel-token-required', {
                storeCode: store.code,
                header: this.configService.apiOptions.salesChannelTokenKey,
            });
        }
        return scope.salesChannel;
    }

    /**
     * The mirror of a Channel which is in the database, by default the one with the Channel's id.
     * A Channel with an id but no full mirror is a data error, which a fallback would hide.
     */
    private async getStoreMirror(
        channel: Channel,
        ctx?: RequestContext,
        id: ID | undefined = channel.id,
    ): Promise<RequestContextScope> {
        if (id == null) {
            return {};
        }
        const scope = await this.channelService.getStoreMirror(ctx, id);
        if (!scope.store || !scope.market || !scope.salesChannel) {
            throw new InternalServerError('error.store-mirror-not-found', {
                channelCode: channel.code,
                channelId: String(id),
            });
        }
        return scope;
    }

    /**
     * The Store, Market and SalesChannel of a new context: those which mirror its Channel.
     *
     * A Seller context which names no Store has none, also with a single Store. Any other context
     * which names no Store is global. With a single Store, it gets that Store (the single-Store
     * rule); while Channel still exists, that Store is the default Channel's. With several Stores,
     * a context created as global has no Store. Any other
     * context which names no Store falls back to the default Channel's Store: a deprecated path,
     * logged once.
     */
    private async resolveScope(
        channel: Channel,
        namesStore: boolean,
        explicitlyGlobal: boolean,
        source: 'create' | 'request',
        ctx?: RequestContext,
        isSellerContext = false,
    ): Promise<RequestContextScope> {
        if (!namesStore) {
            // A Seller context has a Store only when it names one: the single-Store rule would give
            // it the Store's records, such as its Orders, which are not the Seller's
            if (isSellerContext) {
                return {};
            }
            const storeCount = await this.channelService.getStoreCount(ctx);
            if (1 < storeCount) {
                if (explicitlyGlobal) {
                    this.logGlobalWithoutStore();
                    return {};
                }
                this.logDefaultChannelFallback(source);
            }
        }
        return this.getStoreMirror(channel, ctx);
    }

    private logGlobalWithoutStore() {
        if (this.loggedGlobalWithoutStore) {
            return;
        }
        this.loggedGlobalWithoutStore = true;
        Logger.info(
            'A context created with isGlobal: true has no Store, because there are several Stores, so its ' +
                'storeId, marketId and salesChannelId throw. With a single Store it had that Store. Pass a ' +
                'channelOrToken for work in one Store. This is logged once.',
        );
    }

    private logDefaultChannelFallback(source: 'create' | 'request') {
        if (this.loggedFallbacks.has(source)) {
            return;
        }
        this.loggedFallbacks.add(source);
        const header = this.configService.apiOptions.salesChannelTokenKey;
        const how =
            source === 'create'
                ? 'Pass a channelOrToken to RequestContextService.create(), or isGlobal: true for work on global data.'
                : `Name the Store in the "${header}" header of the request.`;
        Logger.warn(
            `A context which names no Store was given the default Channel's Store, because there are several Stores. ` +
                `This fallback is deprecated and will be removed. ${how} This is logged once.`,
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
     * The Channel of a request, and the SalesChannel its token names, if any. On the Admin API a
     * Store header, checked against the user's role assignments, names the Store and so its
     * Channel. A SalesChannel token sent with it must name a SalesChannel of that Store, and the
     * deprecated Channel token is then not read. Without a Store header the token decides, as
     * before.
     *
     * In a Seller context the Store must be one in which the Seller sells, with an `APPROVED`
     * Listing, whether the user is a global admin or the Seller's: the Store header, and a token
     * which names a Store. The default Channel's token names no Store there. Only these requests
     * look the Listings up.
     */
    private async resolveChannelOfRequest(
        req: Request,
        user: CachedSessionUser | undefined,
        seller: Seller | undefined,
    ): Promise<{
        channel: Channel;
        salesChannel?: SalesChannel;
        namesStore: boolean;
        namedByStoreHeader?: boolean;
    }> {
        const { storeHeaderKey, salesChannelTokenKey } = this.configService.apiOptions;
        const storeId = user && (await this.getStoreIdOfHeader(req, user, seller));
        if (storeId != null) {
            const channel = await this.channelService.getChannelOfStore(undefined, storeId);
            if (!channel) {
                throw new EntityNotFoundError('Store', storeId);
            }
            const salesChannelToken = this.getQueryOrHeader(req, salesChannelTokenKey);
            if (!salesChannelToken) {
                return { channel, namesStore: true, namedByStoreHeader: true };
            }
            const ofSalesChannelToken = await this.channelService.getSalesChannelFromToken(
                undefined,
                salesChannelToken,
            );
            if (!ofSalesChannelToken || !idsAreEqual(ofSalesChannelToken.salesChannel.storeId, channel.id)) {
                throw new UserInputError('error.sales-channel-not-in-store', {
                    header: salesChannelTokenKey,
                    storeHeader: storeHeaderKey,
                    storeId: String(storeId),
                });
            }
            return {
                channel,
                salesChannel: ofSalesChannelToken.salesChannel,
                namesStore: true,
                namedByStoreHeader: true,
            };
        }
        const { token, inSalesChannelKey } = this.getSalesChannelToken(req);
        const ofToken = await this.findToken(undefined, token, inSalesChannelKey);
        if (!token || !user) {
            return { ...ofToken, namesStore: !!token };
        }
        if (!seller) {
            // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
            this.assertCovers(user, { storeId: ofToken.channel.id });
            return { ...ofToken, namesStore: true };
        }
        const defaultChannel = await this.channelService.getDefaultChannel();
        if (idsAreEqual(ofToken.channel.id, defaultChannel.id)) {
            return { channel: ofToken.channel, namesStore: false };
        }
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        await this.assertSellerSellsIn(seller.id, ofToken.channel.id);
        return { ...ofToken, namesStore: true };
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
     * Resolves the `isGlobal` option passed to `new RequestContext(...)` for both `create()` and
     * `fromRequest()`. Returns `false` whenever the context cannot be global: Shop API requests,
     * Seller contexts, Admin requests explicitly naming a Store via `storeHeaderKey`, or an active
     * user without global permissions covering the request. Returns `true` only when `create()`
     * received `isGlobal: true` explicitly; returns `undefined` otherwise so `RequestContext`
     * derives global status from whether the Channel is the default Channel.
     */
    private resolveIsGlobal(options: {
        apiType: ApiType;
        seller?: Seller;
        explicitIsGlobal?: boolean;
        namedByStoreHeader?: boolean;
        user?: CachedSessionUser;
        requiredPermissions?: Permission[];
    }): boolean | undefined {
        const { apiType, seller, explicitIsGlobal, namedByStoreHeader, user, requiredPermissions } = options;
        if (apiType === 'shop' || seller || namedByStoreHeader) {
            return false;
        }
        if (explicitIsGlobal !== undefined) {
            return explicitIsGlobal;
        }
        if (user && !this.userHasGlobalPermissionForRequest(user, requiredPermissions)) {
            return false;
        }
        return undefined;
    }

    /**
     * True if the active user holds global permissions covering the request's required permissions.
     * Used so an Admin API request to the default Channel is only global when the user actually
     * acts under a global grant, never under a Store-1-only role assignment.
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

    private getLanguageCode(
        req: Request,
        channel: Channel,
        scope: RequestContextScope,
    ): LanguageCode | undefined {
        const queryLanguageCode = req.query?.languageCode as string | undefined;
        // We use a format check rather than an enum check to allow for custom/extended
        // language codes while still blocking any SQL injection payloads.
        const isValidFormat = queryLanguageCode && /^[a-zA-Z0-9_-]+$/.test(queryLanguageCode);
        return (
            (isValidFormat ? (queryLanguageCode as LanguageCode) : undefined) ??
            scope.market?.defaultLanguageCode ??
            scope.store?.defaultLanguageCode ??
            // While Channel still exists, a Channel without a mirrored Store keeps its own default
            channel.defaultLanguageCode ??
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
