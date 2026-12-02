import { Injectable } from '@nestjs/common';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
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
import { InternalServerError, UserInputError } from '../../../common/error/errors';
import { parseAcceptLanguage } from '../../../common/parse-accept-language';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { CachedSession, CachedSessionUser } from '../../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { Order } from '../../../entity/order/order.entity';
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
     * as — commonly the superadmin for administrative scripts:
     *
     * ```ts
     * const { superadminCredentials } = this.configService.authOptions;
     * const superAdminUser = await this.connection.rawConnection.getRepository(User).findOneOrFail({
     *     where: { identifier: superadminCredentials.identifier },
     *     // The roles (and their channels) must be loaded, or the resulting context
     *     // has the user's id but no permissions.
     *     relations: { roles: { channels: true } },
     * });
     *
     * const ctx = await this.requestContextService.create({
     *     apiType: 'admin',
     *     user: superAdminUser,
     * });
     * ```
     *
     * The context is scoped to the Store, Market and SalesChannel which mirror its Channel. Pass
     * `isGlobal: true` for work on global data: the context then has no Store, Market or
     * SalesChannel, and its language defaults to the `defaultLanguageCode` of the config. Its
     * currency still defaults to the Channel's default currency: the config has no default
     * currency, and a global context has no Market whose currency it could take. Pass
     * `currencyCode` to set another.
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
         * Creates a global context. Since 4.0.0.
         */
        isGlobal?: boolean;
        /**
         * @description
         * The context of the caller, so that a Channel which was created or changed in the
         * caller's transaction is read through that transaction. Since 4.0.0.
         */
        ctx?: RequestContext;
    }): Promise<RequestContext> {
        const { req, apiType, channelOrToken, languageCode, currencyCode, user, activeOrderId } = config;
        const isGlobal = config.isGlobal ?? false;
        let channel: Channel;
        if (channelOrToken instanceof Channel) {
            channel = channelOrToken;
        } else if (typeof channelOrToken === 'string') {
            channel = config.ctx
                ? await this.channelService.getChannelFromToken(config.ctx, channelOrToken)
                : await this.channelService.getChannelFromToken(channelOrToken);
        } else {
            channel = await this.channelService.getDefaultChannel(config.ctx);
        }
        let session: CachedSession | undefined;
        if (user) {
            const { channels: channelPermissions, globalPermissions } =
                await this.rolePermissionResolver.resolvePermissions(user.id);
            session = {
                user: {
                    id: user.id,
                    identifier: user.identifier,
                    verified: user.verified,
                    channelPermissions,
                    ...(globalPermissions.length ? { globalPermissions } : {}),
                },
                id: '__dummy_session_id__',
                token: '__dummy_session_token__',
                expires: new Date(Date.now() + ms('1y')),
                cacheExpiry: ms('1y'),
                activeOrderId,
            };
        }
        const scope: RequestContextScope = isGlobal ? {} : await this.getStoreMirror(channel, config.ctx);
        return new RequestContext({
            req,
            apiType,
            channel,
            ...scope,
            isGlobal,
            languageCode: languageCode ?? (isGlobal ? this.configService.defaultLanguageCode : undefined),
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            currencyCode,
            session,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
    }

    /**
     * @description
     * Creates a new RequestContext based on an Express request object. This is used internally
     * in the API layer by the AuthGuard, and creates the RequestContext which is then passed
     * to all resolvers & controllers.
     */
    async fromRequest(
        req: Request,
        info?: GraphQLResolveInfo,
        requiredPermissions?: Permission[],
        session?: CachedSession,
    ): Promise<RequestContext> {
        const channelToken = this.getChannelToken(req);
        const channel = await this.channelService.getChannelFromToken(channelToken);
        const scope = await this.getStoreMirror(channel);
        const apiType = getApiType(info);

        const hasOwnerPermission = !!requiredPermissions && requiredPermissions.includes(Permission.Owner);
        const languageCode = this.getLanguageCode(req, channel, scope);
        const currencyCode = this.getCurrencyCode(req, channel);
        const user = session && session.user;
        const isAuthorized = this.userHasRequiredPermissionsOnChannel(requiredPermissions, channel, user);
        const authorizedAsOwnerOnly = !isAuthorized && hasOwnerPermission;
        const translationFn = (req as any).t;
        return new RequestContext({
            req,
            apiType,
            channel,
            ...scope,
            languageCode,
            acceptedLanguageCodes: this.getAcceptedLanguageCodes(req),
            currencyCode,
            session,
            isAuthorized,
            authorizedAsOwnerOnly,
            translationFn,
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
     * of its Channel's id, which the mirror shares. They come from the same per-process cache as a
     * request's, so this queries the database at most once per Channel and cache period. A global
     * context gets no scope. A Store without its Market or SalesChannel throws an error, as in
     * `create()`: the mirror is complete after startup, so a missing row is a data error.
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
        if (ctx.isGlobal || scopeId == null) {
            return ctx;
        }
        // TODO(v4-channels P11-2): this loads the Market and SalesChannel which mirror the Store,
        // and ignores the serialized _market and _salesChannel ids, which are the same under the
        // mirror. Once they can differ, load each by its own id; there are no loaders for that yet.
        const scope = await this.getStoreMirror(ctx.channel, ctx, scopeId);
        // The full rows, in the language and currency the job was enqueued with
        return ctx.copy(ctx.channel, scope, { keepCurrencyAndLanguage: true }) as T;
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the given Channel and to its Store, Market and
     * SalesChannel. This is the way to re-scope a context to another Channel, for example to act
     * on an Order in its own Channel, or to create a seller's Order from an aggregate Order.
     *
     * The Store, Market and SalesChannel are loaded through the context's transaction, so a
     * Channel created or changed in it is found. A Channel with an id but no Store, Market or
     * SalesChannel throws an error.
     *
     * While Channel still exists, a global context is in the default Channel, so a copy for
     * another Channel is not global, and gets that Channel's Store, Market and SalesChannel. A
     * copy for the default Channel stays global, and a global context without a Store keeps none
     * in it.
     *
     * By default the copy switches to the Channel's default language and currency. Pass
     * `{ keepCurrencyAndLanguage: true }` to keep the context's own, as a seller's Order must keep
     * the buyer's currency.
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
        options?: { keepCurrencyAndLanguage?: boolean },
    ): Promise<T> {
        // A global context without a Store is in the default Channel, and stays without one there
        const keepsNoStore = ctx.isGlobal && !ctx.store && idsAreEqual(channel.id, ctx.channelId);
        const scope = keepsNoStore ? undefined : await this.getStoreMirror(channel, ctx);
        return ctx.copy(channel, scope, options) as T;
    }

    /**
     * @description
     * Returns a copy of the context, scoped to the Channel the Order belongs to and to its Store,
     * Market and SalesChannel, as {@link RequestContextService.forChannel} does. It keeps the
     * transaction, user and session of the given context.
     *
     * Every Order is also assigned to the default Channel, so an Administrator working in the
     * default Channel can settle, fulfil, modify or cancel Orders of any Channel. Stock decisions
     * (which StockLocations apply, whether inventory is tracked) must follow the Order's own
     * Channel, not the Channel of whoever triggers the action.
     *
     * The Order's Channel is its non-default Channel. If a plugin has assigned the Order to several
     * non-default Channels, the one with the lowest id is used, so the choice is stable. The
     * default Channel is used when it is the only one (e.g. a multivendor aggregate Order). The
     * context itself is returned when it is already in that Channel, or the Order has no Channel.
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
        if (!order?.channels?.length) {
            return ctx;
        }
        const nonDefault = order.channels
            .filter(c => c.code !== DEFAULT_CHANNEL_CODE)
            .sort((a, b) => compareIdsForLockOrder(a.id, b.id));
        const orderChannel = nonDefault[0] ?? order.channels.find(c => c.code === DEFAULT_CHANNEL_CODE);
        if (!orderChannel || idsAreEqual(orderChannel.id, ctx.channelId)) {
            return ctx;
        }
        const channel = await this.channelService.getChannelFromToken(ctx, orderChannel.token);
        return this.forChannel(ctx, channel);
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

    private getChannelToken(req: Request<any, any, any, { [key: string]: any }>): string {
        const tokenKey = this.configService.apiOptions.channelTokenKey;
        let channelToken = '';

        if (req && req.query && req.query[tokenKey]) {
            channelToken = req.query[tokenKey];
        } else if (req && req.headers && req.headers[tokenKey]) {
            channelToken = req.headers[tokenKey] as string;
        }
        return channelToken;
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
            scope.store?.defaultLanguageCode ??
            // While Channel still exists, a Channel without a mirrored Store keeps its own default
            channel.defaultLanguageCode ??
            this.configService.defaultLanguageCode
        );
    }

    private getAcceptedLanguageCodes(req: Request | undefined): LanguageCode[] {
        return parseAcceptLanguage(req?.headers?.['accept-language']);
    }

    private getCurrencyCode(req: Request, channel: Channel): CurrencyCode | undefined {
        const queryCurrencyCode = req.query && (req.query.currencyCode as CurrencyCode);
        if (queryCurrencyCode && !channel.availableCurrencyCodes.includes(queryCurrencyCode)) {
            throw new UserInputError('error.currency-not-available-in-channel', {
                currencyCode: queryCurrencyCode,
            });
        }
        return queryCurrencyCode ?? channel.defaultCurrencyCode;
    }

    /**
     * TODO: Deprecate and remove, since this function is now handled internally in the RequestContext.
     * @private
     */
    private userHasRequiredPermissionsOnChannel(
        permissions: Permission[] = [],
        channel?: Channel,
        user?: CachedSessionUser,
    ): boolean {
        if (!user || !channel) {
            return false;
        }
        if (user.globalPermissions && this.arraysIntersect(user.globalPermissions, permissions)) {
            return true;
        }
        const permissionsOnChannel = user.channelPermissions.find(c => idsAreEqual(c.id, channel.id));
        if (permissionsOnChannel) {
            return this.arraysIntersect(permissionsOnChannel.permissions, permissions);
        }
        return false;
    }

    /**
     * Returns true if any element of arr1 appears in arr2.
     */
    private arraysIntersect<T>(arr1: T[], arr2: T[]): boolean {
        return arr1.reduce((intersects, role) => {
            return intersects || arr2.includes(role);
        }, false as boolean);
    }
}
