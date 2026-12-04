import { Injectable } from '@nestjs/common';
import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, UnverifiedExternalEmailError } from '../../../common/error/errors';
import { isEmailAddressLike, normalizeEmailAddress } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Administrator } from '../../../entity/administrator/administrator.entity';
import { ExternalAuthenticationMethod } from '../../../entity/authentication-method/external-authentication-method.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { Role } from '../../../entity/role/role.entity';
import { User } from '../../../entity/user/user.entity';
import { AdministratorService } from '../../services/administrator.service';
import { ChannelService } from '../../services/channel.service';
import { CustomerService } from '../../services/customer.service';
import { HistoryService } from '../../services/history.service';
import { RoleAssignmentService } from '../../services/role-assignment.service';
import { RoleService } from '../../services/role.service';
import { IdentityScopeService } from '../identity-scope/identity-scope.service';
import { StoredMediaUpload } from '../stored-media/stored-media.service';
import { getRoleOwnerScope, RoleAssignmentPair } from '../utils/role-assignment-scope';

/**
 * @description
 * This is a helper service which exposes methods related to looking up and creating Users based on an
 * external {@link AuthenticationStrategy}.
 *
 * @docsCategory auth
 */
@Injectable()
export class ExternalAuthenticationService {
    constructor(
        private connection: TransactionalConnection,
        private roleAssignmentService: RoleAssignmentService,
        private historyService: HistoryService,
        private customerService: CustomerService,
        private administratorService: AdministratorService,
        private channelService: ChannelService,
        private roleService: RoleService,
        private identityScopeService: IdentityScopeService,
    ) {}

    /**
     * @description
     * Looks up a User based on their identifier from an external authentication
     * provider, ensuring this User is associated with a Customer account.
     *
     * The lookup is always limited to Customers in the identity scope of the active Channel (see
     * {@link IdentityScopeStrategy}), because the same external identity can belong to a different
     * Customer in each scope. By default the Customer must also be a member of the active Channel.
     * Pass `false` as the `checkCurrentChannelOnly` argument to accept any Channel in the scope.
     */
    async findCustomerUser(
        ctx: RequestContext,
        strategy: string,
        externalIdentifier: string,
        checkCurrentChannelOnly = true,
    ): Promise<User | undefined> {
        // The same external identity can be linked to a different customer User in each identity
        // scope, so the lookup is limited to Users whose Customer is in the active scope.
        const identityScope = await this.identityScopeService.getActiveScope(ctx);
        const user = await this.findUserByExternalIdentity(ctx, strategy, externalIdentifier, qb =>
            qb
                .innerJoin(Customer, 'customer', 'customer.userId = user.id')
                .andWhere('customer.deletedAt IS NULL')
                .andWhere('customer.identityScope = :identityScope', { identityScope }),
        );

        if (user) {
            // Ensure this User is associated with a Customer
            const customer = await this.customerService.findOneByUserId(
                ctx,
                user.id,
                checkCurrentChannelOnly,
            );
            if (customer) {
                return user;
            }
        }
    }

    /**
     * @description
     * Looks up a User based on their identifier from an external authentication
     * provider, ensuring this User is associated with an Administrator account.
     */
    async findAdministratorUser(
        ctx: RequestContext,
        strategy: string,
        externalIdentifier: string,
    ): Promise<User | undefined> {
        // Joined on the Administrator so that a customer User linked to the same external identity
        // is never returned instead.
        const user = await this.findUserByExternalIdentity(ctx, strategy, externalIdentifier, qb =>
            qb
                .innerJoin(Administrator, 'administrator', 'administrator.userId = user.id')
                .andWhere('administrator.deletedAt IS NULL'),
        );
        if (user) {
            // Ensure this User is associated with an Administrator
            const administrator = await this.administratorService.findOneByUserId(ctx, user.id);
            if (administrator) {
                return user;
            }
        }
    }

    /**
     * @description
     * If a customer has been successfully authenticated by an external authentication provider, yet cannot
     * be found using `findCustomerUser`, then we need to create a new User and
     * Customer record in Vendure for that user. This method encapsulates that logic as well as additional
     * housekeeping such as adding a record to the Customer's history.
     *
     * If a User account already exists with the same email address, the external authentication method will
     * only be linked to that existing account when `config.verified` is `true`. An {@link AuthenticationStrategy}
     * MUST therefore only set `verified: true` when the external provider has verified that the authenticating
     * user owns the email address. Attempting to link an unverified external identity to an existing account
     * will throw an {@link UnverifiedExternalEmailError}.
     */
    async createCustomerAndUser(
        ctx: RequestContext,
        config: {
            strategy: string;
            externalIdentifier: string;
            emailAddress: string;
            firstName: string;
            lastName: string;
            verified?: boolean;
        },
    ): Promise<User> {
        let user: User;
        const emailAddress = normalizeEmailAddress(config.emailAddress);

        const existingUser = await this.findExistingCustomerUserByEmailAddress(ctx, emailAddress);

        if (existingUser) {
            const isAlreadyLinked = existingUser.authenticationMethods.some(
                method =>
                    method instanceof ExternalAuthenticationMethod &&
                    method.strategy === config.strategy &&
                    method.externalIdentifier === config.externalIdentifier,
            );
            if (isAlreadyLinked) {
                // The strategy did not find the User because its Customer is not in the current
                // Channel yet. This external identity is linked to the User already, so there is
                // nothing to create or verify.
                return existingUser;
            }
            // SECURITY: only link a newly-presented external identity to a pre-existing account when the
            // external provider has verified ownership of the email address. Without this check, an attacker
            // who presents a victim's (unverified) email via an external provider that does not validate email
            // ownership could have their external identity bound to the victim's existing account, taking it over.
            if (!config.verified) {
                throw new UnverifiedExternalEmailError();
            }
            user = existingUser;
        } else {
            // Customer permissions derive from the Customer's channel
            // memberships at permission-resolution time — no role bookkeeping needed.
            user = new User({
                identifier: emailAddress,
                verified: config.verified || false,
                authenticationMethods: [],
            });
        }
        const authMethod = await this.connection.getRepository(ctx, ExternalAuthenticationMethod).save(
            new ExternalAuthenticationMethod({
                externalIdentifier: config.externalIdentifier,
                strategy: config.strategy,
            }),
        );

        user.authenticationMethods = [...(user.authenticationMethods || []), authMethod];
        const savedUser = await this.connection.getRepository(ctx, User).save(user);

        let customer: Customer;
        // The existing Customer may be in another Channel. It is not assigned to the current Channel
        // here: CustomerChannelAssignmentService does that on the next request, if the
        // CustomerChannelAssignmentStrategy allows it.
        const existingCustomer = await this.customerService.findOneByUserId(ctx, savedUser.id, false);
        if (existingCustomer) {
            customer = existingCustomer;
        } else {
            customer = new Customer({
                emailAddress,
                identityScope: await this.identityScopeService.getActiveScope(ctx),
                firstName: config.firstName,
                lastName: config.lastName,
                user: savedUser,
            });
            await this.channelService.assignToCurrentChannel(customer, ctx);
            await this.connection.getRepository(ctx, Customer).save(customer);
        }

        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_REGISTERED,
            data: {
                strategy: config.strategy,
            },
        });

        if (config.verified) {
            await this.historyService.createHistoryEntryForCustomer({
                customerId: customer.id,
                ctx,
                type: HistoryEntryType.CUSTOMER_VERIFIED,
                data: {
                    strategy: config.strategy,
                },
            });
        }

        return savedUser;
    }

    /**
     * @description
     * If an administrator has been successfully authenticated by an external authentication provider, yet cannot
     * be found using `findAdministratorUser`, then we need to create a new User and
     * Administrator record in Vendure for that user.
     */
    async createAdministratorAndUser(
        ctx: RequestContext,
        config: {
            strategy: string;
            externalIdentifier: string;
            identifier: string;
            emailAddress?: string;
            firstName?: string;
            lastName?: string;
            /**
             * Roles to grant. A Role owned by a Store or Seller is granted at that scope; a global
             * Role in the Store of the active Channel, which the client chooses with the
             * vendure-token header. To name the Store, use roleAssignments.
             *
             * @deprecated since 4.0.0, use roleAssignments
             */
            roles?: Role[];
            /**
             * The Roles to grant, each in the Store of the given Channel. The Role must be
             * assignable there: a global Role in any Store, a Store's own Role in that Store only.
             *
             * @since 4.0.0
             */
            roleAssignments?: Array<{ role: Role; channelId: ID }>;
            /** An optional provider profile image to use as the Administrator avatar. */
            avatar?: Promise<StoredMediaUpload> | StoredMediaUpload;
        },
    ) {
        const newUser = new User({
            identifier: config.identifier,
            verified: true,
        });

        const authMethod = await this.connection.getRepository(ctx, ExternalAuthenticationMethod).save(
            new ExternalAuthenticationMethod({
                externalIdentifier: config.externalIdentifier,
                strategy: config.strategy,
            }),
        );

        newUser.authenticationMethods = [authMethod];
        const savedUser = await this.connection.getRepository(ctx, User).save(newUser);
        // The strategy has already decided which Roles this User gets and there is no actor
        // whose grant rights could apply, so the write goes through the unauthorized
        // primitive, which still enforces Role ownership. The Store of a Channel has its id.
        const pairs: RoleAssignmentPair[] = (config.roleAssignments ?? []).map(({ role, channelId }) => ({
            roleId: role.id,
            scope: { storeId: channelId, sellerId: null },
        }));
        // A global Role in `roles` is assigned as the deprecated `roleIds` inputs assign it: in
        // the request's Store, and the SuperAdmin Role globally. A Role owned by a Store or Seller
        // is assigned there, the only scope it allows.
        // TODO(v4-channels P4-1): give the strategy config an explicit scope per Role, so a strategy can grant a global Role globally.
        const roles = config.roles ?? [];
        pairs.push(
            ...(await this.roleAssignmentService.getDeprecatedInputPairs(
                ctx,
                roles.filter(role => this.roleService.isGlobalRole(role)).map(role => role.id),
            )),
            ...roles
                .filter(role => !this.roleService.isGlobalRole(role))
                .map(role => ({ roleId: role.id, scope: getRoleOwnerScope(role) })),
        );
        await this.roleAssignmentService.createAssignments(ctx, savedUser.id, pairs);

        const administrator = await this.connection.getRepository(ctx, Administrator).save(
            new Administrator({
                emailAddress: config.emailAddress,
                firstName: config.firstName,
                lastName: config.lastName,
                user: savedUser,
            }),
        );

        if (config.avatar) {
            // The request is still anonymous at this point, so the visibility-scoped setAvatar()
            // would not find the Administrator which has just been created above.
            await this.administratorService.setAvatarWithoutVisibilityCheck(
                ctx,
                administrator.id,
                config.avatar,
            );
        }

        return savedUser;
    }

    /**
     * @description
     * Sets or removes the avatar belonging to an externally-authenticated Administrator.
     * This allows an authentication strategy to synchronize a provider profile image without
     * needing to look up the Administrator or manage the underlying system Asset.
     *
     * @example
     * ```ts
     * import { Readable } from 'stream';
     *
     * const response = await fetch(googleProfile.picture);
     * const image = Buffer.from(await response.arrayBuffer());
     * await externalAuthenticationService.setAdministratorAvatar(ctx, user.id, {
     *     filename: `${googleProfile.sub}.jpg`,
     *     mimetype: response.headers.get('content-type') ?? 'image/jpeg',
     *     createReadStream: () => Readable.from([image]),
     * });
     * ```
     */
    async setAdministratorAvatar(
        ctx: RequestContext,
        userId: ID,
        avatar: Promise<StoredMediaUpload> | StoredMediaUpload | null,
    ): Promise<Administrator> {
        const administrator = await this.administratorService.findOneByUserId(ctx, userId);
        if (!administrator) {
            throw new EntityNotFoundError('Administrator', userId);
        }
        // An authentication strategy calls this while the request is still anonymous, which the
        // visibility rule applied by setAvatar() would reject.
        return this.administratorService.setAvatarWithoutVisibilityCheck(ctx, administrator.id, avatar);
    }

    /**
     * @description
     * Looks up any User, customer or administrator, by an external identity.
     *
     * @deprecated Use {@link ExternalAuthenticationService.findCustomerUser} or
     * {@link ExternalAuthenticationService.findAdministratorUser}. With a non-global
     * {@link IdentityScopeStrategy} one external identity can be linked to a different customer User
     * in each identity scope, and this method returns any one of them.
     */
    async findUser(
        ctx: RequestContext,
        strategy: string,
        externalIdentifier: string,
    ): Promise<User | undefined> {
        return this.findUserByExternalIdentity(ctx, strategy, externalIdentifier, qb => qb);
    }

    private async findUserByExternalIdentity(
        ctx: RequestContext,
        strategy: string,
        externalIdentifier: string,
        restrict: (qb: SelectQueryBuilder<User>) => SelectQueryBuilder<User>,
    ): Promise<User | undefined> {
        const qb = this.connection
            .getRepository(ctx, User)
            .createQueryBuilder('user')
            .leftJoinAndSelect('user.authenticationMethods', 'aums')
            .innerJoin('user.authenticationMethods', 'authMethod')
            .andWhere('authMethod.externalIdentifier = :externalIdentifier', { externalIdentifier })
            .andWhere('authMethod.strategy = :strategy', { strategy })
            .andWhere('user.deletedAt IS NULL');
        const user = await restrict(qb).getOne();
        return user ?? undefined;
    }

    private async findExistingCustomerUserByEmailAddress(ctx: RequestContext, emailAddress: string) {
        // Prefer a Customer in the current Channel, as several Customers can have the same email
        // address in different case. See #5559
        return (
            // TODO(v4-channels P5-1): the customer lookup by email is scoped by the CustomerPool; pass ctx.pool instead of the Channel id.
            (await this.findCustomerUserByEmailAddress(ctx, emailAddress, ctx.channelId)) ??
            this.findCustomerUserByEmailAddress(ctx, emailAddress)
        );
    }

    private async findCustomerUserByEmailAddress(ctx: RequestContext, emailAddress: string, channelId?: ID) {
        const qb = this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            // A guest Customer has no User, so it must not hide a registered account.
            .innerJoinAndSelect('customer.user', 'user')
            .leftJoin('customer.channels', 'channel')
            .leftJoinAndSelect('user.authenticationMethods', 'authMethod')
            .andWhere('user.deletedAt IS NULL')
            .andWhere('customer.identityScope = :identityScope', {
                identityScope: await this.identityScopeService.getActiveScope(ctx),
            })
            // Use the oldest of several matching Customers, so that the result does not depend
            // on the database.
            .orderBy('customer.createdAt', 'ASC');
        if (channelId) {
            qb.andWhere('channel.id = :channelId', { channelId });
        }
        // The email address is already normalized. Compare case-insensitively, so that a Customer
        // whose email address was saved with capital letters is also found. See #5559
        const column = isEmailAddressLike(emailAddress)
            ? 'LOWER(customer.emailAddress)'
            : 'customer.emailAddress';
        qb.andWhere(`${column} = :emailAddress`, { emailAddress });
        const customer = await qb.getOne();

        return customer?.user;
    }

    /**
     * @description
     * Looks up a User based on their identifier from an external authentication
     * provider. Creates the user if does not exist. Unlike `findCustomerUser` and `findAdministratorUser`,
     * this method does not enforce that the User is associated with an Administrator account.
     *
     * Customer Users are never returned: with a non-global {@link IdentityScopeStrategy} one external
     * identity can belong to a different customer User in each identity scope, and an Administrator
     * attached to one of them would share its login. Use `findCustomerUser` and `createCustomerAndUser`
     * for customers.
     *
     */
    async createUser(
        ctx: RequestContext,
        config: {
            strategy: string;
            externalIdentifier: string;
        },
    ): Promise<User> {
        const user = await this.findUserByExternalIdentity(
            ctx,
            config.strategy,
            config.externalIdentifier,
            qb =>
                qb
                    .leftJoin(Customer, 'customer', 'customer.userId = user.id')
                    .andWhere('customer.id IS NULL'),
        );
        if (user) {
            return user;
        }
        const newUser = new User();
        const authMethod = await this.connection.getRepository(ctx, ExternalAuthenticationMethod).save(
            new ExternalAuthenticationMethod({
                externalIdentifier: config.externalIdentifier,
                strategy: config.strategy,
            }),
        );
        newUser.identifier = config.externalIdentifier;
        newUser.authenticationMethods = [authMethod];
        const savedUser = await this.connection.getRepository(ctx, User).save(newUser);
        return savedUser;
    }
}
