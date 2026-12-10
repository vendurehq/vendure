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
import { Channel } from '../../entity/channel/channel.entity';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { storeMirrorFromChannel } from '../../entity/store/store-mirror-columns';
import { Store } from '../../entity/store/store.entity';

import { ApiType } from './get-api-type';
import { getRequestId, getRequestIdOfRequest } from './request-id';

export type SerializedRequestContext = {
    _session: JsonCompatible<Required<Omit<CachedSession, 'token'>>>;
    _apiType: ApiType;
    _channel: JsonCompatible<Channel>;
    _languageCode: LanguageCode;
    /**
     * The currency of the context. Since 4.0.0; a context serialized without it uses the
     * Channel's default currency.
     */
    _currencyCode?: CurrencyCode;
    _acceptedLanguageCodes?: LanguageCode[];
    _isAuthorized: boolean;
    _authorizedAsOwnerOnly: boolean;
    _requestId?: string;
    /**
     * The scope fields below were added in v4.0. A context serialized by an earlier version has
     * none of them, and `deserialize()` then derives the scope from `_channel`. `_isGlobal` is
     * always written, so it marks the new shape.
     */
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
 *
 * TODO(v4-channels P11-2): `_channel` still carries the whole Channel, including its token,
 * which is the same value as the SalesChannel token. Whether to trim it is decided separately.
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
 * a global context has none of them, and a Store admin context has no SalesChannel.
 *
 * Part of the v4 Channel redesign. While {@link Channel} still exists, each Channel is mirrored
 * into one Store, one Market and one SalesChannel with the Channel's own id, and a context's scope
 * is the mirror of its Channel.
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
    /**
     * This is the default RequestContext for the handler.
     */
    default: RequestContext;
    /**
     * If a transaction is started, the resulting RequestContext is stored here.
     * This RequestContext will have a transaction manager attached via the
     * TRANSACTION_MANAGER_KEY symbol.
     *
     * When a transaction is started, the TRANSACTION_MANAGER_KEY symbol is added to the RequestContext
     * object. This is then detected inside the {@link internal_setRequestContext} function and the
     * RequestContext object is stored in the RequestContextStore under the withTransactionManager key.
     */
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
 * For example, here is a diagram to show how, in an incoming API request, we are able to store
 * and retrieve the `RequestContext` in a resolver:
 * ```
 * - query { product }
 * |
 * - AuthGuard.canActivate()
 * |  | creates a `RequestContext`, stores it on `req`
 * |
 * - product() resolver
 *    | @Ctx() decorator fetching `RequestContext` from `req`
 * ```
 *
 * We named it this way to discourage usage outside the framework internals.
 */
export function internal_setRequestContext(
    req: RequestWithStores,
    ctx: RequestContext,
    executionContext?: ExecutionContext,
) {
    // If we have access to the `ExecutionContext`, it means we are able to bind
    // the `ctx` object to the specific "handler", i.e. the resolver function (for GraphQL)
    // or controller (for REST).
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
    // We also bind to a shared key so that we can access the `ctx` object
    // later even if we don't have a reference to the `ExecutionContext`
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
        // If we have a ctx associated with the current handler (resolver function), we
        // return it. Otherwise, we fall back to the shared key which will be there.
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
 * the active Channel, and so on. In addition, the {@link TransactionalConnection} relies on the
 * presence of the RequestContext object in order to correctly handle per-request database transactions.
 *
 * The RequestContext also provides mechanisms for managing the database replication mode via the
 * `setReplicationMode` method and the `replicationMode` getter. This allows for finer control
 * over whether database queries within the context should be executed against the master or a replica
 * database, which can be particularly useful in distributed database environments.
 *
 * @example
 * ```ts
 * \@Query()
 * myQuery(\@Ctx() ctx: RequestContext) {
 *   return this.myService.getData(ctx);
 * }
 * ```
 *
 * @example
 * ```ts
 * \@Query()
 * myMutation(\@Ctx() ctx: RequestContext) {
 *   ctx.setReplicationMode('master');
 *   return this.myService.getData(ctx);
 * }
 * ```
 * @docsCategory request
 */
export class RequestContext {
    private readonly _languageCode: LanguageCode;
    private readonly _acceptedLanguageCodes: LanguageCode[];
    /** The currency of a context without a Market, which only a hand-built context has. */
    private readonly _currencyCode?: CurrencyCode;
    private readonly _channel: Channel;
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
        channel: Channel;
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
        const { req, apiType, channel, session, languageCode, currencyCode, translationFn } = options;
        this._req = req;
        this._apiType = apiType;
        this._channel = channel;
        RequestContext.assertGlobalInDefaultChannel(options.isGlobal, channel);
        this._seller = options.seller;
        // A Seller context or a Shop API context is never global, also in the default Channel
        this._isGlobal =
            !options.seller &&
            apiType !== 'shop' &&
            (options.isGlobal ?? RequestContext.isDefaultChannel(channel));
        // Only a context created as global, and a Seller context, may have no Store: a context in
        // the default Channel still has the default Channel's Store, as the single-Store rule needs
        const scope = RequestContext.scopeOf(
            channel,
            options,
            (apiType !== 'shop' && options.isGlobal === true) || !!options.seller,
        );
        this._store = scope.store;
        this._market = scope.market;
        this._salesChannel = scope.salesChannel;
        this._session = session;
        this._languageCode = languageCode || RequestContext.defaultLanguageCode(channel, scope);
        this._acceptedLanguageCodes = options.acceptedLanguageCodes ?? [];
        // The Market's currency wins: a context with a Market has no other currency
        this._currencyCode = scope.market ? undefined : currencyCode;
        this._isAuthorized = options.isAuthorized;
        this._authorizedAsOwnerOnly = options.authorizedAsOwnerOnly;
        this._translationFn = translationFn || (((key: string) => key) as any);
        this._requestId = options.requestId ?? getRequestIdOfRequest(req) ?? getRequestId();
    }

    /**
     * The language of a context which was not given one: its Market's default language, else its
     * Store's. A global
     * context in an installation with a single Store has that Store (the single-Store rule), and
     * so its language too. A global context without a Store should be given the default language
     * of the config, which {@link RequestContextService} does; this class has no access to the
     * config.
     *
     * While Channel still exists, a context without a Store falls back to the Channel's default
     * language. Under the Channel mirror the two are the same.
     */
    private static defaultLanguageCode(
        channel: Channel | undefined,
        scope: RequestContextScope,
    ): LanguageCode {
        return (scope.market?.defaultLanguageCode ||
            scope.store?.defaultLanguageCode ||
            channel?.defaultLanguageCode) as LanguageCode;
    }

    /**
     * The given scope, or, when none of its fields is set, the scope built from the Channel's
     * columns. So a context built by hand from a Channel, as in tests and some plugins, has the
     * Store with the Channel's id, but no Market or SalesChannel: their ids can't be known without
     * a query. `RequestContextService.create()` loads it. A context
     * created as global, and a Channel without an id, as in `RequestContext.empty()`, get no scope.
     */
    protected static scopeOf(
        channel: Channel | undefined,
        scope: RequestContextScope | undefined,
        createdAsGlobal: boolean,
    ): RequestContextScope {
        if (scope?.store || scope?.market || scope?.salesChannel) {
            RequestContext.assertMirrorsChannel(channel, scope);
            return { store: scope.store, market: scope.market, salesChannel: scope.salesChannel };
        }
        if (createdAsGlobal || channel?.id == null) {
            return {};
        }
        return storeMirrorFromChannel(channel);
    }

    /**
     * TODO(v4-channels P11-2): while Channel still exists, a context's Store is the one which
     * mirrors its Channel, with the Channel's id, and its SalesChannel is one of that Store's. A
     * scope of another Channel would mix two Channels in one context, so it throws. The Market is
     * left out, because Markets are not one per Channel from P3-1 on. Remove this when Channel is
     * removed.
     */
    private static assertMirrorsChannel(channel: Channel | undefined, scope: RequestContextScope) {
        if (channel?.id == null) {
            return;
        }
        for (const [entity, row, storeId] of [
            ['Store', scope.store, scope.store?.id],
            ['SalesChannel', scope.salesChannel, scope.salesChannel?.storeId],
        ] as const) {
            if (row && !idsAreEqual(storeId, channel.id)) {
                throw new InternalServerError('error.request-context-scope-mismatch', {
                    entity,
                    id: String(row.id),
                    channelCode: channel.code,
                    channelId: String(channel.id),
                });
            }
        }
    }

    /**
     * While Channel still exists, the default Channel stands for the global scope, so a context
     * in it is global unless it is created otherwise. This is the one place where a context is
     * compared with the default Channel code.
     */
    protected static isDefaultChannel(channel: Channel | undefined): boolean {
        return channel?.code === DEFAULT_CHANNEL_CODE;
    }

    /**
     * While Channel still exists, a global context is always in the default Channel, so code can
     * rely on `isGlobal` implying the default Channel. A Channel without an id, as in `empty()`,
     * is not checked.
     *
     * @internal
     */
    static assertGlobalInDefaultChannel(isGlobal: boolean | undefined, channel: Channel | undefined) {
        if (isGlobal && channel?.id != null && !RequestContext.isDefaultChannel(channel)) {
            throw new InternalServerError('error.global-context-in-non-default-channel', {
                channelCode: channel.code,
            });
        }
    }

    /**
     * @description
     * Creates an "empty" RequestContext object. This is only intended to be used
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
            channel: new Channel(),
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
        const channel = new Channel(ctxObject._channel);
        return {
            apiType: ctxObject._apiType,
            channel,
            ...RequestContext.deserializedScope(ctxObject, channel),
            seller: ctxObject._seller && new Seller(ctxObject._seller),
            // A context serialized before v4.0 has no `_isGlobal`: it is then global if its
            // Channel is the default Channel, as for a new context.
            isGlobal: ctxObject._isGlobal,
            session: {
                ...omit(session, ['token']),
                expires: session.expires && new Date(session.expires),
                user: session.user && RequestContext.deserializedSessionUser(session.user),
            } as DeserializedCachedSession,
            languageCode: ctxObject._languageCode,
            // A context serialized without a currency, before v4.0, was in its Channel's default
            // currency. A context with a Market has the Market's.
            currencyCode: ctxObject._currencyCode ?? channel.defaultCurrencyCode,
            acceptedLanguageCodes: ctxObject._acceptedLanguageCodes,
            isAuthorized: ctxObject._isAuthorized,
            authorizedAsOwnerOnly: ctxObject._authorizedAsOwnerOnly,
            requestId: ctxObject._requestId,
        };
    }

    /**
     * The session user of a serialized context. A context serialized before v4.0, for example in a
     * job which was queued before the upgrade, keeps the user's permissions per Channel in
     * `channelPermissions`. The default Channel's entry becomes global permissions, because before
     * v4.0 the default Channel saw everything. Each other Channel's entry becomes the entry of the
     * Store which mirrors that Channel, with the Channel's id. So such a job runs with the
     * permissions it was queued with.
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
     * A context serialized before v4.0 has no scope fields. The constructor then builds its scope
     * from its Channel, which gives the same ids and mirrored columns as the Channel's mirror
     * rows, but no custom fields and no pool.
     */
    private static deserializedScope(
        ctxObject: SerializedRequestContext,
        channel: Channel,
    ): RequestContextScope {
        // `_isGlobal` is always written, so its absence marks a context from before v4.0. The other
        // scope fields are left out of the JSON when they are not set.
        const hasScope =
            '_isGlobal' in ctxObject ||
            '_store' in ctxObject ||
            '_market' in ctxObject ||
            '_salesChannel' in ctxObject;
        if (!hasScope) {
            return {};
        }
        // Only the serialized columns: RequestContextService.deserialize() loads the full rows.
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
     * The target defaults to the scope of this context: its Seller in a Seller context, else its
     * Store, or the global scope for a global context without a Store. A global context in an installation with a single Store has
     * that Store, and a global role assignment covers it, as it covers every Store. See
     * {@link PermissionTarget} for the targets and which role assignments cover them:
     *
     * - `'global'`: only the User's global role assignments count. Use it for operations on
     *   global data.
     * - `{ storeId }`: the User's global assignments and those in that Store.
     * - `{ sellerId }`: the User's global assignments and those for that Seller.
     *
     * A Store or Seller assignment only counts with the permissions which apply at its scope (see
     * the `scopes` of a `PermissionDefinition`). An aggregate permission such as `UpdateSettings`,
     * listed together with specific permissions, counts there only if all of those apply: so
     * `[UpdateSettings, UpdateGlobalSettings]` is never satisfied by a Store assignment. In a Seller
     * context every assignment, a global one too, counts only with the permissions which apply to a
     * Seller: the kind of context decides.
     *
     * This method uses OR logic - it checks if the user has ANY of the given permissions,
     * not ALL of them. For AND logic, use {@link userHasAllPermissions}.
     *
     * @example
     * ```ts
     * // Returns true if user has ReadProduct OR ReadCatalog in the Store of this context
     * ctx.userHasPermissions([Permission.ReadProduct, Permission.ReadCatalog]);
     *
     * // Returns true if user has UpdateStore in the Store with the given id
     * ctx.userHasPermissions([Permission.UpdateStore], { storeId });
     *
     * // Returns true only if a global role assignment grants UpdateGlobalSettings
     * ctx.userHasPermissions([Permission.UpdateGlobalSettings], 'global');
     * ```
     *
     * @param permissions The permissions to check for.
     * @param target What to check the permissions for. Defaults to the scope of this context.
     * Since 4.0.0. A plain id is deprecated and is read as a Store id. A Store has the id of the
     * Channel it mirrors.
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
     * and that User has **all** of the specified permissions for the given target. The target and
     * the rules are those of {@link userHasPermissions}. Each permission may be held through a
     * different role assignment which covers the target.
     *
     * This method uses AND logic - it checks if the user has EVERY one of the given permissions.
     * For OR logic (any permission), use {@link userHasPermissions}.
     *
     * @example
     * ```ts
     * // Returns true only if user has BOTH ReadProduct AND UpdateProduct in the Store of this context
     * ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct]);
     *
     * // Returns true only if user has BOTH permissions in the Store with the given id
     * ctx.userHasAllPermissions([Permission.ReadProduct, Permission.UpdateProduct], { storeId });
     * ```
     *
     * @param permissions The permissions to check for.
     * @param target What to check the permissions for. Defaults to the scope of this context.
     * Since 4.0.0. A plain id is deprecated, as in {@link userHasPermissions}.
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
     * Seller context, else the context's
     * Store, or the global scope for a context without one. A request to the default Channel is
     * global and has the default Channel's Store, so its checks are about that Store, which a
     * global role assignment covers too. The operations that apply only globally, and edits of
     * entities which the Store does not own, still need a global role assignment there.
     *
     * @since 4.0.0
     */
    get permissionTarget(): PermissionTarget {
        // The kind of context decides: in a Seller context, the Seller's assignments count, and an
        // assignment in the Store which the context may also have does not
        if (this._seller?.id != null) {
            return { sellerId: this._seller.id };
        }
        if (this._isGlobal) {
            return 'global';
        }
        const storeId = this._store?.id;
        return storeId != null ? { storeId } : 'global';
    }

    /**
     * The scope at which every permission of this context is checked, whatever role assignment
     * grants it: the Seller scope in a Seller context, so that a global administrator there holds
     * only the permissions which apply to a Seller.
     */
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
        // A plain id is a Store id, which the Store shares with the Channel it mirrors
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
            _channel: this._channel,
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

    /**
     * The same rule as `serialize()`, applied to the session: list the fields a worker reads.
     * `CachedSession` is where the session token lived, and a secret added to it later (a refresh
     * token, an MFA secret) must not reach job data until someone adds it here on purpose.
     */
    private static serializableSession(
        session: CachedSession | DeserializedCachedSession,
    ): Omit<CachedSession, 'token'> {
        const {
            id,
            expires,
            activeOrderId,
            authenticationStrategy,
            activeChannelId,
            cacheExpiry,
            user,
            impersonatingAdministratorId,
        } = session;
        return {
            id,
            expires,
            activeOrderId,
            authenticationStrategy,
            activeChannelId,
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

    /**
     * @description
     * Used by `JSON.stringify()` and by {@link Job}, which prefers `toJSON()` when it makes
     * job data serializable. A RequestContext instance passed straight into job data therefore
     * takes the same path as `serialize()`.
     */
    toJSON(): SerializedRequestContext {
        return this.serialize();
    }

    /**
     * @description
     * Creates a shallow copy of the RequestContext instance. This means that
     * mutations to the copy itself will not affect the original, but deep mutations
     * (e.g. copy.channel.code = 'new') *will* also affect the original.
     *
     * Passing a `channel` re-scopes the copy to it, switching language and currency to the
     * channel's defaults. This is the low-level API: to re-scope to another Store, prefer
     * `RequestContextService.forStore()` (or `RequestContextService.forChannel()` for a legacy
     * `Channel`), which loads the Store, Market and SalesChannel (with their custom fields and
     * the Store's pool) through the context's transaction while preserving any active transaction
     * manager.
     *
     * A copy for another Channel is global only if that Channel is the default Channel, which
     * stands for the global scope while Channel still exists. A copy of a Seller context keeps its
     * Seller, and is never global.
     *
     * The `scope` gives the copy's Store, Market and SalesChannel. Without one, the copy keeps the
     * current scope if the channel is the current one, and otherwise builds the scope from the
     * channel's columns, as the constructor does: the same ids, but no custom fields and no pool.
     * An empty `scope` gets the same fallback.
     *
     * A copy which is global and has no Store keeps its language, which for a context from
     * `RequestContextService.create()` is the `defaultLanguageCode` of the config.
     *
     * With `{ keepCurrencyAndLanguage: true }`, the copy keeps this context's language. Its
     * currency is always the currency of its Market: so the currency is kept only when the copy has
     * no Market, or a Market in this context's currency. To keep the currency in another Store,
     * pass a Market of that Store in the currency as part of the `scope`, which is what
     * `RequestContextService.forStore()` and `RequestContextService.forChannel()` do.
     *
     * @example
     * ```ts
     * // Prefer RequestContextService.forStore(), which loads the full scope and preserves
     * // any active database transaction without touching legacy Channels:
     * const targetCtx = await requestContextService.forStore(ctx, targetStoreId, {
     *     keepCurrencyAndLanguage: true,
     * });
     * ```
     */
    copy(
        channel?: Channel,
        scope?: RequestContextScope,
        options?: {
            /**
             * @description
             * Keeps the language of this context, rather than switching it to the default of the
             * channel, and its currency when the copy has no Market. A copy with a Market is in
             * the Market's currency. Since 4.0.0.
             */
            keepCurrencyAndLanguage?: boolean;
        },
    ): RequestContext {
        if (!channel) {
            return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
        }
        const sameChannel = idsAreEqual(channel.id, this._channel?.id);
        // Never escalate a non-global context to global when copying to the default Channel
        const isGlobal = sameChannel
            ? this._isGlobal
            : this._isGlobal && RequestContext.isDefaultChannel(channel);
        // A global or Seller context without a Store stays without one in its own Channel, even
        // when it is given a scope whose fields are all undefined
        const keepsNoStore = sameChannel && !this._store && (this._isGlobal || !!this._seller);
        const newScope =
            !scope && sameChannel
                ? { store: this._store, market: this._market, salesChannel: this._salesChannel }
                : RequestContext.scopeOf(channel, scope, keepsNoStore);
        return Object.assign(Object.create(Object.getPrototypeOf(this)), this, {
            _channel: channel,
            _store: newScope.store,
            _market: newScope.market,
            _salesChannel: newScope.salesChannel,
            _isGlobal: isGlobal,
            ...(options?.keepCurrencyAndLanguage
                ? {}
                : {
                      // A global or Seller context without a Store keeps its language: for a global
                      // one, the config's default language, which this class can't read
                      _languageCode:
                          (isGlobal || keepsNoStore) && !newScope.store
                              ? this._languageCode
                              : RequestContext.defaultLanguageCode(channel, newScope),
                  }),
            // The currency is the new Market's
            _currencyCode:
                options?.keepCurrencyAndLanguage && !newScope.market ? this.currencyCode : undefined,
        });
    }

    /**
     * @description
     * The ID of the API request which this context belongs to. See {@link getRequestId}.
     *
     * A context which was rebuilt from a serialized object, e.g. in a job queue worker, keeps the ID
     * of the request which serialized it. A context built outside any request has no ID.
     *
     * @since 4.0.0
     */
    get requestId(): string | undefined {
        return this._requestId;
    }

    /**
     * @description
     * The raw Express request object.
     *
     * This is `undefined` on a context which was rebuilt from a serialized object, e.g. in a
     * job queue worker, because the request is deliberately not serialized. It is also undefined on
     * a context built outside the request-response cycle, which is how
     * `SessionService.createNewAuthenticatedSession()` tells a stated `apiType` from a placeholder
     * one. Do not populate it on a synthetic context.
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
     * The active {@link Channel} of this request.
     */
    get channel(): Channel {
        return this._channel;
    }

    get channelId(): ID {
        return this._channel.id;
    }

    /**
     * @description
     * The {@link Store} this context is scoped to, if any. It is not set in a global context.
     *
     * While {@link Channel} still exists, this is the Store which mirrors the active Channel, and
     * it has the Channel's id.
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
     * Like `channelId`, it is `undefined` when the context's Channel has no id, as in
     * {@link RequestContext.empty}, even though the type is `ID`.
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
     * Like `channelId`, it is `undefined` when the context's Channel has no id, as in
     * {@link RequestContext.empty}, even though the type is `ID`.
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
     * While {@link Channel} still exists, every context made from a Channel has one: the
     * SalesChannel which mirrors the Channel, with the Channel's id. That includes admin contexts.
     * Once Channel is gone, a Shop API request has one, and an admin context usually does not.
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
     * Like `channelId`, it is `undefined` when the context's Channel has no id, as in
     * {@link RequestContext.empty}, even though the type is `ID`.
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
     * from `RequestContextService.create()` without a Channel. A global context is global even
     * when `store` is set: in an installation with a single Store, a global context also has that
     * Store. So test this rather than `!ctx.store`.
     *
     * While Channel still exists, the default Channel stands for the global scope: a context in
     * the default Channel is global. Test this rather than comparing the Channel code with
     * `DEFAULT_CHANNEL_CODE`.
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
     * On the Admin API, a request is in a Seller context when it names a Seller in the Seller
     * header (`apiOptions.sellerHeaderKey`), or when its administrator's only role assignments are
     * for one Seller. A Seller context may also have a Store, named in the Store header. It is
     * never global, and it checks permissions for its Seller.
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

    /**
     * The id of the given scope field, or a clear error when it is not set.
     *
     * A context whose Channel has no id, as from `RequestContext.empty()`, returns `undefined`
     * instead, like `channelId` does there, because callers such as the ListQueryBuilder treat a
     * missing channel id as "no channel filter".
     *
     * A global context usually has a Store: with one Store, the single-Store rule gives it that
     * Store, and a context in the default Channel has the default Channel's Store. One without a
     * Store, and a Seller context which names none, get an error which says how to name one.
     */
    private requireId(
        entity: { id: ID } | undefined,
        field: 'store' | 'market' | 'salesChannel',
        accessor: string,
    ): ID {
        // TODO(v4-channels): P11-2 revisits RequestContext.empty(), probably making it a global
        // context. Until then a context without a Channel id has no scope ids, as it has no
        // channelId.
        if (entity?.id == null && this.channel?.id == null) {
            return undefined as unknown as ID;
        }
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

    /**
     * The request header which names the Store: on the Admin API the Store header, and otherwise
     * the SalesChannel token header, whose SalesChannel belongs to the Store.
     */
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
     * {@link RequestContext.languageCode} selects which translation of the data to return. These
     * codes say which language the server should write its own text in, such as the descriptions
     * and labels attached to a {@link ConfigurableOperationDef}. The two differ for an
     * administrator reading the Admin UI in Japanese while editing the German translation of a
     * product.
     *
     * A code here is not guaranteed to be a member of the {@link LanguageCode} enum, for the same
     * reason `languageCode` is not: custom codes are permitted. A code with no translation behind
     * it matches nothing and is skipped.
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
     *
     * On a context which was rebuilt from a serialized object, e.g. in a job queue worker, this is
     * a {@link DeserializedCachedSession}: `session.token` is `undefined`, because the token is
     * deliberately not serialized. The class cannot tell the two apart statically, so the type of
     * `session.token` is `string | undefined` everywhere. Narrow it before using it as a credential.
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

    /**
     * @description
     * Sets the replication mode for the current RequestContext. This mode determines whether the operations
     * within this context should interact with the master database or a replica. Use this method to explicitly
     * define the replication mode for the context.
     *
     * @param mode - The replication mode to be set (e.g., 'master' or 'replica').
     */
    setReplicationMode(mode: ReplicationMode): void {
        this._replicationMode = mode;
    }

    /**
     * @description
     * Gets the current replication mode of the RequestContext. If no replication mode has been set,
     * it returns `undefined`. This property indicates whether the context is configured to interact with
     * the master database or a replica.
     *
     * @returns The current replication mode, or `undefined` if none is set.
     */
    get replicationMode(): ReplicationMode | undefined {
        return this._replicationMode;
    }
}
