import { Injectable } from '@nestjs/common';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { Request } from 'express';
import { GraphQLResolveInfo } from 'graphql';
import ms from 'ms';

import { ApiType, getApiType } from '../../../api/common/get-api-type';
import {
    RequestContext,
    RequestContextScope,
    SerializedRequestContext,
} from '../../../api/common/request-context';
import {
    ChannelNotFoundError,
    EntityNotFoundError,
    ForbiddenError,
    InternalServerError,
    UserInputError,
} from '../../../common/error/errors';
import { parseAcceptLanguage } from '../../../common/parse-accept-language';
import { holdsSomePermissionFor, PermissionTarget } from '../../../common/permission-coverage';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing, ListingStatus } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { User } from '../../../entity/user/user.entity';
import { StoreService } from '../../services/store.service';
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
    private loggedGlobalWithoutStore = false;

    /** @internal */
    constructor(
        private storeService: StoreService,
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
     * Without a `store` or `channelOrToken`, the context is global. When the installation has a
     * single Store, a global context also has that Store, its default Market and its default
     * SalesChannel (the single-Store rule). Once there are several Stores, a global context has
     * no Store, Market or SalesChannel, so `ctx.storeId` throws a clear error (no silent fallback).
     *
     * With a `seller`, the context is a Seller context for that Seller. It is never global.
     *
     * @since 1.5.0
     */
    async create(config: {
        req?: Request;
        apiType: ApiType;
        /**
         * @description
         * The Store (or Store id) to scope this context to. Since 4.0.0.
         */
        store?: Store | ID;
        /**
         * @description
         * The Market (or Market id) to scope this context to. Since 4.0.0.
         */
        market?: Market | ID;
        /**
         * @description
         * The SalesChannel (or SalesChannel id) to scope this context to. Since 4.0.0.
         */
        salesChannel?: SalesChannel | ID;
        /**
         * @description
         * A Store or a SalesChannel token string to scope this context to.
         */
        channelOrToken?: Store | string;
        languageCode?: LanguageCode;
        currencyCode?: CurrencyCode;
        user?: User;
        activeOrderId?: ID;
        /**
         * @description
         * Explicitly creates a global context. With several Stores, the context has no Store
         * unless one is also provided. Since 4.0.0.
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
         * The context of the caller, so that Stores created or changed in the caller's transaction
         * are read through that transaction. Since 4.0.0.
         */
        ctx?: RequestContext;
    }): Promise<RequestContext> {
        const {
            req,
            apiType,
            store,
            market,
            salesChannel,
            channelOrToken,
            languageCode,
            currencyCode,
            user,
            activeOrderId,
            seller,
        } = config;
        const namesStore = store != null || (channelOrToken != null && channelOrToken !== '');
        const isGlobal = !seller && (config.isGlobal ?? !namesStore);

        let scope: RequestContextScope = {};
        if (store != null) {
            const storeId = store instanceof Store ? store.id : store;
            scope = await this.requireStoreScope(storeId, config.ctx);
        } else if (channelOrToken instanceof Store) {
            scope = await this.requireStoreScope(channelOrToken.id, config.ctx);
        } else if (typeof channelOrToken === 'string' && channelOrToken !== '') {
            const ofToken = await this.storeService.getSalesChannelFromToken(config.ctx, channelOrToken);
            if (!ofToken) {
                throw new ChannelNotFoundError(channelOrToken);
            }
            const storeScope = await this.requireStoreScope(ofToken.store.id, config.ctx);
            scope = await this.scopeOfSalesChannel(config.ctx, storeScope, ofToken.salesChannel);
        } else if (!seller) {
            // Single-Store rule: with exactly one Store, a global context resolves to it.
            // With several Stores, a global context has no Store (no silent fallback).
            const onlyStore = await this.storeService.getOnlyStore(config.ctx);
            if (onlyStore) {
                scope = await this.requireStoreScope(onlyStore.id, config.ctx);
            } else if ((await this.storeService.getStoreCount(config.ctx)) > 1) {
                this.logGlobalWithoutStore();
            }
        }

        if (salesChannel != null && scope.store) {
            const sc =
                salesChannel instanceof SalesChannel
                    ? salesChannel
                    : (await this.storeService.getStoreSalesChannels(config.ctx, scope.store.id)).find(s =>
                          idsAreEqual(s.id, salesChannel),
                      );
            if (!sc) {
                throw new EntityNotFoundError('SalesChannel', salesChannel as ID);
            }
            if (sc.storeId != null && !idsAreEqual(sc.storeId, scope.store.id)) {
                throw new UserInputError('error.sales-channel-not-in-store', {
                    header: this.configService.apiOptions.salesChannelTokenKey,
                    storeHeader: this.configService.apiOptions.storeHeaderKey,
                    storeId: String(scope.store.id),
                });
            }
            scope = await this.scopeOfSalesChannel(config.ctx, scope, sc);
        }
        if (market != null && scope.store) {
            const resolvedMarket =
                market instanceof Market
                    ? market
                    : (await this.storeService.getStoreMarkets(config.ctx, scope.store.id)).find(m =>
                          idsAreEqual(m.id, market),
                      );
            if (!resolvedMarket) {
                throw new EntityNotFoundError('Market', market as ID);
            }
            if (resolvedMarket.storeId != null && !idsAreEqual(resolvedMarket.storeId, scope.store.id)) {
                throw new UserInputError('error.market-not-in-store', {
                    marketId: String(resolvedMarket.id),
                    storeCode: scope.store.code,
                });
            }
            scope = { ...scope, market: resolvedMarket };
        }

        let session: CachedSession | undefined;
        if (user) {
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

        const ctx = new RequestContext({
            req,
            apiType,
            ...scope,
            seller,
            isGlobal,
            languageCode: languageCode ?? (!scope.store ? this.configService.defaultLanguageCode : undefined),
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            currencyCode: scope.market ? undefined : currencyCode,
            session,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
        return currencyCode && ctx.market ? this.forCurrency(ctx, currencyCode) : ctx;
    }

    /**
     * @description
     * Creates a new RequestContext based on an Express request object. This is used internally
     * in the API layer by the AuthGuard, and creates the RequestContext which is then passed
     * to all resolvers & controllers.
     *
     * An Admin API request of an active user may name its Store in the Store header
     * (`apiOptions.storeHeaderKey`) and its Seller in the Seller header
     * (`apiOptions.sellerHeaderKey`), each by id. A request may also name its SalesChannel with
     * `apiOptions.salesChannelTokenKey` or the deprecated `apiOptions.channelTokenKey`
     * (`vendure-token`) alias.
     */
    async fromRequest(
        req: Request,
        info?: GraphQLResolveInfo,
        requiredPermissions?: Permission[],
        session?: CachedSession,
    ): Promise<RequestContext> {
        const apiType = getApiType(info);
        const isPublicOnly =
            requiredPermissions?.length === 1 && requiredPermissions[0] === Permission.Public;
        const scopeUser = apiType === 'admin' && !isPublicOnly ? session?.user : undefined;
        const seller = scopeUser && (await this.resolveSellerOfRequest(req, scopeUser));
        const { scope, isGlobal } = await this.resolveRequestScope(req, apiType, scopeUser, seller);
        scope.market = await this.resolveMarket(req, apiType, scope);

        const hasOwnerPermission = !!requiredPermissions && requiredPermissions.includes(Permission.Owner);
        const languageCode = this.getLanguageCode(req, scope);
        this.checkRequestedCurrency(req, scope.market);
        const translationFn = (req as any).t;
        const options: ConstructorParameters<typeof RequestContext>[0] = {
            req,
            apiType,
            ...scope,
            seller,
            isGlobal,
            languageCode,
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            session,
            isAuthorized: false,
            authorizedAsOwnerOnly: false,
            translationFn,
        };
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
     * for example in a job queue worker. Loads the full Store, Market and SalesChannel rows with
     * their custom fields, zones and pool.
     *
     * @since 4.0.0
     */
    async deserialize<T extends RequestContext = RequestContext>(
        serialized: SerializedRequestContext,
        contextType: { deserialize(serialized: SerializedRequestContext): T } = RequestContext as any,
    ): Promise<T> {
        const ctx = contextType.deserialize(serialized);
        const storeId = ctx.store?.id;
        if (storeId == null) {
            return ctx;
        }
        const baseScope = await this.requireStoreScope(storeId, ctx);
        const market = await this.findSerialized(ctx, baseScope, 'market');
        const currencyCode = ctx.market ? undefined : ctx.currencyCode;
        const scope: RequestContextScope = {
            ...baseScope,
            market: currencyCode
                ? await this.marketForKeptCurrency(ctx, { ...baseScope, market }, currencyCode)
                : market,
            salesChannel: await this.findSerialized(ctx, baseScope, 'salesChannel'),
        };
        return ctx.copy(scope, { keepCurrencyAndLanguage: true, isGlobal: ctx.isGlobal }) as T;
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the given Store (and its default Market and
     * SalesChannel). Loads the rows through the context's transaction.
     *
     * @since 4.0.0
     */
    async forStore<T extends RequestContext>(
        ctx: T,
        storeOrId: Store | ID,
        options?: { keepCurrencyAndLanguage?: boolean; isGlobal?: boolean },
    ): Promise<T> {
        const storeId = storeOrId instanceof Store ? storeOrId.id : storeOrId;
        const baseScope = await this.requireStoreScope(storeId, ctx);
        const currencyCode = ctx.currencyCode;
        const scope =
            options?.keepCurrencyAndLanguage && currencyCode
                ? { ...baseScope, market: await this.marketForKeptCurrency(ctx, baseScope, currencyCode) }
                : baseScope;
        return ctx.copy(scope, options) as T;
    }

    /**
     * @description
     * Returns a copy of the context in a Market of its Store whose currency is the given one, or
     * the context itself if its Market has that currency.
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
        return ctx.copy(scope, { keepCurrencyAndLanguage: true, isGlobal: ctx.isGlobal }) as T;
    }

    private async findMarketInCurrency(
        ctx: RequestContext | undefined,
        store: Store,
        currencyCode: CurrencyCode,
        preferred?: Market,
    ): Promise<Market | undefined> {
        if (preferred?.currencyCode === currencyCode) {
            return preferred;
        }
        const inCurrency = (await this.storeService.getStoreMarkets(ctx, store.id))
            .filter(m => m.currencyCode === currencyCode)
            .sort((a, b) => compareIdsForLockOrder(a.id, b.id));
        return inCurrency.find(m => idsAreEqual(m.id, store.defaultMarketId)) ?? inCurrency[0];
    }

    private async marketForKeptCurrency(
        ctx: RequestContext,
        scope: RequestContextScope,
        currencyCode: CurrencyCode,
    ): Promise<Market | undefined> {
        if (!scope.store || scope.market?.currencyCode === currencyCode) {
            return scope.market;
        }
        const market = await this.findMarketInCurrency(ctx, scope.store, currencyCode);
        if (market || !scope.market) {
            return market ?? scope.market;
        }
        return new Market({ ...scope.market, currencyCode });
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the Store, Market and SalesChannel the Order
     * records. Keeps the transaction, user and session of the given context.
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
     * @description
     * Returns a copy of the context in the Store, Market and SalesChannel the Order records, so
     * that its prices, currency, promotions, shipping and taxes are those of the Order's Market.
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
            storeCtx = await this.forStore(ctx, storeId);
        }
        const market =
            marketId == null
                ? storeCtx.market
                : storeCtx.store &&
                  (await this.storeService.getStoreMarkets(ctx, storeCtx.store.id)).find(m =>
                      idsAreEqual(m.id, marketId),
                  );
        if (marketId != null && !market) {
            throw new InternalServerError('error.entity-with-id-not-found', {
                entityName: 'Market',
                id: marketId,
            });
        }
        const salesChannel =
            salesChannelId == null ||
            idsAreEqual(storeCtx.salesChannel?.id, salesChannelId) ||
            !storeCtx.store
                ? storeCtx.salesChannel
                : ((await this.connection.getRepository(ctx, SalesChannel).findOne({
                      where: { id: salesChannelId, storeId: storeCtx.store.id },
                  })) ?? storeCtx.salesChannel);
        const scope = { store: storeCtx.store, market, salesChannel };
        return storeCtx.copy(scope, { keepCurrencyAndLanguage: true, isGlobal: storeCtx.isGlobal }) as T;
    }

    private async scopeOfSalesChannel(
        ctx: RequestContext | undefined,
        storeScope: RequestContextScope,
        salesChannel: SalesChannel,
    ): Promise<RequestContextScope> {
        if (!storeScope.store) {
            return storeScope;
        }
        const markets = await this.storeService.getStoreMarkets(ctx, storeScope.store.id);
        const market = markets.find(m => idsAreEqual(m.id, salesChannel.defaultMarketId)) ?? storeScope.market;
        return { ...storeScope, salesChannel, market };
    }

    private async resolveMarket(
        req: Request,
        apiType: ApiType,
        scope: RequestContextScope,
    ): Promise<Market | undefined> {
        const { store, salesChannel } = scope;
        if (!store) {
            return scope.market;
        }
        const storeMarkets = await this.storeService.getStoreMarkets(undefined, store.id);
        const allowed = (apiType !== 'admin' && salesChannel?.allowedMarkets) || [];
        const isAllowed = (candidate: Market) =>
            !allowed.length || allowed.some(a => idsAreEqual(a.id, candidate.id));
        const resolved = await this.configService.apiOptions.marketResolutionStrategy.resolveMarket({
            req,
            apiType,
            marketCode: this.getMarketCode(req),
            store,
            salesChannel,
            markets: storeMarkets.filter(isAllowed),
        });
        if (resolved && !idsAreEqual(resolved.storeId, store.id)) {
            throw new InternalServerError('error.market-not-in-store', {
                marketId: String(resolved.id),
                storeCode: store.code,
            });
        }
        const market = resolved ?? scope.market;
        if (market && salesChannel && !isAllowed(market)) {
            throw new UserInputError('error.market-not-allowed-in-sales-channel', {
                marketCode: market.code,
                salesChannelCode: salesChannel.code,
            });
        }
        return market;
    }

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
                ? await this.storeService.getStoreMarkets(ctx, scope.store.id)
                : await this.storeService.getStoreSalesChannels(ctx, scope.store.id);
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

    private async requireStoreScope(storeId: ID, ctx?: RequestContext): Promise<RequestContextScope> {
        const scope = await this.storeService.getStoreScope(ctx, storeId);
        if (!scope.store || !scope.market || !scope.salesChannel) {
            throw new InternalServerError('error.store-scope-not-found', {
                storeCode: scope.store?.code ?? String(storeId),
                storeId: String(storeId),
            });
        }
        return { ...scope };
    }

    private logGlobalWithoutStore() {
        if (this.loggedGlobalWithoutStore) {
            return;
        }
        this.loggedGlobalWithoutStore = true;
        Logger.info(
            'A global RequestContext has no Store because there are several Stores, so its ' +
                'storeId, marketId and salesChannelId throw. With a single Store it had that Store. Pass a ' +
                'store or channelOrToken to RequestContextService.create() for work in one Store. This is logged once.',
        );
    }

    private async resolveSellerOfRequest(req: Request, user: CachedSessionUser): Promise<Seller | undefined> {
        const sellerId =
            this.getCoveredIdOfHeader(req, user, this.configService.apiOptions.sellerHeaderKey, 'sellerId') ??
            this.getOnlySellerId(user);
        if (sellerId == null) {
            return undefined;
        }
        const seller = await this.storeService.getSellerOfContext(undefined, sellerId);
        if (!seller) {
            throw new EntityNotFoundError('Seller', sellerId);
        }
        return seller;
    }

    private getOnlySellerId(user: CachedSessionUser): ID | undefined {
        const { globalPermissions, storePermissions, sellerPermissions } = user;
        if (globalPermissions?.length || storePermissions?.length || sellerPermissions?.length !== 1) {
            return undefined;
        }
        return sellerPermissions[0].sellerId;
    }

    /**
     * Resolves the Store, Market, SalesChannel and global flag for an incoming request:
     * - Admin API with Store header: scoped to that Store (plus optional SalesChannel token in it).
     * - Request with SalesChannel token (`salesChannelTokenKey` or `vendure-token` alias): scoped to
     *   that SalesChannel and its Store.
     * - Seller context without Store header or token: Seller context without a Store.
     * - Shop API without token: resolves to the sole SalesChannel if there is exactly one in the
     *   installation, otherwise throws `error.sales-channel-token-required`.
     * - Admin/custom API without Store header or token: resolves to the sole Store if there is
     *   exactly one (single-Store rule, `isGlobal: true`), otherwise global context with no Store.
     */
    private async resolveRequestScope(
        req: Request,
        apiType: ApiType,
        user: CachedSessionUser | undefined,
        seller: Seller | undefined,
    ): Promise<{ scope: RequestContextScope; isGlobal: boolean }> {
        const { storeHeaderKey, salesChannelTokenKey } = this.configService.apiOptions;
        const storeId = user && (await this.getStoreIdOfHeader(req, user, seller));
        if (storeId != null) {
            const storeScope = await this.storeService.getStoreScope(undefined, storeId);
            if (!storeScope.store) {
                throw new EntityNotFoundError('Store', storeId);
            }
            if (!storeScope.market || !storeScope.salesChannel) {
                throw new InternalServerError('error.store-scope-not-found', {
                    storeCode: storeScope.store.code,
                    storeId: String(storeId),
                });
            }
            const scope: RequestContextScope = { ...storeScope };
            const salesChannelToken = this.getQueryOrHeader(req, salesChannelTokenKey);
            if (salesChannelToken) {
                const ofToken = await this.storeService.getSalesChannelFromToken(
                    undefined,
                    salesChannelToken,
                );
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
            return { scope, isGlobal: false };
        }

        const { token } = this.getSalesChannelToken(req);
        if (token) {
            const ofToken = await this.storeService.getSalesChannelFromToken(undefined, token);
            if (!ofToken) {
                throw new ChannelNotFoundError(token);
            }
            if (user) {
                if (seller) {
                    await this.assertSellerSellsIn(seller.id, ofToken.store.id);
                } else {
                    this.assertCovers(user, { storeId: ofToken.store.id });
                }
            }
            const baseScope = await this.requireStoreScope(ofToken.store.id);
            const scope = await this.scopeOfSalesChannel(undefined, baseScope, ofToken.salesChannel);
            return { scope, isGlobal: false };
        }

        if (seller) {
            return { scope: {}, isGlobal: false };
        }

        if (apiType === 'shop') {
            const onlySc = await this.storeService.getOnlySalesChannel();
            if (!onlySc) {
                throw new UserInputError('error.sales-channel-token-required', {
                    header: salesChannelTokenKey,
                });
            }
            const baseScope = await this.requireStoreScope(onlySc.store.id);
            const scope = await this.scopeOfSalesChannel(undefined, baseScope, onlySc.salesChannel);
            return { scope, isGlobal: false };
        }

        const onlyStore = await this.storeService.getOnlyStore();
        if (onlyStore) {
            return { scope: await this.requireStoreScope(onlyStore.id), isGlobal: true };
        }
        return { scope: {}, isGlobal: true };
    }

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

    private async assertSellerSellsIn(sellerId: ID, storeId: ID): Promise<void> {
        const sells = await this.connection.rawConnection.getRepository(Listing).exists({
            where: { sellerId, storeId, status: ListingStatus.APPROVED },
        });
        if (!sells) {
            throw new ForbiddenError();
        }
    }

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
        return [req?.query?.[key], req?.headers?.[key]].find(
            (candidate): candidate is string => typeof candidate === 'string' && !!candidate,
        );
    }

    /**
     * The token of the request's SalesChannel: in the SalesChannel token header or query
     * parameter (`salesChannelTokenKey`), or else in the deprecated `vendure-token` alias
     * (`channelTokenKey`). Each is read from the query first, then from the header.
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

function isValidPrimaryKey(id: ID, primaryKeyType: string): boolean {
    if (primaryKeyType === 'uuid') {
        return typeof id === 'string' && UUID_PATTERN.test(id);
    }
    const numeric = typeof id === 'number' ? id : /^\d+$/.test(id) ? Number(id) : NaN;
    return Number.isSafeInteger(numeric) && 0 < numeric;
}
