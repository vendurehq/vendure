import { ExecutionContext } from '@nestjs/common';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import {
    DEFAULT_CHANNEL_CODE,
    DEFAULT_SALES_CHANNEL_TOKEN_KEY,
    DEFAULT_STORE_HEADER_KEY,
} from '@vendure/common/lib/shared-constants';
import { ID, JsonCompatible } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { Request } from 'express';
import { TFunction } from 'i18next';
import { EntityManager, ReplicationMode } from 'typeorm';

import {
    REQUEST_CONTEXT_KEY,
    REQUEST_CONTEXT_MAP_KEY,
    TRANSACTION_MANAGER_KEY,
} from '../../common/constants';
import { InternalServerError } from '../../common/error/errors';
import { holdsAllPermissions, holdsAnyPermission, PermissionTarget } from '../../common/permission-coverage';
import { PermissionDefinition } from '../../common/permission-definition';
import { idsAreEqual } from '../../common/utils';
import { getConfig } from '../../config/config-helpers';
import {
    CACHED_SESSION_USER_SHAPE_VERSION,
    CachedSession,
    CachedSessionUser,
} from '../../config/session-cache/session-cache-strategy';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';

import { ApiType } from './get-api-type';
import { getRequestId, getRequestIdOfRequest } from './request-id';

export type SerializedRequestContext = {
    _session: JsonCompatible<Required<Omit<CachedSession, 'token'>>>;
    _apiType: ApiType;
    _languageCode: LanguageCode;
    /**
     * The currency of the context. Since 4.0.0.
     */
    _currencyCode?: CurrencyCode;
    _acceptedLanguageCodes?: LanguageCode[];
    _isAuthorized: boolean;
    _authorizedAsOwnerOnly: boolean;
    _requestId?: string;
    _store?: SerializedStore;
    _market?: SerializedMarket;
    _salesChannel?: SerializedSalesChannel;
    _isGlobal?: boolean;
    /**
     * The Seller of a Seller context. Since 4.0.0.
     */
    _seller?: SerializedSeller;
};

/**
 * The columns of the Store, Market and SalesChannel which a serialized {@link RequestContext}
 * carries: the ids and the scalar settings a worker reads. Custom fields, relations and the
 * SalesChannel token are left out to keep job data, which is readable over the Admin API,
 * minimal. `RequestContextService.deserialize()` loads the full rows again.
 */
const SERIALIZED_SCOPE_COLUMNS = {
    store: [
        'id',
        'code',
        'poolId',
        'defaultLanguageCode',
        'globalCatalog',
        'trackInventory',
        'outOfStockThreshold',
        'defaultMarketId',
    ],
    market: [
        'id',
        'storeId',
        'code',
        'currencyCode',
        'defaultLanguageCode',
        'availableLanguageCodes',
        'pricesIncludeTax',
        'taxCountryCode',
        'defaultTaxZoneId',
        'defaultShippingZoneId',
    ],
    salesChannel: ['id', 'storeId', 'code', 'defaultMarketId', 'assortment'],
    seller: ['id', 'name', 'countryCode'],
} as const satisfies {
    store: ReadonlyArray<keyof Store>;
    market: ReadonlyArray<keyof Market>;
    salesChannel: ReadonlyArray<keyof SalesChannel>;
    seller: ReadonlyArray<keyof Seller>;
};

/**
 * @description
 * The Store columns in a {@link SerializedRequestContext}.
 *
 * @docsCategory request
 * @since 4.0.0
 */
export type SerializedStore = JsonCompatible<Pick<Store, (typeof SERIALIZED_SCOPE_COLUMNS.store)[number]>>;

/**
 * @description
 * The Market columns in a {@link SerializedRequestContext}.
 *
 * @docsCategory request
 * @since 4.0.0
 */
export type SerializedMarket = JsonCompatible<Pick<Market, (typeof SERIALIZED_SCOPE_COLUMNS.market)[number]>>;

/**
 * @description
 * The SalesChannel columns in a {@link SerializedRequestContext}.
 *
 * @docsCategory request
 * @since 4.0.0
 */
export type SerializedSalesChannel = JsonCompatible<
    Pick<SalesChannel, (typeof SERIALIZED_SCOPE_COLUMNS.salesChannel)[number]>
>;

/**
 * @description
 * The Seller columns in a {@link SerializedRequestContext}.
 *
 * @docsCategory request
 * @since 4.0.0
 */
export type SerializedSeller = JsonCompatible<Pick<Seller, (typeof SERIALIZED_SCOPE_COLUMNS.seller)[number]>>;

function pickColumns<T extends object>(entity: T | undefined, columns: readonly string[]): any {
    if (!entity) {
        return undefined;
    }
    const result: Record<string, unknown> = {};
    for (const column of columns) {
        result[column] = (entity as Record<string, unknown>)[column];
    }
    return result;
}

/**
 * @description
 * The Store, Market and SalesChannel a {@link RequestContext} is scoped to. Each one is optional:
 * a global context without a Store has none of them, and a Store admin context may have no SalesChannel.
 *
 * @docsCategory request
 * @since 4.0.0
 */
export interface RequestContextScope {
    store?: Store;
    market?: Market;
    salesChannel?: SalesChannel;
}

/**
 * @description
 * The session of a {@link RequestContext} which was rebuilt from a {@link SerializedRequestContext},
 * for example in a job queue worker. It is a {@link CachedSession} without the session token, because
 * the token is never serialized. A worker has no session credential by design. Code which runs on a
 * worker and calls another system should use a service-level credential, not a user's session token.
 *
 * @docsCategory request
 * @since 3.8.0
 */
export type DeserializedCachedSession = Omit<CachedSession, 'token'> & { token?: undefined };

const NO_CUSTOM_PERMISSIONS: PermissionDefinition[] = [];

/**
 * The custom permissions of the config, whose scope tags the permission checks read.
 */
function getCustomPermissions(): PermissionDefinition[] {
    return getConfig()?.authOptions?.customPermissions ?? NO_CUSTOM_PERMISSIONS;
}

/**
 * This object is used to store the RequestContext on the Express Request object.
 */
interface RequestContextStore {
    default: RequestContext;
    withTransactionManager?: RequestContext;
}

interface RequestWithStores extends Request {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    [REQUEST_CONTEXT_MAP_KEY]?: Map<Function, RequestContextStore>;
    [REQUEST_CONTEXT_KEY]?: RequestContextStore;
}

/**
 * @description
 * This function is used to set the {@link RequestContext} on the `req` object. This is the underlying
 * mechanism by which we are able to access the `RequestContext` from different places.
 *
 * We named it this way to discourage usage outside the framework internals.
 */
export function internal_setRequestContext(
    req: RequestWithStores,
    ctx: RequestContext,
    executionContext?: ExecutionContext,
) {
    let item: RequestContextStore | undefined;
    if (executionContext && typeof executionContext.getHandler === 'function') {
        const map = req[REQUEST_CONTEXT_MAP_KEY] || new Map();
        item = map.get(executionContext.getHandler());
        const ctxHasTransaction = Object.getOwnPropertySymbols(ctx).includes(TRANSACTION_MANAGER_KEY);
        if (item) {
            item.default = item.default ?? ctx;
            if (ctxHasTransaction) {
                item.withTransactionManager = ctx;
            }
        } else {
            item = {
                default: ctx,
                withTransactionManager: ctxHasTransaction ? ctx : undefined,
            };
        }
        map.set(executionContext.getHandler(), item);

        req[REQUEST_CONTEXT_MAP_KEY] = map;
    }
    req[REQUEST_CONTEXT_KEY] = item ?? {
        default: ctx,
    };
}

/**
 * @description
 * Gets the {@link RequestContext} from the `req` object. See {@link internal_setRequestContext}
 * for more details on this mechanism.
 */
export function internal_getRequestContext(
    req: RequestWithStores,
    executionContext?: ExecutionContext,
): RequestContext {
    let item: RequestContextStore | undefined;
    if (executionContext && typeof executionContext.getHandler === 'function') {
        const map = req[REQUEST_CONTEXT_MAP_KEY];
        item = map?.get(executionContext.getHandler());
        if (item) {
            return item.withTransactionManager || item.default;
        }
    }
    if (!item) {
        // The rule misreads this: without the assertion, tsc infers that item may be undefined below
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        item = req[REQUEST_CONTEXT_KEY] as RequestContextStore;
    }
    const transactionalCtx =
        item?.withTransactionManager &&
        ((item.withTransactionManager as any)[TRANSACTION_MANAGER_KEY] as EntityManager | undefined)
            ?.queryRunner?.isReleased === false
            ? item.withTransactionManager
            : undefined;

    return transactionalCtx || item.default;
}

/**
 * @description
 * The RequestContext holds information relevant to the current request, which may be
 * required at various points of the stack.
 *
 * It is a good practice to inject the RequestContext (using the {@link Ctx} decorator) into
 * _all_ resolvers & REST handler, and then pass it through to the service layer.
 *
 * This allows the service layer to access information about the current user, the active language,
 * the active Store, Market, SalesChannel, Seller, and so on. In addition, the
 * {@link TransactionalConnection} relies on the presence of the RequestContext object in order to
 * correctly handle per-request database transactions.
 *
 * @docsCategory request
 */
export class RequestContext {
    private readonly _languageCode: LanguageCode;
    private readonly _acceptedLanguageCodes: LanguageCode[];
    /** The currency of a context without a Market, which only a hand-built context has. */
    private readonly _currencyCode?: CurrencyCode;
    private readonly _store?: Store;
    private readonly _market?: Market;
    private readonly _salesChannel?: SalesChannel;
    private readonly _seller?: Seller;
    private readonly _isGlobal: boolean;
    private readonly _session?: CachedSession | DeserializedCachedSession;
    private readonly _isAuthorized: boolean;
    private readonly _authorizedAsOwnerOnly: boolean;
    private readonly _translationFn: TFunction;
    private readonly _apiType: ApiType;
    private readonly _req?: Request;
    private readonly _requestId?: string;
    private _replicationMode?: ReplicationMode;

    /**
     * @internal
     */
    constructor(options: {
        req?: Request;
        apiType: ApiType;
        store?: Store;
        market?: Market;
        salesChannel?: SalesChannel;
        seller?: Seller;
        isGlobal?: boolean;
        session?: CachedSession | DeserializedCachedSession;
        languageCode?: LanguageCode;
        acceptedLanguageCodes?: LanguageCode[];
        currencyCode?: CurrencyCode;
        isAuthorized: boolean;
        authorizedAsOwnerOnly: boolean;
        translationFn?: TFunction;
        requestId?: string;
    }) {
        const { req, apiType, session, languageCode, currencyCode, translationFn } = options;
        this._req = req;
        this._apiType = apiType;
        this._seller = options.seller;
        // A Seller context is never global
        this._isGlobal = !options.seller && (options.isGlobal ?? !options.store);
        this._store = options.store;
        this._market = options.market;
        this._salesChannel = options.salesChannel;
        this._session = session;
        this._languageCode = languageCode || RequestContext.defaultLanguageCode(options);
        this._acceptedLanguageCodes = options.acceptedLanguageCodes ?? [];
        // The Market's currency wins: a context with a Market has no other currency
        this._currencyCode = options.market ? undefined : currencyCode;
        this._isAuthorized = options.isAuthorized;
        this._authorizedAsOwnerOnly = options.authorizedAsOwnerOnly;
        this._translationFn = translationFn || (((key: string) => key) as any);
        this._requestId = options.requestId ?? getRequestIdOfRequest(req) ?? getRequestId();
    }

    /**
     * The language of a context which was not given one: its Market's default language, else its
     * Store's. A global context without a Store should be given the default language of the config,
     * which {@link RequestContextService} does; this class has no access to the config.
     */
    protected static defaultLanguageCode(scope: RequestContextScope): LanguageCode {
        return (scope.market?.defaultLanguageCode || scope.store?.defaultLanguageCode) as LanguageCode;
    }

    /**
     * @description
     * Creates an "empty" global RequestContext object. This is only intended to be used
     * when a service method must be called outside the normal request-response
     * cycle, e.g. when programmatically populating data. Usually a better alternative
     * is to use the {@link RequestContextService} `create()` method, which allows more control
     * over the resulting RequestContext object.
     *
     * The `apiType` of `admin` is a placeholder, not a statement about a caller. A session created
     * from such a context records the Shop API, see `SessionService.createNewAuthenticatedSession()`.
     */
    static empty(): RequestContext {
        return new RequestContext({
            apiType: 'admin',
            authorizedAsOwnerOnly: false,
            isGlobal: true,
            isAuthorized: true,
        });
    }

    /**
     * @description
     * Creates a new RequestContext object from a serialized object created by the
     * `serialize()` method.
     *
     * The Store, Market and SalesChannel are rebuilt from the serialized ids and scalar columns
     * only, without custom fields, relations or the SalesChannel token, and the pool has only its
     * id. Use `RequestContextService.deserialize()` to get the full rows.
     */
    static deserialize(ctxObject: SerializedRequestContext): RequestContext {
        return new RequestContext(RequestContext.deserializedOptions(ctxObject));
    }

    /**
     * Shared with `MutableRequestContext.deserialize()`. The session token is dropped here as
     * well as in `serialize()`, because job data written by versions before the fix for
     * GHSA-32jm-mf7r-7qw5 still contains one.
     *
     * @internal
     */
    protected static deserializedOptions(
        ctxObject: SerializedRequestContext,
    ): ConstructorParameters<typeof RequestContext>[0] {
        const session = (ctxObject._session ?? {}) as Partial<CachedSession>;
        const legacyChannel = (ctxObject as Record<string, any>)._channel as
            | {
                  id?: ID;
                  code?: string;
                  defaultLanguageCode?: LanguageCode;
                  defaultCurrencyCode?: CurrencyCode;
                  trackInventory?: boolean;
                  outOfStockThreshold?: number;
              }
            | undefined;
        const scope = RequestContext.deserializedScope(ctxObject, legacyChannel);
        const isGlobal =
            ctxObject._isGlobal !== undefined
                ? ctxObject._isGlobal
                : legacyChannel
                  ? legacyChannel.code === DEFAULT_CHANNEL_CODE
                  : !scope.store;
        return {
            apiType: ctxObject._apiType,
            ...scope,
            seller: ctxObject._seller && new Seller(ctxObject._seller),
            isGlobal,
            session: {
                ...omit(session, ['token']),
                expires: session.expires && new Date(session.expires),
                user: session.user && RequestContext.deserializedSessionUser(session.user),
            } as DeserializedCachedSession,
            languageCode: ctxObject._languageCode ?? legacyChannel?.defaultLanguageCode,
            currencyCode: ctxObject._currencyCode ?? legacyChannel?.defaultCurrencyCode,
            acceptedLanguageCodes: ctxObject._acceptedLanguageCodes,
            isAuthorized: ctxObject._isAuthorized,
            authorizedAsOwnerOnly: ctxObject._authorizedAsOwnerOnly,
            requestId: ctxObject._requestId,
        };
    }

    /**
     * The session user of a serialized context. Handles jobs serialized before v4.0 whose session
     * user still carried `channelPermissions`.
     */
    private static deserializedSessionUser(user: CachedSessionUser): CachedSessionUser {
        if (user.shapeVersion === CACHED_SESSION_USER_SHAPE_VERSION) {
            return user;
        }
        const legacy = user as Partial<CachedSessionUser> & {
            channelPermissions?: Array<{ id: ID; code?: string; permissions: Permission[] }>;
        };
        const channelPermissions = legacy.channelPermissions ?? [];
        const defaultChannelPermissions = channelPermissions
            .filter(entry => entry.code === DEFAULT_CHANNEL_CODE)
            .flatMap(entry => entry.permissions ?? []);
        return {
            id: user.id,
            identifier: user.identifier,
            verified: user.verified,
            shapeVersion: CACHED_SESSION_USER_SHAPE_VERSION,
            globalPermissions: unique([...(legacy.globalPermissions ?? []), ...defaultChannelPermissions]),
            storePermissions:
                legacy.storePermissions ??
                channelPermissions
                    .filter(entry => entry.code !== DEFAULT_CHANNEL_CODE)
                    .map(entry => ({
                        storeId: entry.id,
                        permissions: entry.permissions,
                    })),
            sellerPermissions: legacy.sellerPermissions ?? [],
        };
    }

    /**
     * Rebuilds the Store, Market and SalesChannel from serialized columns (or, for a job serialized
     * before v4.0, a stub Store with the legacy channel's id so `RequestContextService.deserialize()`
     * can reload it).
     */
    private static deserializedScope(
        ctxObject: SerializedRequestContext,
        legacyChannel?: {
            id?: ID;
            code?: string;
            defaultLanguageCode?: LanguageCode;
            trackInventory?: boolean;
            outOfStockThreshold?: number;
        },
    ): RequestContextScope {
        const hasScope =
            '_isGlobal' in ctxObject ||
            '_store' in ctxObject ||
            '_market' in ctxObject ||
            '_salesChannel' in ctxObject;
        if (!hasScope) {
            if (legacyChannel?.id != null) {
                return {
                    store: new Store({
                        id: legacyChannel.id,
                        code: legacyChannel.code,
                        defaultLanguageCode: legacyChannel.defaultLanguageCode,
                        trackInventory: legacyChannel.trackInventory,
                        outOfStockThreshold: legacyChannel.outOfStockThreshold,
                    }),
                };
            }
            return {};
        }
        const store = ctxObject._store && new Store(ctxObject._store);
        if (store?.poolId != null) {
            store.pool = new CustomerPool({ id: store.poolId });
        }
        return {
            store,
            market: ctxObject._market && new Market(ctxObject._market),
            salesChannel: ctxObject._salesChannel && new SalesChannel(ctxObject._salesChannel),
        };
    }

    /**
     * @description
     * Returns `true` if there is an active Session & User associated with this request,
     * and that User has **at least one** of the specified permissions for the given target.
     *
     * @param permissions The permissions to check for.
     * @param target What to check the permissions for. Defaults to the scope of this context.
     * Since 4.0.0. A plain id is read as a Store id.
     */
    userHasPermissions(permissions: Permission[], target?: PermissionTarget | ID): boolean {
        const user = this.session?.user;
        if (!user) {
            return false;
        }
        return holdsAnyPermission(
            user,
            permissions,
            this.toPermissionTarget(target),
            getCustomPermissions(),
            this.permissionScopeOfContext,
        );
    }

    /**
     * @description
     * Returns `true` if there is an active Session & User associated with this request,
     * and that User has **all** of the specified permissions for the given target.
     *
     * @since 3.6.0
     */
    userHasAllPermissions(permissions: Permission[], target?: PermissionTarget | ID): boolean {
        const user = this.session?.user;
        if (!user) {
            return false;
        }
        return holdsAllPermissions(
            user,
            permissions,
            this.toPermissionTarget(target),
            getCustomPermissions(),
            this.permissionScopeOfContext,
        );
    }

    /**
     * @description
     * The target a permission check of this context is about when it names none: its Seller in a
     * Seller context, else the context's Store, or `'global'` when it has no Store.
     *
     * @since 4.0.0
     */
    get permissionTarget(): PermissionTarget {
        if (this._seller?.id != null) {
            return { sellerId: this._seller.id };
        }
        const storeId = this._store?.id;
        return storeId != null ? { storeId } : 'global';
    }

    private get permissionScopeOfContext(): 'seller' | undefined {
        return this.isSellerContext ? 'seller' : undefined;
    }

    private toPermissionTarget(target: PermissionTarget | ID | undefined): PermissionTarget {
        if (target == null) {
            return this.permissionTarget;
        }
        if (target === 'global' || typeof target === 'object') {
            return target;
        }
        return { storeId: target };
    }

    /**
     * @description
     * Serializes the RequestContext object into a JSON-compatible simple object.
     * This is useful when you need to send a RequestContext object to another
     * process, e.g. to pass it to the Job Queue via the {@link JobQueueService}.
     *
     * The raw Express request (and with it every HTTP header) and the session token are
     * **not** included, because serialized contexts are persisted and are readable over the
     * Admin API. A context rebuilt with `deserialize()` therefore has `req` and
     * `session.token` set to `undefined`.
     */
    serialize(): SerializedRequestContext {
        // Every field listed here lands in job data, which is readable over the Admin API. List the
        // fields a worker reads; never copy the instance (GHSA-32jm-mf7r-7qw5).
        const serializableThis = {
            _apiType: this._apiType,
            // Ids and scalar settings only, see SERIALIZED_SCOPE_COLUMNS
            _store: pickColumns(this._store, SERIALIZED_SCOPE_COLUMNS.store),
            _market: pickColumns(this._market, SERIALIZED_SCOPE_COLUMNS.market),
            _salesChannel: pickColumns(this._salesChannel, SERIALIZED_SCOPE_COLUMNS.salesChannel),
            _seller: pickColumns(this._seller, SERIALIZED_SCOPE_COLUMNS.seller),
            _isGlobal: this._isGlobal,
            _languageCode: this._languageCode,
            _currencyCode: this.currencyCode,
            _acceptedLanguageCodes: this._acceptedLanguageCodes,
            _isAuthorized: this._isAuthorized,
            _authorizedAsOwnerOnly: this._authorizedAsOwnerOnly,
            _session: this._session && RequestContext.serializableSession(this._session),
            _requestId: this._requestId,
        };
        return JSON.parse(JSON.stringify(serializableThis));
    }

    private static serializableSession(
        session: CachedSession | DeserializedCachedSession,
    ): Omit<CachedSession, 'token'> {
        const {
            id,
            expires,
            activeOrderId,
            authenticationStrategy,
            activeStoreId,
            activeMarketId,
            activeSalesChannelId,
            cacheExpiry,
            user,
            impersonatingAdministratorId,
        } = session;
        return {
            id,
            expires,
            activeOrderId,
            authenticationStrategy,
            activeStoreId,
            activeMarketId,
            activeSalesChannelId,
            cacheExpiry,
            impersonatingAdministratorId,
            user: user && {
                id: user.id,
                identifier: user.identifier,
                verified: user.verified,
                shapeVersion: user.shapeVersion,
                globalPermissions: user.globalPermissions,
                storePermissions: user.storePermissions,
                sellerPermissions: user.sellerPermissions,
            },
        };
    }

    toJSON(): SerializedRequestContext {
        return this.serialize();
    }

    /**
     * @description
     * Creates a shallow copy of the RequestContext instance.
     *
     * Passing a `scope` re-scopes the copy to its Store, Market and SalesChannel, switching
     * language and currency to the new scope's defaults unless `{ keepCurrencyAndLanguage: true }`
     * is given. Prefer {@link RequestContextService.forStore} to load the full Store, Market and
     * SalesChannel rows.
     */
    copy(
        scope?: RequestContextScope,
        options?: {
            /**
             * @description
             * Keeps the language of this context, rather than switching it to the default of the
             * new Market/Store, and its currency when the copy has no Market. A copy with a Market
             * is always in the Market's currency. Since 4.0.0.
             */
            keepCurrencyAndLanguage?: boolean;
            /**
             * @description
             * Sets whether the copy is a global context. Defaults to keeping `this.isGlobal` when
             * staying in the same Store, `true` when copying to a scope without a Store (and not a
             * Seller context), and `false` when moving to a different Store. Since 4.0.0.
             */
            isGlobal?: boolean;
        },
    ): RequestContext {
        if (!scope) {
            return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
        }
        const sameStore =
            scope.store?.id != null &&
            this._store?.id != null &&
            idsAreEqual(scope.store.id, this._store.id);
        const isGlobal = this._seller
            ? false
            : options?.isGlobal !== undefined
              ? options.isGlobal
              : sameStore
                ? this._isGlobal
                : !scope.store;
        return Object.assign(Object.create(Object.getPrototypeOf(this)), this, {
            _store: scope.store,
            _market: scope.market,
            _salesChannel: scope.salesChannel,
            _isGlobal: isGlobal,
            ...(options?.keepCurrencyAndLanguage
                ? {}
                : {
                      _languageCode:
                          !scope.store && !scope.market
                              ? this._languageCode
                              : RequestContext.defaultLanguageCode(scope) || this._languageCode,
                  }),
            // The currency is the new Market's
            _currencyCode:
                options?.keepCurrencyAndLanguage && !scope.market ? this.currencyCode : undefined,
        });
    }

    /**
     * @description
     * The ID of the API request which this context belongs to. See {@link getRequestId}.
     *
     * @since 4.0.0
     */
    get requestId(): string | undefined {
        return this._requestId;
    }

    /**
     * @description
     * The raw Express request object.
     */
    get req(): Request | undefined {
        return this._req;
    }

    /**
     * @description
     * Signals which API this request was received by, e.g. `admin` or `shop`.
     */
    get apiType(): ApiType {
        return this._apiType;
    }

    /**
     * @description
     * The {@link Store} this context is scoped to, if any. It is not set in a global context
     * when the installation has several Stores, nor in a Seller context without a Store header.
     *
     * @since 4.0.0
     */
    get store(): Store | undefined {
        return this._store;
    }

    /**
     * @description
     * The id of {@link RequestContext.store}. Throws an error if the context has no Store, as
     * Store-scoped work in a global context does.
     *
     * @since 4.0.0
     */
    get storeId(): ID {
        return this.requireId(this.store, 'store', 'storeId');
    }

    /**
     * @description
     * The {@link Market} this context is scoped to, if any. Market-dependent fields, such as
     * prices and currency, have no value without one.
     *
     * @since 4.0.0
     */
    get market(): Market | undefined {
        return this._market;
    }

    /**
     * @description
     * The id of {@link RequestContext.market}. Throws an error if the context has no Market.
     *
     * @since 4.0.0
     */
    get marketId(): ID {
        return this.requireId(this.market, 'market', 'marketId');
    }

    /**
     * @description
     * The {@link RequestContext.market}, for work which needs one, such as calculating a price or
     * a tax. Throws an error if the context has no Market.
     *
     * @since 4.0.0
     */
    requireMarket(): Market {
        this.requireId(this.market, 'market', 'requireMarket()');
        return this.market as Market;
    }

    /**
     * @description
     * The {@link SalesChannel} this context is scoped to, if any.
     *
     * @since 4.0.0
     */
    get salesChannel(): SalesChannel | undefined {
        return this._salesChannel;
    }

    /**
     * @description
     * The id of {@link RequestContext.salesChannel}. Throws an error if the context has no
     * SalesChannel.
     *
     * @since 4.0.0
     */
    get salesChannelId(): ID {
        return this.requireId(this.salesChannel, 'salesChannel', 'salesChannelId');
    }

    /**
     * @description
     * The {@link CustomerPool} of {@link RequestContext.store}. It is derived from the Store, so it
     * is not set when there is no Store, or when the Store's pool was not loaded.
     *
     * @since 4.0.0
     */
    get pool(): CustomerPool | undefined {
        return this.store?.pool;
    }

    /**
     * @description
     * True if this context was created as global, such as a global admin request or a context
     * from `RequestContextService.create()` without a Store. A global context is global even
     * when `store` is set: in an installation with a single Store, a global context also has that
     * Store. So test this rather than `!ctx.store`.
     *
     * @since 4.0.0
     */
    get isGlobal(): boolean {
        return this._isGlobal;
    }

    /**
     * @description
     * The {@link Seller} of a Seller context, such as an Admin API request of a Seller's
     * administrator. It is not set in any other context.
     *
     * @since 4.0.0
     */
    get seller(): Seller | undefined {
        return this._seller;
    }

    /**
     * @description
     * The id of {@link RequestContext.seller}. Throws an error if the context is not a Seller
     * context.
     *
     * @since 4.0.0
     */
    get sellerId(): ID {
        const id = this._seller?.id;
        if (id == null) {
            throw new InternalServerError('error.request-context-scope-not-set', {
                field: 'seller',
                accessor: 'sellerId',
            });
        }
        return id;
    }

    /**
     * @description
     * True if this context is a Seller context: it has a {@link RequestContext.seller}. In a Seller
     * context, the Seller's role assignments decide the permissions, and the Seller owns what is
     * created. Test this rather than `ctx.seller`.
     *
     * @since 4.0.0
     */
    get isSellerContext(): boolean {
        return this._seller?.id != null;
    }

    private requireId(
        entity: { id: ID } | undefined,
        field: 'store' | 'market' | 'salesChannel',
        accessor: string,
    ): ID {
        if (entity?.id == null) {
            if (this.isSellerContext) {
                throw new InternalServerError('error.request-context-seller-without-store', {
                    accessor,
                    header: RequestContext.storeHeaderKey(this._apiType),
                });
            }
            if (this.isGlobal) {
                throw new InternalServerError('error.request-context-global-without-store', {
                    accessor,
                    header: RequestContext.storeHeaderKey(this._apiType),
                });
            }
            throw new InternalServerError('error.request-context-scope-not-set', { field, accessor });
        }
        return entity.id;
    }

    private static storeHeaderKey(apiType: ApiType): string {
        const apiOptions = getConfig()?.apiOptions;
        return apiType === 'admin'
            ? (apiOptions?.storeHeaderKey ?? DEFAULT_STORE_HEADER_KEY)
            : (apiOptions?.salesChannelTokenKey ?? DEFAULT_SALES_CHANNEL_TOKEN_KEY);
    }

    get languageCode(): LanguageCode {
        return this._languageCode;
    }

    /**
     * @description
     * The languages the client asked to read this response in, most preferred first, taken from the
     * `Accept-Language` header. Empty when the client sent no header.
     *
     * @since 3.8.0
     */
    get acceptedLanguageCodes(): LanguageCode[] {
        return this._acceptedLanguageCodes;
    }

    /**
     * @description
     * The currency of the context: the currency of its {@link RequestContext.market}. Since v4.0 a
     * Market has one currency, so a storefront switches currency by switching Market, with the
     * Market header (`apiOptions.marketCodeKey`).
     *
     * A context without a Market, such as a global context without a Store, has no currency,
     * unless it was built by hand with one.
     */
    get currencyCode(): CurrencyCode | undefined {
        return this._market?.currencyCode ?? this._currencyCode;
    }

    /**
     * @description
     * The {@link RequestContext.currencyCode}, for work which needs one, such as pricing an Order.
     * Throws an error if the context has no Market and no currency.
     *
     * @since 4.0.0
     */
    requireCurrencyCode(): CurrencyCode {
        const currencyCode = this.currencyCode;
        if (!currencyCode) {
            this.requireId(undefined, 'market', 'currencyCode');
        }
        return currencyCode as CurrencyCode;
    }

    /**
     * @description
     * The cached session of this request.
     */
    get session(): CachedSession | DeserializedCachedSession | undefined {
        return this._session;
    }

    get activeUserId(): ID | undefined {
        return this.session?.user?.id;
    }

    /**
     * @description
     * The id of the {@link Administrator} who logged in to the storefront as the active User, if
     * the session is an impersonation session. `activeUserId` is then the User of the Customer.
     *
     * @since 4.0.0
     */
    get impersonatingAdministratorId(): ID | undefined {
        return this.session?.user ? this.session.impersonatingAdministratorId : undefined;
    }

    /**
     * @description
     * True if the current anonymous session is only authorized to operate on entities that
     * are owned by the current session.
     */
    get authorizedAsOwnerOnly(): boolean {
        return this._authorizedAsOwnerOnly;
    }

    /**
     * @description
     * Translate the given i18n key
     */
    translate(key: string, variables?: { [k: string]: any }): string {
        try {
            return this._translationFn(key, variables);
        } catch (e: any) {
            return `Translation format error: ${JSON.stringify(e.message)}). Original key: ${key}`;
        }
    }

    setReplicationMode(mode: ReplicationMode): void {
        this._replicationMode = mode;
    }

    get replicationMode(): ReplicationMode | undefined {
        return this._replicationMode;
    }
}
