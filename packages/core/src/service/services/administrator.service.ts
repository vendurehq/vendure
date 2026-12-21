import { Injectable } from '@nestjs/common';
import {
    AdministratorInviteStatus,
    CreateAdministratorInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateAdministratorInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { Instrument } from '../../common';
import { isGraphQlErrorResult } from '../../common/error/error-result';
import {
    EntityNotFoundError,
    IllegalOperationError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import {
    AdministratorInviteTokenExpiredError,
    AdministratorInviteTokenInvalidError,
    PasswordResetTokenExpiredError,
    PasswordResetTokenInvalidError,
    PasswordValidationError,
} from '../../common/error/generated-graphql-admin-errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual, isEmailAddressLike, normalizeEmailAddress } from '../../common/utils';
import { API_KEY_AUTH_STRATEGY_NAME, ConfigService, Logger } from '../../config';
import { AuthenticationStrategy } from '../../config/auth/authentication-strategy';
import { getVerificationTokenDurationMs } from '../../config/auth/verification-token-duration';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { NativeAuthenticationMethod } from '../../entity/authentication-method/native-authentication-method.entity';
import { User } from '../../entity/user/user.entity';
import { EventBus } from '../../event-bus';
import { AdministratorEvent } from '../../event-bus/events/administrator-event';
import { AdministratorPasswordResetEvent } from '../../event-bus/events/administrator-password-reset-event';
import { PasswordResetVerifiedEvent } from '../../event-bus/events/password-reset-verified-event';
import { SuperAdminAccessRestoredEvent } from '../../event-bus/events/superadmin-access-restored-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { PasswordCipher } from '../helpers/password-cipher/password-cipher';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { StoredMediaUpload } from '../helpers/stored-media/stored-media.service';
import { checkSuperadminCredentials } from '../helpers/utils/check-superadmin-credentials';
import { patchEntity } from '../helpers/utils/patch-entity';
import { RoleAssignmentPair } from '../helpers/utils/role-assignment-scope';
import { VerificationTokenGenerator } from '../helpers/verification-token-generator/verification-token-generator';

import { AssetService } from './asset.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RoleService } from './role.service';
import { UserService } from './user.service';

/**
 * @description
 * The input of {@link AdministratorService.restoreSuperAdminAccess}.
 *
 * @docsCategory services
 * @docsPage AdministratorService
 * @since 4.0.0
 */
export interface RestoreSuperAdminAccessInput {
    /** The identifier the Administrator logs in with, usually an email address. */
    identifier: string;
    /** The new password. It must pass the configured `passwordValidationStrategy`. */
    password: string;
}

/**
 * @description
 * What {@link AdministratorService.restoreSuperAdminAccess} returns.
 *
 * - `restored`: the Administrator can log in with the new password and holds the SuperAdmin Role.
 * - `invalid-password`: the `passwordValidationStrategy` rejected the password. Nothing was written.
 *
 * @docsCategory services
 * @docsPage AdministratorService
 * @since 4.0.0
 */
export type RestoreSuperAdminAccessResult =
    | {
          result: 'restored';
          administrator: Administrator;
          /** True when no Administrator had the identifier, so a new one was created. */
          created: boolean;
          /** True when the Administrator had been deleted, and was restored. */
          undeleted: boolean;
          /** True when the User had been disabled, and was enabled. */
          reenabled: boolean;
          /** True when the User did not hold the SuperAdmin Role globally, and was given it. */
          roleAssigned: boolean;
      }
    | { result: 'invalid-password'; message: string };

/**
 * @description
 * Contains methods relating to {@link Administrator} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class AdministratorService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private listQueryBuilder: ListQueryBuilder,
        private passwordCipher: PasswordCipher,
        private userService: UserService,
        private roleService: RoleService,
        private roleAssignmentService: RoleAssignmentService,
        private customFieldRelationService: CustomFieldRelationService,
        private assetService: AssetService,
        private eventBus: EventBus,
        private requestContextService: RequestContextService,
        private verificationTokenGenerator: VerificationTokenGenerator,
    ) {}

    /**
     * Replaces or removes profile-owned media for an Administrator.
     *
     * The Administrator is read through {@link AdministratorService.findOne}, so an Administrator
     * which is not visible to the active user cannot have their avatar changed.
     */
    async setAvatar(
        ctx: RequestContext,
        administratorId: ID,
        upload: Promise<StoredMediaUpload> | StoredMediaUpload | null,
    ): Promise<Administrator> {
        const administrator = await this.findOne(ctx, administratorId);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        return this.writeAvatar(ctx, administrator, upload);
    }

    /**
     * Replaces or removes profile-owned media for an Administrator without applying the visibility
     * rule that {@link AdministratorService.setAvatar} applies.
     *
     * External authentication runs while the request is still anonymous: the session is minted only
     * once the strategy has returned a User. An anonymous active user holds no permissions, so the
     * visibility rule hides every Administrator from it, including the one the strategy has just
     * created. A strategy which synchronizes a provider profile image therefore cannot go through
     * the visibility-scoped read.
     *
     * The caller is responsible for establishing that it may write to this Administrator. Do not
     * use this method to serve a request whose Administrator id comes from the client.
     *
     * @internal
     */
    async setAvatarWithoutVisibilityCheck(
        ctx: RequestContext,
        administratorId: ID,
        upload: Promise<StoredMediaUpload> | StoredMediaUpload | null,
    ): Promise<Administrator> {
        const administrator = await this.connection.getRepository(ctx, Administrator).findOne({
            relations: { avatar: true },
            where: {
                id: administratorId,
                deletedAt: IsNull(),
            },
        });
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        return this.writeAvatar(ctx, administrator, upload);
    }

    /**
     * Writes the avatar of an already-loaded Administrator. The new files are persisted before the
     * old files are deleted so a failed upload never destroys the currently-visible avatar.
     */
    private async writeAvatar(
        ctx: RequestContext,
        administrator: Administrator,
        upload: Promise<StoredMediaUpload> | StoredMediaUpload | null,
    ): Promise<Administrator> {
        const previousAvatar = administrator.avatar;

        if (upload == null) {
            administrator.avatar = null;
            await this.connection.getRepository(ctx, Administrator).save(administrator, { reload: false });
            if (previousAvatar) {
                await this.assetService.deleteSystemAsset(ctx, previousAvatar);
            }
            return administrator;
        }

        const avatar = await this.assetService.createSystemAsset(ctx, upload, { imageOnly: true });
        if (isGraphQlErrorResult(avatar)) {
            throw new UserInputError('error.mime-type-not-permitted', {
                fileName: avatar.fileName,
                mimeType: avatar.mimeType,
            });
        }
        administrator.avatar = avatar;
        try {
            await this.connection.getRepository(ctx, Administrator).save(administrator, { reload: false });
        } catch (error) {
            await this.assetService.deleteSystemAsset(ctx, avatar);
            throw error;
        }
        if (previousAvatar) {
            await this.assetService.deleteSystemAsset(ctx, previousAvatar);
        }
        return administrator;
    }

    /** @internal */
    async initAdministrators() {
        await this.ensureSuperAdminExists();
    }

    /**
     * @description
     * Get a paginated list of the Administrators the active user has authority over
     * ({@link RoleAssignmentService.activeUserCanManageUser}).
     */
    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Administrator>,
        relations?: RelationPaths<Administrator>,
    ): Promise<PaginatedList<Administrator>> {
        const qb = this.listQueryBuilder.build(Administrator, options, {
            relations: relations ?? ['avatar', 'user'],
            where: { deletedAt: IsNull() },
            ctx,
        });
        // Restricted to the Administrators the active user has authority over, in the query so that
        // totalItems, sorting, filtering and pagination operate over the visible ones only.
        await this.roleAssignmentService.restrictToManageableUsers(
            ctx,
            qb,
            'userId',
            Permission.ReadAdministrator,
        );
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Get an Administrator by id.
     *
     * Resolves to `undefined` if the active user has no authority over the Administrator
     * ({@link RoleAssignmentService.activeUserCanManageUser}), so that a caller cannot
     * confirm the existence of an Administrator they are not allowed to see. update(),
     * assignRole() and softDelete() look the target up through this method, so the same rule
     * decides who may modify an Administrator.
     */
    async findOne(
        ctx: RequestContext,
        administratorId: ID,
        relations?: RelationPaths<Administrator>,
    ): Promise<Administrator | undefined> {
        const administrator = await this.connection.getRepository(ctx, Administrator).findOne({
            // The User is always loaded, since it is what the authority check is based on.
            relations: findOptionsArrayToObject<Administrator>(
                unique([...(relations ?? ['avatar']), 'user']),
            ),
            where: {
                id: administratorId,
                deletedAt: IsNull(),
            },
        });
        if (!administrator) {
            return undefined;
        }
        const manageable = await this.roleAssignmentService.activeUserCanManageUser(
            ctx,
            administrator.user.id,
        );
        return manageable ? administrator : undefined;
    }

    /**
     * @description
     * Get an Administrator based on the User id.
     */
    findOneByUserId(
        ctx: RequestContext,
        userId: ID,
        relations?: RelationPaths<Administrator>,
    ): Promise<Administrator | undefined> {
        return this.connection
            .getRepository(ctx, Administrator)
            .findOne({
                relations: findOptionsArrayToObject<Administrator>(relations ?? ['avatar']),
                where: {
                    user: { id: userId },
                    deletedAt: IsNull(),
                },
            })
            .then(result => result ?? undefined);
    }

    /**
     * @description
     * Resolves the Administrator to be credited as the actor of the current request when
     * recording an audit trail, e.g. the `administrator` of a {@link HistoryEntry}.
     *
     * For a regular session this is the Administrator of the active User, exactly as returned by
     * {@link AdministratorService.findOneByUserId}.
     *
     * An API-Key session authenticates as the synthetic "API-Key user" created alongside the key,
     * which has no Administrator of its own. For those sessions we fall back to the Administrator
     * of the {@link ApiKey}'s `owner`, so that actions performed with the key are attributed to the
     * Administrator who created it. The owner is not required to be an Administrator — it may be a
     * Customer's User — in which case `undefined` is returned and the entry stays unattributed.
     *
     * This is deliberately kept separate from {@link AdministratorService.findOneByUserId}, which
     * answers the literal question "which Administrator belongs to this User id?".
     *
     * **Never use this method to make authorization decisions.** The Administrator it returns is not
     * the authenticated principal of the request, and their permissions do not apply to it.
     *
     * @since 3.6.4
     */
    async resolveActorAdministrator(
        ctx: RequestContext,
        relations?: RelationPaths<Administrator>,
    ): Promise<Administrator | undefined> {
        if (!ctx.activeUserId) {
            return undefined;
        }
        const activeAdministrator = await this.findOneByUserId(ctx, ctx.activeUserId, relations);
        if (activeAdministrator) {
            return activeAdministrator;
        }
        if (ctx.session?.authenticationStrategy !== API_KEY_AUTH_STRATEGY_NAME) {
            return undefined;
        }
        // The AuthGuard has already resolved the key with ApiKeyService.findOneByLookupId() on
        // every request. A key belongs to no Store: its role assignments decide what it may do.
        const apiKey = await this.connection.getRepository(ctx, ApiKey).findOne({
            select: { id: true, ownerId: true },
            where: {
                userId: ctx.activeUserId,
                deletedAt: IsNull(),
            },
        });
        if (!apiKey) {
            return undefined;
        }
        const ownerAdministrator = await this.findOneByUserId(ctx, apiKey.ownerId, relations);
        if (!ownerAdministrator) {
            Logger.verbose(
                `The owner (User ${String(apiKey.ownerId)}) of ApiKey ${String(apiKey.id)} is not an ` +
                    'Administrator, so the current request cannot be attributed to one.',
            );
        }
        return ownerAdministrator;
    }

    /**
     * @description
     * Create a new Administrator.
     *
     * Without a `password`, the Administrator is invited instead. Their User is unverified, and the
     * first configured `adminAuthenticationStrategy` which implements
     * {@link AuthenticationStrategy}`.inviteAdministrator()` sends the invite. If none does, this
     * throws.
     */
    async create(ctx: RequestContext, input: CreateAdministratorInput): Promise<Administrator> {
        const roleAssignments = await this.roleAssignmentService.getRequestedRoleAssignments(ctx, input);
        // Checked before anything is written, so a denied grant leaves no Administrator behind
        // even for callers outside a transaction. RoleAssignmentService.assign checks again.
        this.roleAssignmentService.assertActiveUserHasPermissionAtScopes(
            ctx,
            Permission.CreateAdministrator,
            roleAssignments.map(pair => pair.scope),
        );
        await this.roleService.assertActiveUserCanGrantRoles(ctx, roleAssignments);
        const normalizedEmail = normalizeEmailAddress(input.emailAddress);
        await this.checkForDuplicateEmailAddress(ctx, normalizedEmail);
        // Looked up before anything is written, so that a server which cannot invite fails early.
        const inviteStrategy = input.password == null ? this.getInviteStrategy() : undefined;
        const administrator = new Administrator(input);
        administrator.emailAddress = normalizedEmail;
        if (input.password == null) {
            administrator.user = await this.userService.createInvitedAdminUser(ctx, input.emailAddress);
            administrator.invitedAt = new Date();
            administrator.invitedBy = (await this.resolveActorAdministrator(ctx)) ?? null;
        } else {
            administrator.user = await this.userService.createAdminUser(
                ctx,
                input.emailAddress,
                input.password,
            );
        }
        const savedAdministrator = await this.connection
            .getRepository(ctx, Administrator)
            .save(administrator);
        if (roleAssignments.length) {
            await this.roleAssignmentService.assign(ctx, savedAdministrator.user.id, roleAssignments);
        }
        const createdAdministrator = await assertFound(this.findOne(ctx, savedAdministrator.id));
        await this.customFieldRelationService.updateRelations(
            ctx,
            Administrator,
            input,
            createdAdministrator,
        );
        await this.eventBus.publish(new AdministratorEvent(ctx, createdAdministrator, 'created', input));
        if (inviteStrategy?.inviteAdministrator) {
            createdAdministrator.invitedAt = administrator.invitedAt;
            createdAdministrator.invitedBy = administrator.invitedBy;
            await inviteStrategy.inviteAdministrator(ctx, createdAdministrator);
        }
        return createdAdministrator;
    }

    /**
     * @description
     * Update an existing Administrator.
     *
     * `enabled` is written to the Administrator's User ({@link UserService.setEnabled}). Disabling
     * ends the User's sessions. The ApiKeys the Administrator created are not affected.
     *
     * @throws {IllegalOperationError} if the input disables the active user's own Administrator, or
     * the last enabled SuperAdmin
     */
    async update(ctx: RequestContext, input: UpdateAdministratorInput): Promise<Administrator> {
        const administrator = await this.findManageable(ctx, input.id, Permission.UpdateAdministrator);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', input.id);
        }
        if (input.enabled === false && administrator.user.enabled) {
            await this.assertCanDisable(ctx, administrator);
        }
        // Check role-replacement scope permissions before writing anything, so a denied scope
        // leaves no Administrator, email or password changes behind even outside a transaction.
        if (input.roleIds) {
            await this.roleAssignmentService.assertCanReplaceRolesFromRoleIds(
                ctx,
                administrator.user.id,
                input.roleIds,
            );
        }
        if (input.emailAddress) {
            const normalizedEmail = normalizeEmailAddress(input.emailAddress);
            await this.checkForDuplicateEmailAddress(ctx, normalizedEmail, input.id);
            input.emailAddress = normalizedEmail;
        }
        // A pending invite went to the old address. Resending it replaces the token, so the old link
        // stops working, and emails the new address. Setting a password completes the invite instead.
        const resendInviteToNewAddress =
            administrator.invitedAt != null &&
            !input.password &&
            input.emailAddress != null &&
            input.emailAddress !== administrator.emailAddress;
        let updatedAdministrator = patchEntity(administrator, input);
        await this.connection.getRepository(ctx, Administrator).save(administrator, { reload: false });

        if (input.emailAddress) {
            updatedAdministrator.user.identifier = input.emailAddress;
            await this.connection.getRepository(ctx, User).save(updatedAdministrator.user);
        }
        if (input.password) {
            await this.setPassword(ctx, administrator, input.password);
        }
        if (input.enabled != null) {
            await this.userService.setEnabled(ctx, administrator.user.id, input.enabled);
            updatedAdministrator.user.enabled = input.enabled;
        }
        // Deprecated `roleIds` input (since 4.0.0): replaces the user's Roles in the request's Store, or
        // the global ones in a global context (see RoleAssignmentService.replaceRolesFromRoleIds). Role changes otherwise go through the
        // assignRolesToUser / removeRolesFromUser mutations. Remove this branch in v5.0.0.
        if (input.roleIds) {
            await this.roleAssignmentService.replaceRolesFromRoleIds(
                ctx,
                administrator.user.id,
                input.roleIds,
            );
            updatedAdministrator = await assertFound(this.findOne(ctx, administrator.id));
        }
        await this.customFieldRelationService.updateRelations(
            ctx,
            Administrator,
            input,
            updatedAdministrator,
        );
        if (resendInviteToNewAddress) {
            if (updatedAdministrator.user.enabled) {
                updatedAdministrator = await this.resendInvite(ctx, administrator.id);
            } else {
                // A disabled Administrator cannot accept an invite, so none is sent. The link sent
                // to the old address must still stop working, so the token is replaced. An
                // administrator sends the new link with resendAdministratorInvite after enabling them.
                await this.replaceInviteToken(ctx, administrator.user.id);
            }
        }
        await this.eventBus.publish(new AdministratorEvent(ctx, updatedAdministrator, 'updated', input));
        return updatedAdministrator;
    }

    /**
     * @description
     * Publishes a new {@link AdministratorPasswordResetEvent} for the Administrator with the given
     * email address. The event contains a token which can then be used in the `resetPassword()`
     * method. If no Administrator exists with the given email address, no action is taken.
     *
     * @since 3.8.0
     */
    async requestPasswordReset(ctx: RequestContext, emailAddress: string): Promise<void> {
        // Verify that a non-deleted Administrator exists for the email address *before*
        // writing a reset token, so that this publicly-accessible mutation can never
        // create or overwrite a token on a non-administrator User.
        const user = await this.userService.getUserByEmailAddress(ctx, emailAddress, 'administrator');
        if (!user) {
            return;
        }
        const administrator = await this.findOneByUserId(ctx, user.id);
        if (!administrator) {
            return;
        }
        const userWithToken = await this.userService.setPasswordResetToken(ctx, emailAddress);
        if (!userWithToken) {
            return;
        }
        await this.eventBus.publish(new AdministratorPasswordResetEvent(ctx, administrator, userWithToken));
    }

    /**
     * @description
     * Given a valid password reset token created by a call to the `requestPasswordReset()` method,
     * this method will change the Administrator's password to that given as the `password` argument.
     *
     * @since 3.8.0
     */
    async resetPassword(
        ctx: RequestContext,
        passwordResetToken: string,
        password: string,
    ): Promise<
        User | PasswordResetTokenExpiredError | PasswordResetTokenInvalidError | PasswordValidationError
    > {
        const userForToken = await this.userService.getUserByPasswordResetToken(ctx, passwordResetToken);
        if (!userForToken) {
            return new PasswordResetTokenInvalidError();
        }
        const administrator = await this.findOneByUserId(ctx, userForToken.id);
        if (!administrator) {
            // The token belongs to a non-administrator User (e.g. a Customer), so
            // it may not be used to reset a password via the Admin API.
            return new PasswordResetTokenInvalidError();
        }
        const result = await this.userService.resetPasswordByToken(ctx, passwordResetToken, password);
        if (isGraphQlErrorResult(result)) {
            // The UserService is typed against the Shop API error results, so the
            // structurally-identical Admin API equivalents are returned instead.
            switch (result.__typename) {
                case 'PasswordResetTokenExpiredError':
                    return new PasswordResetTokenExpiredError();
                case 'PasswordValidationError':
                    return new PasswordValidationError({
                        validationErrorMessage: result.validationErrorMessage,
                    });
                default:
                    return new PasswordResetTokenInvalidError();
            }
        }
        if (administrator.invitedAt) {
            // The reset link went to the same address as the invite, so completing a reset proves
            // the same thing as accepting the invite.
            await this.completeInvite(ctx, administrator, result);
        }
        await this.eventBus.publish(new PasswordResetVerifiedEvent(ctx, result));
        return result;
    }

    /**
     * @description
     * Gives back SuperAdmin access when no Administrator who could grant it can log in. It finds
     * the Administrator whose User has the given identifier, deleted ones included, or creates one
     * when no Administrator has it. A Customer with the same identifier is left alone. Then it:
     *
     * - restores the Administrator and its User if they were deleted, and enables the User if it
     *   was disabled,
     * - marks the User as verified and completes a pending invite of the Administrator,
     * - sets the password of the User's native login, adding a native login if the User has none,
     *   and invalidates any pending password reset or verification token,
     * - deletes every login session of the User, keeping the sessions of its API keys, and
     * - assigns the User the SuperAdmin Role, unless it already holds it.
     *
     * The sessions are deleted in the database and in the session cache of the calling process. A
     * running server whose session cache is in its own memory, as with the default cache, keeps
     * accepting its cached copies until `sessionCacheTTL` expires. A shared cache, such as Redis, is
     * cleared right away.
     *
     * Everything is written in one transaction. Afterwards it publishes an {@link AdministratorEvent},
     * `created` or `updated`, and a {@link SuperAdminAccessRestoredEvent}, so that a recovery can be
     * recorded.
     *
     * It performs no authorization. It is for the `vendure superadmin restore` command,
     * whose caller already has the server and its database. Never call it to serve an API request.
     *
     * @since 4.0.0
     */
    async restoreSuperAdminAccess(
        ctx: RequestContext,
        input: RestoreSuperAdminAccessInput,
    ): Promise<RestoreSuperAdminAccessResult> {
        const validation = await this.configService.authOptions.passwordValidationStrategy.validate(
            ctx,
            input.password,
        );
        if (validation !== true) {
            return {
                result: 'invalid-password',
                message: typeof validation === 'string' ? validation : 'Password is invalid',
            };
        }
        const identifier = normalizeEmailAddress(input.identifier);
        const outcome = await this.connection.withTransaction(ctx, async txCtx => {
            const superAdminRole = await this.roleService.getSuperAdminRole(txCtx);
            const superAdminPair: RoleAssignmentPair = {
                roleId: superAdminRole.id,
                scope: { kind: 'global' },
            };
            const administrator = await this.findAdministratorByIdentifier(txCtx, identifier);
            if (!administrator) {
                return {
                    result: 'restored',
                    administrator: await this.createSuperAdministrator(
                        txCtx,
                        identifier,
                        input.password,
                        superAdminPair,
                    ),
                    created: true,
                    undeleted: false,
                    reenabled: false,
                    roleAssigned: true,
                } as const;
            }
            const user = administrator.user;
            const undeleted = administrator.deletedAt != null || user.deletedAt != null;
            const reenabled = !user.enabled;
            if (administrator.deletedAt != null) {
                await this.connection
                    .getRepository(txCtx, Administrator)
                    .update({ id: administrator.id }, { deletedAt: null });
                administrator.deletedAt = null;
            }
            await this.connection
                .getRepository(txCtx, User)
                .update({ id: user.id }, { deletedAt: null, verified: true, enabled: true });
            // The published events carry these entities, so they must show the written state.
            user.deletedAt = null;
            user.verified = true;
            user.enabled = true;
            if (administrator.invitedAt) {
                // The new password does what accepting the invite would have done.
                await this.completeInvite(txCtx, administrator, user);
            }

            const passwordHash = await this.passwordCipher.hash(input.password);
            const nativeAuthMethod = user.getNativeAuthenticationMethod(false);
            if (nativeAuthMethod) {
                await this.connection
                    .getRepository(txCtx, NativeAuthenticationMethod)
                    .update(
                        { id: nativeAuthMethod.id },
                        { passwordHash, passwordResetToken: null, verificationToken: null },
                    );
                nativeAuthMethod.passwordHash = passwordHash;
                nativeAuthMethod.passwordResetToken = null;
                nativeAuthMethod.verificationToken = null;
            } else {
                const createdAuthMethod = await this.connection
                    .getRepository(txCtx, NativeAuthenticationMethod)
                    .save(new NativeAuthenticationMethod({ identifier, passwordHash, user }));
                user.authenticationMethods = [...(user.authenticationMethods ?? []), createdAuthMethod];
            }
            // API-key sessions are kept: deleting them would make the User's API keys unusable.
            await this.userService.deleteSessionsAfterPasswordChange(txCtx, user.id);

            const assignments = await this.roleAssignmentService.getAssignmentsForUser(txCtx, user.id);
            // The SuperAdmin Role can only be assigned globally, so any row of it is the global one.
            const roleAssigned = !assignments.some(assignment =>
                idsAreEqual(assignment.roleId, superAdminRole.id),
            );
            if (roleAssigned) {
                await this.roleAssignmentService.createAssignments(txCtx, user.id, [superAdminPair]);
            }
            return {
                result: 'restored',
                administrator,
                created: false,
                undeleted,
                reenabled,
                roleAssigned,
            } as const;
        });
        if (outcome.result === 'restored') {
            await this.eventBus.publish(
                new AdministratorEvent(ctx, outcome.administrator, outcome.created ? 'created' : 'updated'),
            );
            await this.eventBus.publish(
                new SuperAdminAccessRestoredEvent(ctx, outcome.administrator, outcome.created),
            );
        }
        return outcome;
    }

    /**
     * @description
     * Returns the Administrator whose pending invite has the given token, without using the token
     * up. Returns an error result if no pending invite has this token, or if it has expired.
     *
     * The token is the `verificationToken` which the {@link NativeAuthenticationStrategy} issues
     * when it invites an Administrator.
     *
     * @since 3.9.0
     */
    async findInviteByToken(
        ctx: RequestContext,
        token: string,
    ): Promise<Administrator | AdministratorInviteTokenInvalidError | AdministratorInviteTokenExpiredError> {
        const administrator = await this.findInvitedAdministratorByToken(ctx, token);
        if (!administrator) {
            return new AdministratorInviteTokenInvalidError();
        }
        const isTokenValid = await this.verificationTokenGenerator.verifyVerificationToken(ctx, token);
        if (!isTokenValid) {
            return new AdministratorInviteTokenExpiredError();
        }
        return administrator;
    }

    /**
     * @description
     * Accepts the pending invite with the given token: sets the Administrator's password, marks
     * their User as verified and uses the token up. A password which fails validation leaves the
     * token working, so the invitee can try again.
     *
     * @since 3.9.0
     */
    async acceptInvite(
        ctx: RequestContext,
        token: string,
        password: string,
    ): Promise<
        | User
        | AdministratorInviteTokenInvalidError
        | AdministratorInviteTokenExpiredError
        | PasswordValidationError
    > {
        const administrator = await this.findInvitedAdministratorByToken(ctx, token);
        if (!administrator) {
            return new AdministratorInviteTokenInvalidError();
        }
        const result = await this.userService.verifyUserByToken(ctx, token, password);
        if (isGraphQlErrorResult(result)) {
            // The UserService is typed against the Shop API error results, so they are mapped to
            // the Admin API ones here.
            switch (result.__typename) {
                case 'VerificationTokenExpiredError':
                    return new AdministratorInviteTokenExpiredError();
                case 'PasswordValidationError':
                    return new PasswordValidationError({
                        validationErrorMessage: result.validationErrorMessage,
                    });
                case 'MissingPasswordError':
                    return new PasswordValidationError({ validationErrorMessage: result.message });
                default:
                    return new AdministratorInviteTokenInvalidError();
            }
        }
        await this.completeInvite(ctx, administrator, result);
        return result;
    }

    /**
     * @description
     * Sends a new invite to an Administrator whose invite is pending or has expired, through the
     * same AuthenticationStrategy as {@link AdministratorService.create}. The previous invite
     * stops working.
     *
     * @throws {UserInputError} if the Administrator has no pending invite, or is disabled, since a
     * disabled Administrator cannot accept an invite
     *
     * @since 3.9.0
     */
    async resendInvite(ctx: RequestContext, administratorId: ID): Promise<Administrator> {
        const administrator = await this.findOne(ctx, administratorId);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        if (!administrator.invitedAt) {
            throw new UserInputError('error.administrator-has-no-pending-invite');
        }
        if (!administrator.user.enabled) {
            throw new UserInputError('error.cannot-invite-disabled-administrator');
        }
        const inviteStrategy = this.getInviteStrategy();
        const invitedBy = (await this.resolveActorAdministrator(ctx)) ?? null;
        administrator.invitedAt = new Date();
        administrator.invitedBy = invitedBy;
        administrator.invitedById = invitedBy?.id ?? null;
        await this.connection
            .getRepository(ctx, Administrator)
            .update(
                { id: administrator.id },
                { invitedAt: administrator.invitedAt, invitedBy: invitedBy ? { id: invitedBy.id } : null },
            );
        await inviteStrategy.inviteAdministrator?.(ctx, administrator);
        return administrator;
    }

    /**
     * @description
     * Deletes an Administrator whose invite is pending or has expired. Throws for an Administrator
     * who has accepted their invite or was created with a password, so that revoking an invite
     * which was accepted in the meantime cannot delete an active Administrator.
     *
     * @since 3.9.0
     */
    async revokeInvite(ctx: RequestContext, administratorId: ID): Promise<DeletionResponse> {
        const administrator = await this.findOne(ctx, administratorId);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        if (!administrator.invitedAt) {
            throw new UserInputError('error.administrator-has-no-pending-invite');
        }
        return this.softDelete(ctx, administratorId);
    }

    /**
     * @description
     * Returns the status and expiry of the Administrator's invite, or `undefined` if they have no
     * pending invite. The expiry is `invitedAt` plus the `verificationTokenDuration` auth option.
     * A custom {@link VerificationTokenStrategy} which uses a different lifetime makes this status
     * disagree with whether the token still works.
     *
     * @since 3.9.0
     */
    getInviteState(
        administrator: Administrator,
    ): { status: AdministratorInviteStatus; invitedAt: Date; expiresAt: Date } | undefined {
        if (!administrator.invitedAt) {
            return undefined;
        }
        const invitedAt = new Date(administrator.invitedAt);
        const expiresAt = new Date(
            invitedAt.getTime() +
                getVerificationTokenDurationMs(this.configService.authOptions.verificationTokenDuration),
        );
        const status =
            expiresAt.getTime() > Date.now()
                ? AdministratorInviteStatus.PENDING
                : AdministratorInviteStatus.EXPIRED;
        return { status, invitedAt, expiresAt };
    }

    /**
     * Returns the first configured admin AuthenticationStrategy which can invite Administrators.
     */
    private getInviteStrategy(): AuthenticationStrategy {
        const strategy = this.configService.authOptions.adminAuthenticationStrategy.find(
            s => typeof s.inviteAdministrator === 'function',
        );
        if (!strategy) {
            throw new UserInputError('error.no-authentication-strategy-can-invite-administrators');
        }
        return strategy;
    }

    /**
     * Finds the Administrator with a pending invite whose User holds the given verification token.
     * A Customer's verification token finds nothing, so it cannot be used through the Admin API.
     */
    private async findInvitedAdministratorByToken(
        ctx: RequestContext,
        token: string,
    ): Promise<Administrator | undefined> {
        const user = await this.userService.getUserByVerificationToken(ctx, token);
        if (!user) {
            return undefined;
        }
        // The invite of a disabled Administrator does not work, since accepting it signs them in
        if (!user.enabled) {
            return undefined;
        }
        const administrator = await this.findOneByUserId(ctx, user.id);
        return administrator?.invitedAt ? administrator : undefined;
    }

    /**
     * Replaces the invite token without sending it. A `null` token would mark the credential as
     * activated, so the token is replaced rather than cleared.
     */
    private async replaceInviteToken(ctx: RequestContext, userId: ID) {
        const user = await this.userService.getUserById(ctx, userId);
        const nativeAuthMethod = user?.getNativeAuthenticationMethod(false);
        if (nativeAuthMethod?.verificationToken != null) {
            nativeAuthMethod.verificationToken =
                await this.verificationTokenGenerator.generateVerificationToken(ctx);
            await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
        }
    }

    private async setPassword(ctx: RequestContext, administrator: Administrator, password: string) {
        const user = await this.userService.getUserById(ctx, administrator.user.id);
        if (user) {
            const nativeAuthMethod = user.getNativeAuthenticationMethod();
            nativeAuthMethod.passwordHash = await this.passwordCipher.hash(password);
            if (administrator.invitedAt) {
                // Setting the password of an invited Administrator does what creating them with a
                // password would have done, so the invite link must stop working.
                nativeAuthMethod.verificationToken = null;
            }
            await this.connection.getRepository(ctx, NativeAuthenticationMethod).save(nativeAuthMethod);
            await this.userService.deleteSessionsAfterPasswordChange(ctx, user.id, {
                keepCurrentSession: true,
            });
        }
        if (administrator.invitedAt) {
            await this.completeInvite(ctx, administrator, administrator.user);
        }
    }

    /**
     * Marks the invite as accepted: the User is verified and the invite fields are cleared, so
     * the Administrator no longer shows as invited. The in-memory entities are updated as well,
     * so that a later save of them does not write the old values back.
     */
    private async completeInvite(ctx: RequestContext, administrator: Administrator, user: User) {
        await this.connection.getRepository(ctx, User).update({ id: user.id }, { verified: true });
        user.verified = true;
        if (administrator.user) {
            administrator.user.verified = true;
        }
        await this.connection
            .getRepository(ctx, Administrator)
            .update({ id: administrator.id }, { invitedAt: null, invitedBy: null });
        administrator.invitedAt = null;
        administrator.invitedBy = null;
        administrator.invitedById = null;
    }

    /**
     * @description
     * Assigns a Role to the Administrator's User in the request's Store, as in v3, or globally in a
     * global context (see {@link RoleAssignmentService.getDeprecatedInputPairs}).
     * Any other scope needs {@link RoleAssignmentService.assign} with an explicit scope. The write
     * goes through
     * {@link RoleAssignmentService.assign}, so the active user must be permitted to grant the
     * Role at that scope and a {@link RoleAssignmentEvent} is published.
     */
    async assignRole(ctx: RequestContext, administratorId: ID, roleId: ID): Promise<Administrator> {
        const administrator = await this.findManageable(ctx, administratorId, Permission.UpdateAdministrator);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        const pairs = await this.roleAssignmentService.getDeprecatedInputPairs(ctx, [roleId]);
        this.roleAssignmentService.assertActiveUserHasPermissionAtScopes(
            ctx,
            Permission.UpdateAdministrator,
            pairs.map(pair => pair.scope),
        );
        await this.roleAssignmentService.assign(ctx, administrator.user.id, pairs);
        return assertFound(this.findOne(ctx, administratorId));
    }

    /**
     * @description
     * Soft deletes an Administrator (sets the `deletedAt` field) and removes all of its
     * User's RoleAssignments. The rows go because a deleted Administrator holds nothing:
     * left in place they would keep counting towards the Stores a Role is assigned on
     * (see {@link RoleService}), and so keep gating the Role for live administrators. One
     * `deleted` {@link RoleAssignmentEvent} listing the removed assignments is published
     * ({@link RoleAssignmentService.removeAllAssignmentsForUser}).
     */
    async softDelete(ctx: RequestContext, id: ID) {
        const administrator = await this.findManageable(ctx, id, Permission.DeleteAdministrator);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', id);
        }
        if (await this.roleAssignmentService.isSoleSuperAdminHolder(ctx, administrator.user.id)) {
            throw new InternalServerError('error.cannot-delete-sole-superadmin');
        }
        // Deleting oneself ends the active session and leaves no way back through the API
        if (ctx.activeUserId != null && idsAreEqual(administrator.user.id, ctx.activeUserId)) {
            throw new UserInputError('error.cannot-delete-own-administrator');
        }
        await this.connection.getRepository(ctx, Administrator).update({ id }, { deletedAt: new Date() });
        await this.roleAssignmentService.removeAllAssignmentsForUser(ctx, administrator.user.id);
        await this.userService.softDelete(ctx, administrator.user.id);
        await this.eventBus.publish(new AdministratorEvent(ctx, administrator, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * {@link findOne}, where an Administrator holding no RoleAssignments also requires the given
     * permission on every Store ({@link RoleAssignmentService.activeUserCanManageUser}).
     */
    private async findManageable(
        ctx: RequestContext,
        id: ID,
        permission: Permission,
    ): Promise<Administrator | undefined> {
        const administrator = await this.findOne(ctx, id);
        if (
            administrator &&
            (await this.roleAssignmentService.activeUserCanManageUser(ctx, administrator.user.id, permission))
        ) {
            return administrator;
        }
        return undefined;
    }

    private async assertCanDisable(ctx: RequestContext, administrator: Administrator) {
        if (await this.roleAssignmentService.isSoleSuperAdminHolder(ctx, administrator.user.id)) {
            throw new IllegalOperationError('error.cannot-disable-sole-superadmin');
        }
        // Disabling oneself ends the active session and leaves no way back through the API
        if (ctx.activeUserId != null && idsAreEqual(administrator.user.id, ctx.activeUserId)) {
            throw new IllegalOperationError('error.cannot-disable-own-administrator');
        }
    }

    private async checkForDuplicateEmailAddress(ctx: RequestContext, emailAddress: string, excludeId?: ID) {
        const existing = await this.connection.getRepository(ctx, Administrator).findOne({
            where: {
                emailAddress,
                deletedAt: IsNull(),
            },
        });
        if (existing && (!excludeId || !idsAreEqual(existing.id, excludeId))) {
            throw new UserInputError('error.email-address-already-exists-for-administrator');
        }
    }

    /**
     * @description
     * There must always exist a SuperAdmin, otherwise full administration via API will
     * no longer be possible.
     *
     * @internal
     */
    private async ensureSuperAdminExists() {
        const { superadminCredentials } = this.configService.authOptions;

        checkSuperadminCredentials(superadminCredentials);

        const ctx = await this.requestContextService.create({ apiType: 'admin', isGlobal: true });
        const superAdminRole = await this.roleService.getSuperAdminRole();
        // The SuperAdmin Role is held globally: one row, from which the RolePermissionResolver
        // derives every permission in every Store at check time.
        const superAdminPair: RoleAssignmentPair = { roleId: superAdminRole.id, scope: { kind: 'global' } };

        const superAdministrator = await this.findAdministratorByIdentifier(
            ctx,
            superadminCredentials.identifier,
        );
        if (!superAdministrator) {
            await this.createSuperAdministrator(
                ctx,
                superadminCredentials.identifier,
                superadminCredentials.password,
                superAdminPair,
            );
            return;
        }
        const superAdminUser = superAdministrator.user;
        const wasDeleted = superAdministrator.deletedAt != null || superAdminUser.deletedAt != null;
        if (superAdministrator.deletedAt != null) {
            await this.connection
                .getRepository(ctx, Administrator)
                .update({ id: superAdministrator.id }, { deletedAt: null });
        }
        if (superAdminUser.deletedAt != null) {
            await this.connection
                .getRepository(ctx, User)
                .update({ id: superAdminUser.id }, { deletedAt: null });
        }
        // Soft-deleting an Administrator removes its RoleAssignments, so a restored
        // superadmin would come back holding no Role. A live superadmin whose SuperAdmin
        // Role was revoked keeps that revocation.
        if (wasDeleted) {
            await this.roleAssignmentService.createAssignments(ctx, superAdminUser.id, [superAdminPair]);
        }
        // A disabled superadmin stays disabled while another enabled SuperAdmin exists. The guard in
        // update() keeps one, but UserService.setEnabled or a direct database change can still leave
        // none, and then nobody could log in to fix it. The superadmin also gets the SuperAdmin Role
        // back, since it may have been revoked before it was disabled.
        if (!superAdminUser.enabled && !(await this.roleAssignmentService.hasEnabledSuperAdmin(ctx))) {
            await this.connection
                .getRepository(ctx, User)
                .update({ id: superAdminUser.id }, { enabled: true });
            await this.roleAssignmentService.createAssignments(ctx, superAdminUser.id, [superAdminPair]);
        }
    }

    /**
     * Finds the Administrator whose User has the identifier, matched as login matches it: email
     * addresses case-insensitively, other identifiers exactly. Deleted Administrators are included.
     *
     * The lookup starts from the Administrator because a Customer can share the identifier: Customer
     * identifiers are only unique within a pool. Soft deletion can also leave several Administrators
     * with one identifier. Then a live one wins, or else the one deleted last. Among several live
     * ones, such as two email addresses that differ only in case, the one created first wins.
     */
    private async findAdministratorByIdentifier(
        ctx: RequestContext,
        identifier: string,
    ): Promise<Administrator | undefined> {
        const qb = this.connection
            .getRepository(ctx, Administrator)
            .createQueryBuilder('administrator')
            .innerJoinAndSelect('administrator.user', 'user')
            .leftJoinAndSelect('user.authenticationMethods', 'authenticationMethods');
        if (isEmailAddressLike(identifier)) {
            qb.where('LOWER(user.identifier) = :identifier', {
                identifier: normalizeEmailAddress(identifier),
            });
        } else {
            qb.where('user.identifier = :identifier', { identifier });
        }
        const administrators = await qb
            .orderBy('administrator.createdAt', 'ASC')
            .addOrderBy('administrator.id', 'ASC')
            .getMany();
        const live = administrators.find(administrator => administrator.deletedAt == null);
        if (live) {
            return live;
        }
        const deletedAtMs = (administrator: Administrator) =>
            new Date(administrator.deletedAt ?? 0).getTime();
        return administrators.reduce<Administrator | undefined>(
            (latest, administrator) =>
                !latest || deletedAtMs(administrator) > deletedAtMs(latest) ? administrator : latest,
            undefined,
        );
    }

    /**
     * Creates an Administrator named "Super Admin" with a native login, and assigns its User the
     * SuperAdmin Role globally.
     */
    private async createSuperAdministrator(
        ctx: RequestContext,
        identifier: string,
        password: string,
        superAdminPair: RoleAssignmentPair,
    ): Promise<Administrator> {
        const administrator = new Administrator({
            emailAddress: identifier,
            firstName: 'Super',
            lastName: 'Admin',
        });
        administrator.user = await this.userService.createAdminUser(ctx, identifier, password);
        const createdAdministrator = await this.connection
            .getRepository(ctx, Administrator)
            .save(administrator);
        await this.roleAssignmentService.createAssignments(ctx, createdAdministrator.user.id, [
            superAdminPair,
        ]);
        return createdAdministrator;
    }
}
