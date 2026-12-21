import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { VerifyCustomerAccountResult } from '@vendure/common/lib/generated-shop-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { ErrorResultUnion, isGraphQlErrorResult } from '../../common/error/error-result';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../common/error/errors';
import {
    IdentifierChangeTokenExpiredError,
    IdentifierChangeTokenInvalidError,
    InvalidCredentialsError,
    MissingPasswordError,
    PasswordAlreadySetError,
    PasswordResetTokenExpiredError,
    PasswordResetTokenInvalidError,
    PasswordValidationError,
    VerificationTokenExpiredError,
    VerificationTokenInvalidError,
} from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual, isEmailAddressLike, normalizeEmailAddress } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { getActivePoolId } from '../../connection/scope/pool-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { NativeAuthenticationMethod } from '../../entity/authentication-method/native-authentication-method.entity';
import { User } from '../../entity/user/user.entity';
import { PasswordCipher } from '../helpers/password-cipher/password-cipher';
import { VerificationTokenGenerator } from '../helpers/verification-token-generator/verification-token-generator';

/**
 * @description
 * Contains methods relating to {@link User} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class UserService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private passwordCipher: PasswordCipher,
        private verificationTokenGenerator: VerificationTokenGenerator,
        private moduleRef: ModuleRef,
    ) {}

    async getUserById(ctx: RequestContext, userId: ID): Promise<User | undefined> {
        return this.connection
            .getRepository(ctx, User)
            .findOne({
                where: { id: userId },
                relations: {
                    authenticationMethods: true,
                },
            })
            .then(result => result ?? undefined);
    }

    /**
     * @description
     * Finds a User by email address. Customer Users are looked up in a {@link CustomerPool}: the
     * pool of the active Store unless `poolId` is given. Administrator Users are not scoped.
     */
    async getUserByEmailAddress(
        ctx: RequestContext,
        emailAddress: string,
        userType?: 'administrator' | 'customer',
        poolId?: ID,
    ): Promise<User | undefined> {
        const entity = userType ?? (ctx.apiType === 'admin' ? 'administrator' : 'customer');
        const table = `${this.configService.dbConnectionOptions.entityPrefix ?? ''}${entity}`;

        const qb = this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .innerJoin(table, table, `${table}.userId = user.id`)
            .leftJoinAndSelect('user.authenticationMethods', 'authenticationMethods')
            .where('user.deletedAt IS NULL');

        if (entity === 'customer') {
            // Customer identity is scoped by pool: the same email address can belong to a different
            // Customer (and User) in another pool. Administrators are not scoped.
            qb.andWhere(`${table}.poolId = :poolId`, {
                poolId: poolId ?? (await getActivePoolId(ctx, this.connection)),
            });
        }

        if (isEmailAddressLike(emailAddress)) {
            qb.andWhere('LOWER(user.identifier) = :identifier', {
                identifier: normalizeEmailAddress(emailAddress),
            });
        } else {
            qb.andWhere('user.identifier = :identifier', {
                identifier: emailAddress,
            });
        }
        return qb.getOne().then(result => result ?? undefined);
    }

    /**
     * @description
     * Creates a new customer User using the {@link NativeAuthenticationStrategy}. The
     * Customer role's permissions are derived from the Customer's store memberships at
     * permission-resolution time, so no role bookkeeping happens here.
     */
    async createCustomerUser(
        ctx: RequestContext,
        identifier: string,
        password?: string,
    ): Promise<User | PasswordValidationError> {
        const user = new User();
        user.identifier = normalizeEmailAddress(identifier);
        const addNativeAuthResult = await this.addNativeAuthenticationMethod(ctx, user, identifier, password);
        if (isGraphQlErrorResult(addNativeAuthResult)) {
            return addNativeAuthResult;
        }
        return this.connection.getRepository(ctx, User).save(addNativeAuthResult);
    }

    /**
     * @description
     * Adds a new {@link NativeAuthenticationMethod} to the User. If the {@link AuthOptions} `requireVerification`
     * is set to `true` (as is the default), the User will be marked as unverified until the email verification
     * flow is completed.
     */
    async addNativeAuthenticationMethod(
        ctx: RequestContext,
        user: User,
        identifier: string,
        password?: string,
    ): Promise<User | PasswordValidationError> {
        const checkUser = user.id != null && (await this.getUserById(ctx, user.id));
        if (checkUser) {
            if (
                !!checkUser.authenticationMethods.find(
                    (m): m is NativeAuthenticationMethod => m instanceof NativeAuthenticationMethod,
                )
            ) {
                // User already has a NativeAuthenticationMethod registered, so just return.
                return user;
            }
        }
        const authenticationMethod = new NativeAuthenticationMethod();
        if (this.configService.authOptions.requireVerification) {
            authenticationMethod.verificationToken =
                await this.verificationTokenGenerator.generateVerificationToken(ctx);
            user.verified = false;
        } else {
            user.verified = true;
        }
        if (password) {
            const passwordValidationResult = await this.validatePassword(ctx, password);
            if (passwordValidationResult !== true) {
                return passwordValidationResult;
            }
            authenticationMethod.passwordHash = await this.passwordCipher.hash(password);
        } else {
            authenticationMethod.passwordHash = '';
        }
        authenticationMethod.identifier = normalizeEmailAddress(identifier);
        authenticationMethod.user = user;
        await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(authenticationMethod);
        user.authenticationMethods = [...(user.authenticationMethods ?? []), authenticationMethod];
        return user;
    }

    /**
     * @description
     * Adds an unactivated {@link NativeAuthenticationMethod} (empty password, pending
     * `verificationToken`) to an existing User, without altering the User's `verified` state.
     *
     * If the User already carries a native credential with a pending `verificationToken`, a fresh one
     * is issued for it instead. This lets the mailbox owner restart the flow when the first message
     * was lost or its token has expired.
     *
     * The guarantee this method makes is that it never stores a password. A password already on the
     * credential is left as it is, and the `password` argument is discarded.
     *
     * This is used when a native credential is being registered against an account that already
     * exists via another authentication method (e.g. an external/SSO strategy). The credential is
     * left without a password so that it can only be activated by whoever controls the email
     * address, via the verification flow. Storing a caller-supplied password here would allow an
     * unauthenticated account takeover (GHSA-wr5h-x3x6-4h23).
     *
     * If a `password` is supplied it is validated and hashed, but the hash is deliberately NOT
     * stored. Doing the same work as a brand-new registration keeps this path indistinguishable from
     * one, both in its error result and in how long it takes, so it does not become an
     * account-existence oracle.
     */
    async addUnactivatedNativeAuthenticationMethod(
        ctx: RequestContext,
        user: User,
        identifier: string,
        password?: string,
    ): Promise<User | PasswordValidationError> {
        if (password) {
            const passwordValidationResult = await this.validatePassword(ctx, password);
            if (passwordValidationResult !== true) {
                return passwordValidationResult;
            }
            // The hash is thrown away, but it is still computed so that this branch costs the same as
            // a brand-new registration. Skipping it would make the response time of
            // `registerCustomerAccount` a reliable oracle for whether an account already exists,
            // since hashing dominates the cost of the request.
            await this.passwordCipher.hash(password);
        }
        if (!user.authenticationMethods && user.id != null) {
            // Work on the caller's User from here on, so the object we mutate is the one that is
            // returned and carried by the AccountRegistrationEvent. Load the relation first if the
            // caller did not.
            const reloaded = await this.getUserById(ctx, user.id);
            user.authenticationMethods = reloaded?.authenticationMethods ?? [];
        }
        const existingNativeMethod = user.authenticationMethods?.find(
            (m): m is NativeAuthenticationMethod => m instanceof NativeAuthenticationMethod,
        );
        if (existingNativeMethod) {
            if (existingNativeMethod.verificationToken != null) {
                // The credential exists but was never activated, so re-issue its token rather than
                // leaving the mailbox owner with no way to restart the flow.
                existingNativeMethod.verificationToken =
                    await this.verificationTokenGenerator.generateVerificationToken(ctx);
                // The stored password, if any, is left alone. Such a hash is the customer's own, so
                // wiping it here would lock them out (GHSA-wr5h-x3x6-4h23).
                await this.connection
                    .getRepository(ctx, NativeAuthenticationMethod)
                    .save(existingNativeMethod);
            }
            return user;
        }
        const authenticationMethod = new NativeAuthenticationMethod();
        authenticationMethod.verificationToken =
            await this.verificationTokenGenerator.generateVerificationToken(ctx);
        authenticationMethod.passwordHash = '';
        authenticationMethod.identifier = normalizeEmailAddress(identifier);
        authenticationMethod.user = user;
        await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(authenticationMethod);
        user.authenticationMethods = [...(user.authenticationMethods ?? []), authenticationMethod];
        return user;
    }

    /**
     * @description
     * Returns `true` if the User's native credential is waiting to be activated: it carries a
     * `verificationToken` and holds no password, so nobody can log in with it. This is the state left
     * by {@link UserService.addUnactivatedNativeAuthenticationMethod}.
     *
     * A verified account can also carry a `verificationToken` beside a real password, because
     * `resetPasswordByToken` in earlier releases set `verified` without clearing the token. That
     * credential works, so this returns `false` for it (GHSA-wr5h-x3x6-4h23).
     *
     * The `passwordHash` column is `select: false`, so it takes a query of its own to answer this.
     *
     * @internal
     */
    async nativeCredentialAwaitsActivation(ctx: RequestContext, userId: ID): Promise<boolean> {
        const user = await this.getUserWithPasswordHash(ctx, userId);
        const nativeAuthMethod = user?.getNativeAuthenticationMethod(false);
        if (!nativeAuthMethod) {
            return false;
        }
        return nativeAuthMethod.verificationToken != null && !nativeAuthMethod.passwordHash;
    }

    /**
     * @description
     * Creates a new verified User using the {@link NativeAuthenticationStrategy}.
     */
    async createAdminUser(ctx: RequestContext, identifier: string, password: string): Promise<User> {
        const user = new User({
            identifier: normalizeEmailAddress(identifier),
            verified: true,
        });
        const authenticationMethod = await this.connection
            .getRepository(ctx, NativeAuthenticationMethod)
            .save(
                new NativeAuthenticationMethod({
                    identifier: normalizeEmailAddress(identifier),
                    passwordHash: await this.passwordCipher.hash(password),
                }),
            );
        user.authenticationMethods = [authenticationMethod];
        return this.connection.getRepository(ctx, User).save(user);
    }

    /**
     * @description
     * Creates the User of an Administrator who is invited rather than given a password. The User is
     * unverified and has no authentication method: the {@link AuthenticationStrategy} which sends
     * the invite adds one in its `inviteAdministrator()` method.
     *
     * @since 3.9.0
     */
    createInvitedAdminUser(ctx: RequestContext, identifier: string): Promise<User> {
        const user = new User({
            identifier: normalizeEmailAddress(identifier),
            verified: false,
            authenticationMethods: [],
        });
        return this.connection.getRepository(ctx, User).save(user);
    }

    /**
     * @description
     * Creates a new User which will be responsible for the permissions of an API-Key.
     *
     * IMPORTANT: The caller is responsible for granting the User its Roles via
     * {@link RoleAssignmentService} before a session is created for it.
     */
    createApiKeyUser(ctx: RequestContext, identifier: string): Promise<User> {
        return this.connection.getRepository(ctx, User).save(new User({ identifier }));
    }

    async softDelete(ctx: RequestContext, userId: ID) {
        // Dynamic import to avoid the circular dependency of SessionService
        await this.moduleRef
            .get((await import('./session.service.js')).SessionService)
            .deleteSessionsByUser(ctx, new User({ id: userId }));
        await this.connection.getEntityOrThrow(ctx, User, userId);
        await this.connection.getRepository(ctx, User).update({ id: userId }, { deletedAt: new Date() });
    }

    /**
     * @description
     * Enables or disables the User. A disabled User cannot log in. Disabling also deletes the
     * User's sessions, so that it is logged out at once. ApiKeys are not affected, as for a
     * soft-deleted User.
     *
     * This method does not check that the User is not the active user, or that an enabled
     * SuperAdmin remains. To disable an Administrator, use {@link AdministratorService.update},
     * which checks both.
     *
     * @since 4.0.0
     */
    async setEnabled(ctx: RequestContext, userId: ID, enabled: boolean): Promise<void> {
        const user = await this.connection.getEntityOrThrow(ctx, User, userId);
        if (user.enabled === enabled) {
            return;
        }
        await this.connection.getRepository(ctx, User).update({ id: userId }, { enabled });
        if (!enabled) {
            // Dynamic import to avoid the circular dependency of SessionService
            await this.moduleRef
                .get((await import('./session.service.js')).SessionService)
                .deleteSessionsByUser(ctx, new User({ id: userId }));
        }
    }

    /**
     * @description
     * Sets the {@link NativeAuthenticationMethod} `verificationToken` as part of the User email verification
     * flow.
     */
    async setVerificationToken(ctx: RequestContext, user: User): Promise<User> {
        const nativeAuthMethod = user.getNativeAuthenticationMethod();
        nativeAuthMethod.verificationToken =
            await this.verificationTokenGenerator.generateVerificationToken(ctx);
        user.verified = false;
        await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
        return this.connection.getRepository(ctx, User).save(user);
    }

    /**
     * @description
     * Verifies a verificationToken by looking for a User which has previously had it set using the
     * `setVerificationToken()` method, and checks that the token is valid and has not expired.
     *
     * If valid, the User will be set to `verified: true`.
     */
    async verifyUserByToken(
        ctx: RequestContext,
        verificationToken: string,
        password?: string,
    ): Promise<ErrorResultUnion<VerifyCustomerAccountResult, User>> {
        const user = await this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .leftJoin('user.authenticationMethods', 'authenticationMethod')
            .addSelect('aums.passwordHash')
            .where('authenticationMethod.verificationToken = :verificationToken', { verificationToken })
            .getOne();
        if (user) {
            const isTokenValid = await this.verificationTokenGenerator.verifyVerificationToken(
                ctx,
                verificationToken,
            );
            if (isTokenValid) {
                const nativeAuthMethod = user.getNativeAuthenticationMethod();
                const passwordResult = await this.applyVerificationPassword(ctx, nativeAuthMethod, password);
                if (passwordResult) {
                    return passwordResult;
                }
                nativeAuthMethod.verificationToken = null;
                user.verified = true;
                await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
                return this.connection.getRepository(ctx, User).save(user);
            } else {
                return new VerificationTokenExpiredError();
            }
        } else {
            return new VerificationTokenInvalidError();
        }
    }

    /**
     * @description
     * Returns the User whose {@link NativeAuthenticationMethod} has the given `verificationToken`.
     * A soft-deleted User is not returned. Like {@link UserService.getUserByPasswordResetToken},
     * this does not check whether the token has expired, and it does not use the token up.
     *
     * @since 3.9.0
     */
    async getUserByVerificationToken(
        ctx: RequestContext,
        verificationToken: string,
    ): Promise<User | undefined> {
        const user = await this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .leftJoin('user.authenticationMethods', 'authenticationMethod')
            .where('authenticationMethod.verificationToken = :verificationToken', { verificationToken })
            .andWhere('user.deletedAt IS NULL')
            .getOne();
        return user ?? undefined;
    }

    /**
     * @description
     * Marks a User as `verified`. Unlike {@link UserService.verifyUserByToken}, no verification
     * token is required, so this is the route for a verification an administrator performs on the
     * account holder's behalf. Clears any pending `verificationToken`, so
     * `refreshCustomerVerification` will no longer issue a new one.
     *
     * The `password` argument follows the same rules as in `verifyUserByToken`: a
     * {@link NativeAuthenticationMethod} with no `passwordHash` requires one, and a credential
     * which already has one rejects it. A User with no native credential at all is verified only
     * without a `password`, since there is nothing to set it on.
     *
     * `verified` is not checked before the credential is written, so a User which is already
     * verified but whose credential has no `passwordHash` gets one here. That is the state
     * {@link UserService.addUnactivatedNativeAuthenticationMethod} leaves behind, and activating it
     * is otherwise reserved for whoever controls the email address (GHSA-wr5h-x3x6-4h23). This
     * route is therefore only safe behind the `UpdateCustomer` permission.
     *
     * @since 3.8.0
     */
    async verifyUserWithoutToken(
        ctx: RequestContext,
        userId: ID,
        password?: string,
    ): Promise<User | MissingPasswordError | PasswordAlreadySetError | PasswordValidationError> {
        const user = await this.getUserWithPasswordHash(ctx, userId);
        if (!user) {
            throw new EntityNotFoundError('User', userId);
        }
        const nativeAuthMethod = user.getNativeAuthenticationMethod(false);
        if (nativeAuthMethod) {
            const passwordResult = await this.applyVerificationPassword(ctx, nativeAuthMethod, password);
            if (passwordResult) {
                return passwordResult;
            }
            nativeAuthMethod.verificationToken = null;
            await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
        } else if (password) {
            throw new UserInputError('error.cannot-set-password-without-native-credential');
        }
        user.verified = true;
        return this.connection.getRepository(ctx, User).save(user);
    }

    /**
     * Writes the `password` argument of a verification flow onto the given native credential as a
     * hash. The credential is mutated in place and left unsaved, so the caller saves it on success
     * and discards it on the ErrorResult this returns.
     *
     * A credential with an empty `passwordHash` can never be used to log in, since
     * `NativeAuthenticationStrategy` rejects an empty stored hash, so verifying one without a
     * password leaves the account verified and unusable. A credential which already has a password
     * rejects a new one, so that neither verification flow can overwrite it.
     */
    private async applyVerificationPassword(
        ctx: RequestContext,
        nativeAuthMethod: NativeAuthenticationMethod,
        password?: string,
    ): Promise<MissingPasswordError | PasswordAlreadySetError | PasswordValidationError | undefined> {
        if (!password) {
            return nativeAuthMethod.passwordHash ? undefined : new MissingPasswordError();
        }
        if (nativeAuthMethod.passwordHash) {
            return new PasswordAlreadySetError();
        }
        const passwordValidationResult = await this.validatePassword(ctx, password);
        if (passwordValidationResult !== true) {
            return passwordValidationResult;
        }
        nativeAuthMethod.passwordHash = await this.passwordCipher.hash(password);
        return undefined;
    }

    /**
     * Loads a User with the `passwordHash` of its authentication methods. That column is
     * `select: false`, so it takes a query of its own to read.
     */
    private getUserWithPasswordHash(ctx: RequestContext, userId: ID): Promise<User | null> {
        return this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .addSelect('aums.passwordHash')
            .where('user.id = :userId', { userId })
            .getOne();
    }

    /**
     * @description
     * Sets the {@link NativeAuthenticationMethod} `passwordResetToken` as part of the User password reset
     * flow. Returns `undefined` and sets no token if no User has the email address, or the User is
     * disabled.
     */
    async setPasswordResetToken(ctx: RequestContext, emailAddress: string): Promise<User | undefined> {
        const user = await this.getUserByEmailAddress(ctx, emailAddress);
        // A disabled User gets no token, so the caller answers as for an unknown email address
        if (!user?.enabled) {
            return;
        }
        return this.setPasswordResetTokenForUser(ctx, user);
    }

    /**
     * @description
     * Sets the {@link NativeAuthenticationMethod} `passwordResetToken` on the given User, which must be
     * loaded with its `authenticationMethods`. Returns `undefined` if the User has no
     * NativeAuthenticationMethod.
     *
     * @since 3.9.0
     */
    async setPasswordResetTokenForUser(ctx: RequestContext, user: User): Promise<User | undefined> {
        const nativeAuthMethod = user.getNativeAuthenticationMethod(false);
        if (!nativeAuthMethod) {
            return undefined;
        }
        nativeAuthMethod.passwordResetToken =
            await this.verificationTokenGenerator.generateVerificationToken(ctx);
        await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
        return user;
    }

    /**
     * @description
     * Returns the User whose {@link NativeAuthenticationMethod} has the given `passwordResetToken` set,
     * as a result of a prior call to the `setPasswordResetToken()` method. Note that this method does
     * not check whether the token has expired.
     *
     * @since 3.8.0
     */
    async getUserByPasswordResetToken(
        ctx: RequestContext,
        passwordResetToken: string,
    ): Promise<User | undefined> {
        const user = await this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .leftJoin('user.authenticationMethods', 'authenticationMethod')
            .where('authenticationMethod.passwordResetToken = :passwordResetToken', { passwordResetToken })
            .getOne();
        return user ?? undefined;
    }

    /**
     * @description
     * Verifies a passwordResetToken by looking for a User which has previously had it set using the
     * `setPasswordResetToken()` method, and checks that the token is valid and has not expired.
     *
     * If valid, the User's credentials will be updated with the new password.
     */
    async resetPasswordByToken(
        ctx: RequestContext,
        passwordResetToken: string,
        password: string,
    ): Promise<
        User | PasswordResetTokenExpiredError | PasswordResetTokenInvalidError | PasswordValidationError
    > {
        const user = await this.getUserByPasswordResetToken(ctx, passwordResetToken);
        // A token issued before the User was disabled must not change its password
        if (!user?.enabled) {
            return new PasswordResetTokenInvalidError();
        }
        const passwordValidationResult = await this.validatePassword(ctx, password);
        if (passwordValidationResult !== true) {
            return passwordValidationResult;
        }

        const isTokenValid = await this.verificationTokenGenerator.verifyVerificationToken(
            ctx,
            passwordResetToken,
        );

        if (isTokenValid) {
            const nativeAuthMethod = user.getNativeAuthenticationMethod();
            nativeAuthMethod.passwordHash = await this.passwordCipher.hash(password);
            nativeAuthMethod.passwordResetToken = null;
            // Completing a password reset proves ownership of the identifier (the token was delivered
            // to it), so clear any pending per-credential verification token too, otherwise the login
            // gate would keep the now-owned credential non-authenticatable.
            nativeAuthMethod.verificationToken = null;
            await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
            await this.deleteSessionsAfterPasswordChange(ctx, user.id);
            if (user.verified === false && this.configService.authOptions.requireVerification) {
                // This code path represents an edge-case in which the Customer creates an account,
                // but prior to verifying their email address, they start the password reset flow.
                // Since the password reset flow makes the exact same guarantee as the email verification
                // flow (i.e. the person controls the specified email account), we can also consider it
                // a verification.
                user.verified = true;
            }
            return this.connection.getRepository(ctx, User).save(user);
        } else {
            return new PasswordResetTokenExpiredError();
        }
    }

    /**
     * @description
     * Changes the User identifier without an email verification step, so this should be only used when
     * an Administrator is setting a new email address.
     */
    async changeUserAndNativeIdentifier(ctx: RequestContext, userId: ID, newIdentifier: string) {
        const user = await this.getUserById(ctx, userId);
        if (!user) {
            return;
        }
        const nativeAuthMethod = user.authenticationMethods.find(
            (m): m is NativeAuthenticationMethod => m instanceof NativeAuthenticationMethod,
        );
        if (nativeAuthMethod) {
            // A difference only in case is not a new identifier, so it does not cancel a pending
            // change of the email address. See #5559
            if (normalizeEmailAddress(nativeAuthMethod.identifier) !== normalizeEmailAddress(newIdentifier)) {
                nativeAuthMethod.identifierChangeToken = null;
                nativeAuthMethod.pendingIdentifier = null;
            }
            nativeAuthMethod.identifier = newIdentifier;
            await this.connection
                .getRepository(ctx, NativeAuthenticationMethod)
                .save(nativeAuthMethod, { reload: false });
        }
        user.identifier = newIdentifier;
        await this.connection.getRepository(ctx, User).save(user, { reload: false });
    }

    /**
     * @description
     * Sets the {@link NativeAuthenticationMethod} `identifierChangeToken` as part of the User email address change
     * flow.
     */
    async setIdentifierChangeToken(ctx: RequestContext, user: User): Promise<User> {
        const nativeAuthMethod = user.getNativeAuthenticationMethod();
        nativeAuthMethod.identifierChangeToken =
            await this.verificationTokenGenerator.generateVerificationToken(ctx);
        await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
        return user;
    }

    /**
     * @description
     * Changes the User identifier as part of the storefront flow used by Customers to set a
     * new email address, with the token previously set using the `setIdentifierChangeToken()` method.
     */
    async changeIdentifierByToken(
        ctx: RequestContext,
        token: string,
    ): Promise<
        | { user: User; oldIdentifier: string }
        | IdentifierChangeTokenInvalidError
        | IdentifierChangeTokenExpiredError
    > {
        const user = await this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .leftJoin('user.authenticationMethods', 'authenticationMethod')
            .where('authenticationMethod.identifierChangeToken = :identifierChangeToken', {
                identifierChangeToken: token,
            })
            .getOne();
        if (!user) {
            return new IdentifierChangeTokenInvalidError();
        }
        const isTokenValid = await this.verificationTokenGenerator.verifyVerificationToken(ctx, token);

        if (!isTokenValid) {
            return new IdentifierChangeTokenExpiredError();
        }
        const nativeAuthMethod = user.getNativeAuthenticationMethod();
        const pendingIdentifier = nativeAuthMethod.pendingIdentifier;
        if (!pendingIdentifier) {
            throw new InternalServerError('error.pending-identifier-missing');
        }
        const oldIdentifier = user.identifier;
        user.identifier = pendingIdentifier;
        nativeAuthMethod.identifier = pendingIdentifier;
        nativeAuthMethod.identifierChangeToken = null;
        nativeAuthMethod.pendingIdentifier = null;
        await this.connection
            .getRepository(ctx, NativeAuthenticationMethod)
            .save(nativeAuthMethod, { reload: false });
        await this.connection.getRepository(ctx, User).save(user, { reload: false });
        return { user, oldIdentifier };
    }

    /**
     * @description
     * Updates the password for a User with the {@link NativeAuthenticationMethod}.
     */
    async updatePassword(
        ctx: RequestContext,
        userId: ID,
        currentPassword: string,
        newPassword: string,
    ): Promise<boolean | InvalidCredentialsError | PasswordValidationError> {
        const user = await this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'authenticationMethods')
            .addSelect('authenticationMethods.passwordHash')
            .where('user.id = :id', { id: userId })
            .getOne();
        if (!user) {
            throw new EntityNotFoundError('User', userId);
        }
        const password = newPassword;
        const passwordValidationResult = await this.validatePassword(ctx, password);
        if (passwordValidationResult !== true) {
            return passwordValidationResult;
        }
        const nativeAuthMethod = user.getNativeAuthenticationMethod();
        const matches = await this.passwordCipher.check(currentPassword, nativeAuthMethod.passwordHash);
        if (!matches) {
            return new InvalidCredentialsError({ authenticationError: '' });
        }
        nativeAuthMethod.passwordHash = await this.passwordCipher.hash(newPassword);
        await this.connection
            .getRepository(ctx, NativeAuthenticationMethod)
            .save(nativeAuthMethod, { reload: false });
        await this.deleteSessionsAfterPasswordChange(ctx, userId, { keepCurrentSession: true });
        return true;
    }

    /**
     * @description
     * Logs the User out everywhere after their password has changed, so that a session obtained
     * with the old password stops working. API-key sessions are kept.
     *
     * With `keepCurrentSession`, the session of the request is kept if it belongs to this User, so
     * that a User who changed their own password stays logged in. A password reset should not keep
     * it, because the reset is how a User recovers an account someone else may be using.
     *
     * `updatePassword()` and `resetPasswordByToken()` call this already. Call it after setting a
     * new password hash any other way.
     *
     * @since 3.8.3
     */
    async deleteSessionsAfterPasswordChange(
        ctx: RequestContext,
        userId: ID,
        options: { keepCurrentSession?: boolean } = {},
    ): Promise<void> {
        const exceptSessionToken =
            options.keepCurrentSession && ctx.session && idsAreEqual(ctx.activeUserId, userId)
                ? ctx.session.token
                : undefined;
        // Dynamic import to avoid the circular dependency of SessionService
        await this.moduleRef
            .get((await import('./session.service.js')).SessionService)
            .deleteLoginSessionsByUser(ctx, userId, { exceptSessionToken });
    }

    private async validatePassword(
        ctx: RequestContext,
        password: string,
    ): Promise<true | PasswordValidationError> {
        const passwordValidationResult =
            await this.configService.authOptions.passwordValidationStrategy.validate(ctx, password);
        if (passwordValidationResult !== true) {
            const message =
                typeof passwordValidationResult === 'string'
                    ? passwordValidationResult
                    : 'Password is invalid';
            return new PasswordValidationError({ validationErrorMessage: message });
        } else {
            return true;
        }
    }
}
