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
import { IsNull, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { Instrument } from '../../common';
import { isGraphQlErrorResult } from '../../common/error/error-result';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../common/error/errors';
import {
    AdministratorInviteTokenExpiredError,
    AdministratorInviteTokenInvalidError,
    PasswordResetTokenExpiredError,
    PasswordResetTokenInvalidError,
    PasswordValidationError,
} from '../../common/error/generated-graphql-admin-errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual, normalizeEmailAddress } from '../../common/utils';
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
import { AdministratorInviteAcceptedEvent } from '../../event-bus/events/administrator-invite-accepted-event';
import { AdministratorPasswordResetEvent } from '../../event-bus/events/administrator-password-reset-event';
import { PasswordResetVerifiedEvent } from '../../event-bus/events/password-reset-verified-event';
import { RoleChangeEvent } from '../../event-bus/events/role-change-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { PasswordCipher } from '../helpers/password-cipher/password-cipher';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { StoredMediaUpload } from '../helpers/stored-media/stored-media.service';
import { checkSuperadminCredentials } from '../helpers/utils/check-superadmin-credentials';
import { patchEntity } from '../helpers/utils/patch-entity';
import { VerificationTokenGenerator } from '../helpers/verification-token-generator/verification-token-generator';

import { AssetService } from './asset.service';
import { RoleService } from './role.service';
import { UserService } from './user.service';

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
     * Get a paginated list of Administrators.
     */
    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Administrator>,
        relations?: RelationPaths<Administrator>,
    ): Promise<PaginatedList<Administrator>> {
        const qb = this.listQueryBuilder.build(Administrator, options, {
            relations: relations ?? ['avatar', 'user', 'user.roles'],
            where: { deletedAt: IsNull() },
            ctx,
        });
        await this.restrictToVisibleAdministrators(ctx, qb);
        const [items, totalItems] = await qb.getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Get an Administrator by id.
     *
     * Resolves to `undefined` if the Administrator is not visible to the active user, so that a
     * caller cannot confirm the existence of an Administrator they are not allowed to see.
     */
    async findOne(
        ctx: RequestContext,
        administratorId: ID,
        relations?: RelationPaths<Administrator>,
    ): Promise<Administrator | undefined> {
        const administrator = await this.connection.getRepository(ctx, Administrator).findOne({
            // The Roles are always loaded, since they are what the visibility check is based on.
            relations: findOptionsArrayToObject<Administrator>([
                ...(relations ?? ['avatar']),
                'user',
                'user.roles',
            ]),
            where: {
                id: administratorId,
                deletedAt: IsNull(),
            },
        });
        if (!administrator) {
            return undefined;
        }
        // An Administrator is visible only to an active user who could be granted every one of the
        // Administrator's Roles. This is the same rule that create() and update() apply, so the read
        // and the write policy cannot drift apart.
        const visible = await this.roleService.activeUserHasPermissionsOfRoles(
            ctx,
            administrator.user.roles.map(role => role.id),
        );
        return visible ? administrator : undefined;
    }

    /**
     * Restricts a list query to the Administrators which are visible to the active user. The
     * restriction is applied to the query rather than to its result, so that `totalItems`,
     * sorting, filtering and pagination all operate over the visible Administrators only.
     */
    private async restrictToVisibleAdministrators(
        ctx: RequestContext,
        qb: SelectQueryBuilder<Administrator>,
    ) {
        // A SuperAdmin sees every Administrator. getVisibleRoleIds() returns every Role id for a
        // SuperAdmin, so the sub-query below would exclude nobody. This early return only saves the query.
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            return;
        }
        const visibleRoleIds = await this.roleService.getVisibleRoleIds(ctx);
        // An Administrator is excluded as soon as they hold a single Role which the active user
        // cannot read. A sub-query is used rather than a join on the main query, so that the
        // Administrator rows are not duplicated by the Role and Channel relations.
        qb.andWhere(outerQb => {
            const hiddenAdministratorsQuery = outerQb
                .subQuery()
                .select('visibility_administrator.id')
                .from(Administrator, 'visibility_administrator')
                .innerJoin('visibility_administrator.user', 'visibility_user')
                .innerJoin('visibility_user.roles', 'visibility_role');
            // With no visible Roles, every Role is hidden, so no condition is needed on the Role.
            if (visibleRoleIds.length) {
                hiddenAdministratorsQuery.where('visibility_role.id NOT IN (:...visibleRoleIds)', {
                    visibleRoleIds,
                });
            }
            const administratorId = `${outerQb.escape(outerQb.alias)}.${outerQb.escape('id')}`;
            return `${administratorId} NOT IN ${hiddenAdministratorsQuery.getQuery()}`;
        });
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
        // The ApiKey lookup is intentionally not Channel-scoped: the AuthGuard resolves the key
        // via the Channel-aware ApiKeyService.findOneByLookupId() on every request, so a key which
        // gets this far is by definition valid for the current Channel.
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
        await this.checkActiveUserCanGrantRoles(ctx, input.roleIds);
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
        let createdAdministrator = await this.connection
            .getRepository(ctx, Administrator)
            .save(administrator);
        for (const roleId of input.roleIds) {
            createdAdministrator = await this.assignRole(ctx, createdAdministrator.id, roleId);
        }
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
     */
    async update(ctx: RequestContext, input: UpdateAdministratorInput): Promise<Administrator> {
        const administrator = await this.findOne(ctx, input.id);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', input.id);
        }
        if (input.roleIds) {
            await this.checkActiveUserCanGrantRoles(ctx, input.roleIds);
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
        if (input.roleIds) {
            const isSoleSuperAdmin = await this.isSoleSuperadmin(ctx, input.id);
            if (isSoleSuperAdmin) {
                const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
                if (!input.roleIds.find(id => idsAreEqual(id, superAdminRole.id))) {
                    throw new InternalServerError('error.superadmin-must-have-superadmin-role');
                }
            }
            const removeIds = administrator.user.roles
                .map(role => role.id)
                .filter(roleId => (input.roleIds as ID[]).indexOf(roleId) === -1);

            const addIds = (input.roleIds as ID[]).filter(
                roleId => !administrator.user.roles.some(role => role.id === roleId),
            );

            administrator.user.roles = [];
            await this.connection.getRepository(ctx, User).save(administrator.user, { reload: false });
            for (const roleId of input.roleIds) {
                updatedAdministrator = await this.assignRole(ctx, administrator.id, roleId);
            }
            await this.eventBus.publish(new RoleChangeEvent(ctx, updatedAdministrator, addIds, 'assigned'));
            await this.eventBus.publish(new RoleChangeEvent(ctx, updatedAdministrator, removeIds, 'removed'));
        }
        await this.customFieldRelationService.updateRelations(
            ctx,
            Administrator,
            input,
            updatedAdministrator,
        );
        if (resendInviteToNewAddress) {
            updatedAdministrator = await this.resendInvite(ctx, administrator.id);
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
        await this.eventBus.publish(new AdministratorInviteAcceptedEvent(ctx, administrator, result));
        return result;
    }

    /**
     * @description
     * Sends a new invite to an Administrator whose invite is pending or has expired, through the
     * same AuthenticationStrategy as {@link AdministratorService.create}. The previous invite
     * stops working.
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
        const administrator = await this.findOneByUserId(ctx, user.id, ['avatar', 'user']);
        return administrator?.invitedAt ? administrator : undefined;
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
     * Checks that the active user is allowed to grant the specified Roles when creating or
     * updating an Administrator.
     */
    private async checkActiveUserCanGrantRoles(ctx: RequestContext, roleIds: ID[]) {
        if (!(await this.roleService.activeUserHasPermissionsOfRoles(ctx, roleIds))) {
            throw new UserInputError('error.active-user-does-not-have-sufficient-permissions');
        }
    }

    /**
     * @description
     * Assigns a Role to the Administrator's User entity.
     */
    async assignRole(ctx: RequestContext, administratorId: ID, roleId: ID): Promise<Administrator> {
        const administrator = await this.findOne(ctx, administratorId);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', administratorId);
        }
        const role = await this.roleService.findOne(ctx, roleId);
        if (!role) {
            throw new EntityNotFoundError('Role', roleId);
        }
        administrator.user.roles.push(role);
        await this.connection.getRepository(ctx, User).save(administrator.user, { reload: false });
        return administrator;
    }

    /**
     * @description
     * Soft deletes an Administrator (sets the `deletedAt` field).
     */
    async softDelete(ctx: RequestContext, id: ID) {
        const administrator = await this.findOne(ctx, id);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', id);
        }
        const isSoleSuperadmin = await this.isSoleSuperadmin(ctx, id);
        if (isSoleSuperadmin) {
            throw new InternalServerError('error.cannot-delete-sole-superadmin');
        }
        await this.connection.getRepository(ctx, Administrator).update({ id }, { deletedAt: new Date() });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        await this.userService.softDelete(ctx, administrator.user.id);
        await this.eventBus.publish(new AdministratorEvent(ctx, administrator, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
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
     * Resolves to `true` if the administrator ID belongs to the only Administrator
     * with SuperAdmin permissions who can sign in. An Administrator with a pending invite cannot.
     */
    private async isSoleSuperadmin(ctx: RequestContext, id: ID) {
        const superAdminRole = await this.roleService.getSuperAdminRole(ctx);
        const allAdmins = await this.connection.getRepository(ctx, Administrator).find({
            relations: { user: { roles: true } },
            where: { deletedAt: IsNull(), invitedAt: IsNull() },
        });
        const superAdmins = allAdmins.filter(
            admin => !!admin.user.roles.find(r => idsAreEqual(r.id, superAdminRole.id)),
        );
        if (superAdmins.length === 0) {
            return false;
        }
        if (superAdmins.length > 1) {
            return false;
        }
        return idsAreEqual(superAdmins[0].id, id);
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

        const superAdminUser = await this.connection.rawConnection.getRepository(User).findOne({
            where: {
                identifier: superadminCredentials.identifier,
            },
        });

        if (!superAdminUser) {
            const ctx = await this.requestContextService.create({ apiType: 'admin' });
            const superAdminRole = await this.roleService.getSuperAdminRole();
            const administrator = new Administrator({
                emailAddress: superadminCredentials.identifier,
                firstName: 'Super',
                lastName: 'Admin',
            });
            administrator.user = await this.userService.createAdminUser(
                ctx,
                superadminCredentials.identifier,
                superadminCredentials.password,
            );
            const { id } = await this.connection.getRepository(ctx, Administrator).save(administrator);
            // The Administrator is read straight from the repository rather than through findOne(),
            // so bootstrap does not depend on the visibility rule and a later change to that rule
            // cannot stop the SuperAdmin being created.
            const createdAdministrator = await assertFound(
                this.connection.getRepository(ctx, Administrator).findOne({
                    where: { id },
                    relations: { user: { roles: true } },
                }),
            );
            createdAdministrator.user.roles.push(superAdminRole);
            await this.connection.getRepository(ctx, User).save(createdAdministrator.user, { reload: false });
        } else {
            const superAdministrator = await this.connection.rawConnection
                .getRepository(Administrator)
                .findOne({
                    where: {
                        user: {
                            id: superAdminUser.id,
                        },
                    },
                });
            if (!superAdministrator) {
                const administrator = new Administrator({
                    emailAddress: superadminCredentials.identifier,
                    firstName: 'Super',
                    lastName: 'Admin',
                });
                const createdAdministrator = await this.connection.rawConnection
                    .getRepository(Administrator)
                    .save(administrator);
                createdAdministrator.user = superAdminUser;
                await this.connection.rawConnection.getRepository(Administrator).save(createdAdministrator);
            } else if (superAdministrator.deletedAt != null) {
                superAdministrator.deletedAt = null;
                await this.connection.rawConnection.getRepository(Administrator).save(superAdministrator);
            }

            if (superAdminUser.deletedAt != null) {
                superAdminUser.deletedAt = null;
                await this.connection.rawConnection.getRepository(User).save(superAdminUser);
            }
        }
    }
}
