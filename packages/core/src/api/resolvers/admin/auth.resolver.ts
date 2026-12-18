import { Args, Context, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    AcceptAdministratorInviteResult,
    AdministratorInviteResult,
    AuthenticationResult,
    MutationAcceptAdministratorInviteArgs,
    MutationAuthenticateArgs,
    MutationLoginArgs,
    MutationRequestPasswordResetArgs,
    MutationResetPasswordArgs,
    NativeAuthenticationResult,
    Permission,
    QueryAdministratorInviteArgs,
    RequestPasswordResetResult,
    ResetPasswordResult,
    Success,
} from '@vendure/common/lib/generated-types';
import { Request, Response } from 'express';

import { isGraphQlErrorResult } from '../../../common/error/error-result';
import {
    AdministratorInviteTokenInvalidError,
    NativeAuthStrategyError,
} from '../../../common/error/generated-graphql-admin-errors';
import { NATIVE_AUTH_STRATEGY_NAME } from '../../../config/auth/native-authentication-strategy';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { RolePermissionResolver } from '../../../service/helpers/role-permission-resolver/role-permission-resolver';
import { AdministratorService } from '../../../service/services/administrator.service';
import { ApiKeyService } from '../../../service/services/api-key.service';
import { AuthService } from '../../../service/services/auth.service';
import { UserService } from '../../../service/services/user.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';
import { BaseAuthResolver, CurrentUserWithScopes } from '../base/base-auth.resolver';

@Resolver()
export class AuthResolver extends BaseAuthResolver {
    constructor(
        authService: AuthService,
        userService: UserService,
        configService: ConfigService,
        administratorService: AdministratorService,
        apiKeyService: ApiKeyService,
        rolePermissionResolver: RolePermissionResolver,
    ) {
        super(
            authService,
            userService,
            administratorService,
            configService,
            apiKeyService,
            rolePermissionResolver,
        );
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    async login(
        @Args() args: MutationLoginArgs,
        @Ctx() ctx: RequestContext,
        @Context('req') req: Request,
        @Context('res') res: Response,
    ): Promise<NativeAuthenticationResult> {
        const nativeAuthStrategyError = this.requireNativeAuthStrategy();
        if (nativeAuthStrategyError) {
            return nativeAuthStrategyError;
        }
        return (await super.baseLogin(args, ctx, req, res)) as AuthenticationResult;
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    async authenticate(
        @Args() args: MutationAuthenticateArgs,
        @Ctx() ctx: RequestContext,
        @Context('req') req: Request,
        @Context('res') res: Response,
    ): Promise<AuthenticationResult> {
        return (await this.authenticateAndCreateSession(ctx, args, req, res)) as AuthenticationResult;
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    logout(
        @Ctx() ctx: RequestContext,
        @Context('req') req: Request,
        @Context('res') res: Response,
    ): Promise<Success> {
        return super.logout(ctx, req, res);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    async requestPasswordReset(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationRequestPasswordResetArgs,
    ): Promise<RequestPasswordResetResult> {
        const nativeAuthStrategyError = this.requireNativeAuthStrategy();
        if (nativeAuthStrategyError) {
            return nativeAuthStrategyError;
        }
        await this.administratorService.requestPasswordReset(ctx, args.emailAddress);
        return { success: true };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    async resetPassword(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationResetPasswordArgs,
        @Context('req') req: Request,
        @Context('res') res: Response,
    ): Promise<ResetPasswordResult | CurrentUserWithScopes> {
        const nativeAuthStrategyError = this.requireNativeAuthStrategy();
        if (nativeAuthStrategyError) {
            return nativeAuthStrategyError;
        }
        const { token, password } = args;
        const resetResult = await this.administratorService.resetPassword(ctx, token, password);
        if (isGraphQlErrorResult(resetResult)) {
            return resetResult;
        }
        const authResult = await super.authenticateAndCreateSession(
            ctx,
            {
                input: {
                    [NATIVE_AUTH_STRATEGY_NAME]: {
                        username: resetResult.identifier,
                        password,
                    },
                },
            },
            req,
            res,
        );
        if (isGraphQlErrorResult(authResult)) {
            // This code path should never be reached, since the password has just
            // been successfully reset for a known Administrator. Throw it so that
            // we have some record of the error if it somehow occurs.
            throw authResult;
        }
        return authResult;
    }

    @Query()
    @Allow(Permission.Public)
    async administratorInvite(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryAdministratorInviteArgs,
    ): Promise<AdministratorInviteResult> {
        if (!this.nativeAuthStrategyIsConfigured()) {
            // Only the native strategy issues invite tokens, so without it no token can match.
            return new AdministratorInviteTokenInvalidError();
        }
        const result = await this.administratorService.findInviteByToken(ctx, args.token);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        return {
            __typename: 'InvitedAdministrator',
            emailAddress: result.emailAddress,
            firstName: result.firstName,
            lastName: result.lastName,
        };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Public)
    async acceptAdministratorInvite(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationAcceptAdministratorInviteArgs,
        @Context('req') req: Request,
        @Context('res') res: Response,
    ): Promise<AcceptAdministratorInviteResult> {
        const nativeAuthStrategyError = this.requireNativeAuthStrategy();
        if (nativeAuthStrategyError) {
            return nativeAuthStrategyError;
        }
        const { token, password } = args;
        const acceptResult = await this.administratorService.acceptInvite(ctx, token, password);
        if (isGraphQlErrorResult(acceptResult)) {
            return acceptResult;
        }
        const authResult = await super.authenticateAndCreateSession(
            ctx,
            {
                input: {
                    [NATIVE_AUTH_STRATEGY_NAME]: {
                        username: acceptResult.identifier,
                        password,
                    },
                },
            },
            req,
            res,
        );
        if (isGraphQlErrorResult(authResult)) {
            // The invite has just been accepted with this password, so signing in cannot fail.
            // Throw so that the transaction rolls back and the error is recorded.
            throw authResult;
        }
        return authResult;
    }

    @Query()
    @Allow(Permission.Authenticated, Permission.Owner)
    me(@Ctx() ctx: RequestContext) {
        return super.me(ctx, 'admin');
    }

    protected nativeAuthStrategyIsConfigured(): boolean {
        return this.configService.authOptions.adminAuthenticationStrategy.some(
            strategy => strategy.name === NATIVE_AUTH_STRATEGY_NAME,
        );
    }

    protected requireNativeAuthStrategy() {
        const { adminAuthenticationStrategy } = this.configService.authOptions;
        if (!this.nativeAuthStrategyIsConfigured()) {
            const authStrategyNames = adminAuthenticationStrategy.map(s => s.name).join(', ');
            const errorMessage =
                'This GraphQL operation requires that the NativeAuthenticationStrategy be configured for the Admin API.\n' +
                `Currently the following AuthenticationStrategies are enabled: ${authStrategyNames}`;
            Logger.error(errorMessage);
            return new NativeAuthStrategyError();
        }
    }
}
