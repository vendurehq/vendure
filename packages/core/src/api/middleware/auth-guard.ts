import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permission } from '@vendure/common/lib/generated-types';
import { Request, Response } from 'express';
import { GraphQLResolveInfo } from 'graphql';
import ms, { type StringValue } from 'ms';
import { IsNull } from 'typeorm';

import { ForbiddenError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { API_KEY_AUTH_STRATEGY_NAME } from '../../config';
import { ConfigService } from '../../config/config.service';
import { Logger, LogLevel } from '../../config/logger/vendure-logger';
import { CachedSession } from '../../config/session-cache/session-cache-strategy';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Customer } from '../../entity/customer/customer.entity';
import { CustomerStoreLinkService } from '../../service/helpers/customer-store-link/customer-store-link.service';
import { RequestContextService } from '../../service/helpers/request-context/request-context.service';
import { getActivePoolId } from '../../service/helpers/utils/pool-scope';
import { ApiKeyService } from '../../service/services/api-key.service';
import { SessionService } from '../../service/services/session.service';
import { extractSessionToken, ExtractTokenResult } from '../common/extract-session-token';
import { ApiType, getApiType } from '../common/get-api-type';
import { isFieldResolver } from '../common/is-field-resolver';
import { parseContext } from '../common/parse-context';
import {
    internal_getRequestContext,
    internal_setRequestContext,
    RequestContext,
} from '../common/request-context';
import { setSessionToken } from '../common/set-session-token';
import { PERMISSIONS_METADATA_KEY } from '../decorators/allow.decorator';

/**
 * @description
 * A guard which:
 *
 * 1. checks for the existence of a valid session token in the request and if found,
 * attaches the current User entity to the request.
 * 2. enforces any permissions required by the target handler (resolver, field resolver or route),
 * and throws a ForbiddenError if those permissions are not present.
 */
@Injectable()
export class AuthGuard implements CanActivate {
    constructor(
        private reflector: Reflector,
        private configService: ConfigService,
        private requestContextService: RequestContextService,
        private sessionService: SessionService,
        private customerStoreLinkService: CustomerStoreLinkService,
        private apiKeyService: ApiKeyService,
        private connection: TransactionalConnection,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { req, res, info } = parseContext(context);
        const targetIsFieldResolver = isFieldResolver(info);
        const permissions = this.reflector.get<Permission[]>(PERMISSIONS_METADATA_KEY, context.getHandler());
        if (targetIsFieldResolver && !permissions) {
            return true;
        }
        const authDisabled = this.configService.authOptions.disableAuth;
        const hasOwnerPermission = !!permissions && permissions.includes(Permission.Owner);
        let requestContext: RequestContext;
        if (targetIsFieldResolver) {
            requestContext = internal_getRequestContext(req);
        } else {
            let session = await this.getSession(req, res, hasOwnerPermission, info);
            if (session && !this.sessionIsValidForApi(session, getApiType(info))) {
                // The session belongs to a different API. Continue as if the request were
                // unauthenticated, so that public operations still work while permission-gated ones are
                // denied. The session token itself is left alone: both APIs share a session cookie by
                // default, so clearing it here would log the user out of the API they belong to.
                session = undefined;
            }
            requestContext = await this.requestContextService.fromRequest(req, info, permissions, session);
            if (session && !this.impersonationIsValidInStore(session, requestContext)) {
                // As for a session of another API: the request continues without the session, and
                // the token is left alone. This happens before the visit could link the Customer
                // to the Store.
                session = undefined;
                requestContext = await this.requestContextService.fromRequest(req, info, permissions);
            }

            const updatedSession = await this.setActiveChannel(requestContext, session);
            if (updatedSession) {
                // The visit may just have assigned the customer to the active Channel, which
                // changes their permissions, so the RequestContext is rebuilt from the
                // freshly-serialized session rather than the stale one.
                requestContext = await this.requestContextService.fromRequest(
                    req,
                    info,
                    permissions,
                    updatedSession,
                );
            }
            const sessionOfOtherPool = await this.withoutCustomerOfOtherPool(
                requestContext,
                updatedSession ?? session,
            );
            if (sessionOfOtherPool) {
                requestContext = await this.requestContextService.fromRequest(
                    req,
                    info,
                    permissions,
                    sessionOfOtherPool,
                );
            }
            internal_setRequestContext(req, requestContext, context);
        }

        if (authDisabled) {
            return true;
        }
        const strategy = this.configService.authOptions.entityAccessControlStrategy;
        const isAllowed = await strategy.canAccess(requestContext, permissions ?? []);
        if (!isAllowed) {
            throw new ForbiddenError(LogLevel.Verbose);
        }
        await strategy.prepareAccessControl?.(requestContext);
        return true;
    }

    /**
     * The rule: the Admin API accepts a session only if the session was created for the Admin API.
     *
     * When the same AuthenticationStrategy is registered on both APIs, a Shop API `authenticate` call
     * can create a session for a User who is an administrator. Without this check that token would
     * carry the administrator's permissions into every Admin API resolver.
     *
     * The check runs on the Admin API only. The Shop API accepts a session whichever API created it,
     * because both APIs share a session cookie by default and a symmetric rule would log an
     * administrator out of a same-origin storefront.
     *
     * REST routes (apiType 'custom') are not checked either. A REST request cannot say which API it
     * belongs to, and customers use `@Allow`-gated REST routes. The residual gap: a plugin REST route
     * gated by an administrator permission still accepts a Shop-created administrator session. Core
     * ships no such route. Plugin authors who add one must check `ctx.session.apiType` themselves.
     */
    private sessionIsValidForApi(session: CachedSession, apiType: ApiType): boolean {
        if (apiType !== 'admin' || this.configService.authOptions.disableAuth) {
            return true;
        }
        if (!session.user) {
            // Anonymous sessions carry no permissions.
            return true;
        }
        if (session.authenticationStrategy === API_KEY_AUTH_STRATEGY_NAME && session.apiType == null) {
            // API-Keys issued before this column existed keep working without a rotation. New and
            // recovered API-Key sessions record the API they were created on and go through the
            // normal check.
            return true;
        }
        // A null apiType means the session was created before this column existed. Those are rejected,
        // otherwise a session created on the Shop API before the upgrade would stay replayable for the
        // rest of its sessionDuration. Administrators log in again once.
        return session.apiType === 'admin';
    }

    /**
     * An impersonation session which is bound to a Store is accepted only in that Store. The
     * administrator's permission may cover that Store only, while the Customer's own sessions are
     * valid in every Store of the Customer's pool.
     */
    private impersonationIsValidInStore(session: CachedSession, requestContext: RequestContext): boolean {
        if (session.impersonatingAdministratorId == null || session.impersonationStoreId == null) {
            return true;
        }
        return idsAreEqual(session.impersonationStoreId, requestContext.store?.id);
    }

    /**
     * Sets the session's active Channel to the current request's Channel where they differ,
     * linking the active customer to the Channel's Store first where appropriate. Returns the
     * updated serialized session (whose user permissions reflect a fresh assignment), or
     * undefined if no update was needed.
     */
    private async setActiveChannel(
        requestContext: RequestContext,
        session?: CachedSession,
    ): Promise<CachedSession | undefined> {
        if (!session) {
            return;
        }
        // In case the session does not have an activeChannelId or the activeChannelId
        // does not correspond to the current channel, the activeChannelId on the session is set
        const activeChannelShouldBeSet =
            // TODO(v4-channels P3-4): the Shop API session's active Channel becomes its SalesChannel; Admin API Store and Seller headers name the scope per request.
            !session.activeChannelId || session.activeChannelId !== requestContext.channelId;
        if (!activeChannelShouldBeSet) {
            return;
        }
        if (requestContext.activeUserId) {
            await this.customerStoreLinkService.tryLinkToActiveStore(requestContext);
        }
        // TODO(v4-channels P5-2): a visit assigns the Customer to the Channel and stores it on the session; the Customer-Store link replaces both.
        return this.sessionService.setActiveChannel(session, requestContext.channel);
    }

    /**
     * A customer User's session is only logged in in Stores of its Customer's pool. In a Store of
     * another pool the same email address may be a different Customer, so the session is treated
     * as anonymous: it keeps its token and active order, but has no active User. Returns
     * the anonymous view of the session, or undefined if the session may be used as it is.
     */
    private async withoutCustomerOfOtherPool(
        requestContext: RequestContext,
        session?: CachedSession,
    ): Promise<CachedSession | undefined> {
        if (!session?.user || requestContext.apiType === 'admin') {
            return;
        }
        let customerPoolId = session.user.customerPoolId;
        if (customerPoolId === undefined) {
            // Cached before the field existed: look it up rather than let the session through.
            const customer = await this.connection.rawConnection.getRepository(Customer).findOne({
                where: { user: { id: session.user.id }, deletedAt: IsNull() },
                select: { id: true, poolId: true },
            });
            customerPoolId = customer?.poolId ?? null;
        }
        if (customerPoolId === null) {
            return;
        }
        if (idsAreEqual(customerPoolId, await getActivePoolId(requestContext, this.connection))) {
            return;
        }
        return { ...session, user: undefined };
    }

    private async getSession(
        req: Request,
        res: Response,
        hasOwnerPermission: boolean,
        info?: GraphQLResolveInfo,
    ): Promise<CachedSession | undefined> {
        const sessionToken = extractSessionToken(
            req,
            this.configService.authOptions.tokenMethod,
            this.configService.authOptions.apiKeyHeaderKey,
        );

        let serializedSession: CachedSession | undefined;
        if (sessionToken?.token) {
            serializedSession = await this.getSessionFromToken(req, sessionToken, info);
            if (serializedSession) {
                return serializedSession;
            }

            // if there is a token but it cannot be validated to a Session,
            // then the token is no longer valid and should be unset.
            setSessionToken({
                req,
                res,
                authOptions: this.configService.authOptions,
                rememberMe: false,
                sessionToken: '',
            });
        }

        if (hasOwnerPermission && !serializedSession) {
            serializedSession = await this.sessionService.createAnonymousSession();
            setSessionToken({
                sessionToken: serializedSession.token,
                rememberMe: true,
                authOptions: this.configService.authOptions,
                req,
                res,
            });
        }
        return serializedSession;
    }

    private async getSessionFromToken(
        req: Request,
        extracted: ExtractTokenResult,
        info?: GraphQLResolveInfo,
    ): Promise<CachedSession | undefined> {
        if (extracted.method !== 'api-key') {
            return this.sessionService.getSessionFromToken(extracted.token);
        }

        const strategy = this.apiKeyService.getApiKeyStrategyByApiType(getApiType(info));
        const parseResult = strategy.parse(extracted.token);
        if (!parseResult) {
            return;
        }

        const ctx = await this.requestContextService.fromRequest(req, info);

        const apiKey = await this.apiKeyService.findOneByLookupId(ctx, parseResult.lookupId, ['user']);
        if (!apiKey) {
            return;
        }
        // A key which authenticates as a disabled User is refused, as a login of that User is. This
        // only concerns a key created for an existing User (see ApiKeyService.create): a key's own
        // User is never disabled. The state of the key's owner is not checked, on the assumption
        // that a key is a credential of the store and not a personal token of the Administrator who
        // created it. Disabling an Administrator therefore leaves the keys they created working, as
        // before `User.enabled` existed.
        if (!apiKey.user.enabled) {
            return;
        }

        const isHashMatching = await strategy.hashingStrategy.check(extracted.token, apiKey.apiKeyHash);
        if (!isHashMatching) {
            return;
        }

        const lastUsedThreshold = new Date(
            Date.now() -
                (typeof strategy.lastUsedAtUpdateInterval === 'string'
                    ? ms(strategy.lastUsedAtUpdateInterval as StringValue)
                    : strategy.lastUsedAtUpdateInterval),
        );
        if (!apiKey.lastUsedAt || apiKey.lastUsedAt < lastUsedThreshold) {
            this.apiKeyService
                .updateLastUsedAtByLookupId(apiKey.lookupId)
                // Update the lastUsedAt timestamp in the background, we don't want to hold up the request
                .catch(err =>
                    Logger.error(
                        `Failed to update lastUsedAt for ApiKey with lookupId ${parseResult.lookupId}`,
                        undefined,
                        err?.stack,
                    ),
                );
        }

        const session = await this.sessionService.getSessionFromToken(apiKey.apiKeyHash);
        if (session) {
            return session;
        }

        // At this point we may assert:
        // 1. The token came from the api-key header
        // 2. The hash matches
        // 3. There is no session
        // We can conclude that the API-Key is actually broken.
        // For example someone could have deleted the session manually in the DB.
        // We must create a new session, otherwise the API-Key is unusable.
        // The recovered session records the API the key belongs to, not the API it was presented on,
        // so one Shop API call cannot take an Admin API key's access away. Keys created before the
        // column existed were created on the Admin API, the only API on which core exposes createApiKey.
        await this.sessionService.createNewAuthenticatedSession(
            ctx,
            apiKey.user,
            API_KEY_AUTH_STRATEGY_NAME,
            apiKey.apiKeyHash,
            apiKey.apiType ?? 'admin',
        );

        return this.sessionService.getSessionFromToken(apiKey.apiKeyHash);
    }
}
