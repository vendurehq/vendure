import { Injectable } from '@nestjs/common';
import {
    RegisterCustomerAccountResult,
    RegisterCustomerInput,
    UpdateCustomerInput as UpdateCustomerShopInput,
    // Both APIs declare a `VerifyCustomerAccountResult`, with different members.
    VerifyCustomerAccountResult as VerifyCustomerAccountShopResult,
} from '@vendure/common/lib/generated-shop-types';
import {
    AddNoteToCustomerInput,
    CreateAddressInput,
    CreateCustomerInput,
    CreateCustomerResult,
    CustomerFilterParameter,
    DeletionResponse,
    DeletionResult,
    HistoryEntryType,
    OrderAddress,
    UpdateAddressInput,
    UpdateCustomerInput,
    UpdateCustomerNoteInput,
    UpdateCustomerResult,
    VerifyCustomerAccountResult as VerifyCustomerAccountAdminResult,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { IsNull, Not } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { ErrorResultUnion, isGraphQlErrorResult } from '../../common/error/error-result';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../common/error/errors';
import { EmailAddressConflictError as EmailAddressConflictAdminError } from '../../common/error/generated-graphql-admin-errors';
import {
    EmailAddressConflictError,
    IdentifierChangeTokenExpiredError,
    IdentifierChangeTokenInvalidError,
    MissingPasswordError,
    PasswordResetTokenExpiredError,
    PasswordResetTokenInvalidError,
    PasswordValidationError,
    VerificationTokenInvalidError,
} from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual, normalizeEmailAddress } from '../../common/utils';
import { NATIVE_AUTH_STRATEGY_NAME } from '../../config/auth/native-authentication-strategy';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Address } from '../../entity/address/address.entity';
import { NativeAuthenticationMethod } from '../../entity/authentication-method/native-authentication-method.entity';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { HistoryEntry } from '../../entity/history-entry/history-entry.entity';
import { Order } from '../../entity/order/order.entity';
import { User } from '../../entity/user/user.entity';
import { EventBus } from '../../event-bus/event-bus';
import { AccountRegistrationEvent } from '../../event-bus/events/account-registration-event';
import { AccountVerifiedEvent } from '../../event-bus/events/account-verified-event';
import { CustomerAddressEvent } from '../../event-bus/events/customer-address-event';
import { CustomerEvent } from '../../event-bus/events/customer-event';
import { IdentifierChangeEvent } from '../../event-bus/events/identifier-change-event';
import { IdentifierChangeRequestEvent } from '../../event-bus/events/identifier-change-request-event';
import { PasswordResetEvent } from '../../event-bus/events/password-reset-event';
import { PasswordResetVerifiedEvent } from '../../event-bus/events/password-reset-verified-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { IdentityScopeService } from '../helpers/identity-scope/identity-scope.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { TranslatorService } from '../helpers/translator/translator.service';
import { addressToLine } from '../helpers/utils/address-to-line';
import { patchEntity } from '../helpers/utils/patch-entity';

import { ChannelService } from './channel.service';
import { CountryService } from './country.service';
import { HistoryService } from './history.service';
import { UserService } from './user.service';

/**
 * @description
 * Contains methods relating to {@link Customer} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class CustomerService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private userService: UserService,
        private countryService: CountryService,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private historyService: HistoryService,
        private channelService: ChannelService,
        private customFieldRelationService: CustomFieldRelationService,
        private translator: TranslatorService,
        private identityScopeService: IdentityScopeService,
    ) {}

    findAll(
        ctx: RequestContext,
        options: ListQueryOptions<Customer> | undefined,
        relations: RelationPaths<Customer> = [],
    ): Promise<PaginatedList<Customer>> {
        const customPropertyMap: { [name: string]: string } = {};
        const hasPostalCodeFilter = this.listQueryBuilder.filterObjectHasProperty<CustomerFilterParameter>(
            options?.filter,
            'postalCode',
        );
        if (hasPostalCodeFilter) {
            relations.push('addresses');
            customPropertyMap.postalCode = 'addresses.postalCode';
        }
        return this.listQueryBuilder
            .build(Customer, options, {
                relations,
                // TODO(v4-channels P5-1): Customer membership is by CustomerPool; list customers in ctx.pool, not the Channel.
                channelId: ctx.channelId,
                where: { deletedAt: IsNull() },
                ctx,
                customPropertyMap,
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    findOne(
        ctx: RequestContext,
        id: ID,
        relations: RelationPaths<Customer> = [],
    ): Promise<Customer | undefined> {
        return (
            this.connection
                // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
                .findOneInChannel(ctx, Customer, id, ctx.channelId, {
                    relations,
                    where: { deletedAt: IsNull() },
                })
                .then(result => result ?? undefined)
        );
    }

    /**
     * @description
     * Returns the Customer entity associated with the given userId, if one exists.
     * Setting `filterOnChannel` to `true` (the default) limits the result to a Customer which is
     * assigned to the active Channel and belongs to its identity scope (see
     * {@link IdentityScopeStrategy}), that is, a Customer who may act on the active Channel.
     */
    async findOneByUserId(
        ctx: RequestContext,
        userId: ID,
        filterOnChannel = true,
    ): Promise<Customer | undefined> {
        let query = this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            .leftJoin('customer.channels', 'channel')
            .leftJoinAndSelect('customer.user', 'user')
            .where('user.id = :userId', { userId })
            .andWhere('customer.deletedAt is null');
        if (filterOnChannel) {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; a context without a Channel becomes a context without a pool (ctx.pool).
            if (ctx.channelId == null) {
                // e.g. `RequestContext.empty()`: no Customer is a member of a Channel with no id.
                return undefined;
            }
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; filter by ctx.pool, not the Channel.
            query = query.andWhere('channel.id = :channelId', { channelId: ctx.channelId });
            // Membership alone is not enough: every Customer is also joined to the default Channel
            // for Admin API visibility. A Customer only acts on a Channel in its own identity scope.
            query = query.andWhere('customer.identityScope = :identityScope', {
                identityScope: await this.identityScopeService.getActiveScope(ctx),
            });
        }
        return query.getOne().then(result => result ?? undefined);
    }

    /**
     * @description
     * Returns all {@link Address} entities associated with the specified Customer.
     */
    findAddressesByCustomerId(ctx: RequestContext, customerId: ID): Promise<Address[]> {
        return this.connection
            .getRepository(ctx, Address)
            .createQueryBuilder('address')
            .leftJoinAndSelect('address.country', 'country')
            .leftJoinAndSelect('country.translations', 'countryTranslation')
            .where('address.customer = :id', { id: customerId })
            .getMany()
            .then(addresses => {
                addresses.forEach(address => {
                    address.country = this.translator.translate(address.country, ctx);
                });
                return addresses;
            });
    }

    /**
     * @description
     * Returns a list of all {@link CustomerGroup} entities.
     */
    async getCustomerGroups(ctx: RequestContext, customerId: ID): Promise<CustomerGroup[]> {
        const customerWithGroups = await this.connection.findOneInChannel(
            ctx,
            Customer,
            customerId,
            // TODO(v4-channels P5-1): customer groups are scoped by CustomerPool; filter by ctx.pool, not the Channel.
            ctx?.channelId,
            {
                relations: ['groups'],
                where: {
                    deletedAt: IsNull(),
                },
            },
        );
        if (customerWithGroups) {
            return customerWithGroups.groups;
        } else {
            return [];
        }
    }

    /**
     * @description
     * Creates a new Customer, including creation of a new User. Customer permissions are
     * derived from channel membership (see {@link CUSTOMER_PERMISSIONS}), so no Role is
     * involved.
     *
     * If the `password` argument is specified, the Customer will be immediately verified. If not,
     * then an {@link AccountRegistrationEvent} is published, so that the customer can have their
     * email address verified and set their password in a later step using the `verifyCustomerEmailAddress()`
     * method.
     *
     * This method is intended to be used in admin-created Customer flows.
     */
    async create(
        ctx: RequestContext,
        input: CreateCustomerInput,
        password?: string,
    ): Promise<ErrorResultUnion<CreateCustomerResult, Customer>> {
        input.emailAddress = normalizeEmailAddress(input.emailAddress);
        const identityScope = await this.identityScopeService.getActiveScope(ctx);
        const customer = new Customer({ ...input, identityScope });

        const existingCustomerInChannel = await this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            .leftJoin('customer.channels', 'channel')
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; the email uniqueness check runs in ctx.pool.
            .where('channel.id = :channelId', { channelId: ctx.channelId })
            .andWhere('customer.emailAddress = :emailAddress', { emailAddress: input.emailAddress })
            // Every Customer is joined to the default Channel, so membership alone would match
            // Customers of other identity scopes there.
            .andWhere('customer.identityScope = :identityScope', { identityScope })
            .andWhere('customer.deletedAt is null')
            .getOne();

        if (existingCustomerInChannel) {
            return new EmailAddressConflictAdminError();
        }

        const existingCustomer = await this.connection.getRepository(ctx, Customer).findOne({
            relations: { channels: true },
            where: {
                emailAddress: input.emailAddress,
                identityScope,
                deletedAt: IsNull(),
            },
        });
        const existingUser = await this.userService.getUserByEmailAddress(
            ctx,
            input.emailAddress,
            'customer',
        );

        if (existingCustomer && existingUser) {
            // Customer already exists, bring to this Channel
            await this.assignExistingCustomerToChannel(ctx, existingCustomer);
            const updatedCustomer = patchEntity(existingCustomer, input);
            const saved = await this.connection.getRepository(ctx, Customer).save(updatedCustomer);
            await this.customFieldRelationService.updateRelations(ctx, Customer, input, saved);
            return saved;
        } else if (existingCustomer || existingUser) {
            // Not sure when this situation would occur
            return new EmailAddressConflictAdminError();
        }
        const customerUser = await this.userService.createCustomerUser(ctx, input.emailAddress, password);
        if (isGraphQlErrorResult(customerUser)) {
            return customerUser;
        }
        customer.user = customerUser;

        if (password && password !== '') {
            const verificationToken = customer.user.getNativeAuthenticationMethod().verificationToken;
            if (verificationToken) {
                const result = await this.userService.verifyUserByToken(ctx, verificationToken);
                if (isGraphQlErrorResult(result)) {
                    // In theory this should never be reached, so we will just
                    // throw the result
                    throw result;
                } else {
                    customer.user = result;
                }
            }
        }
        await this.eventBus.publish(new AccountRegistrationEvent(ctx, customer.user));
        await this.channelService.assignToCurrentChannel(customer, ctx);
        const createdCustomer = await this.connection.getRepository(ctx, Customer).save(customer);
        await this.customFieldRelationService.updateRelations(ctx, Customer, input, createdCustomer);
        await this.historyService.createHistoryEntryForCustomer({
            ctx,
            customerId: createdCustomer.id,
            type: HistoryEntryType.CUSTOMER_REGISTERED,
            data: {
                strategy: NATIVE_AUTH_STRATEGY_NAME,
            },
        });

        if (customer.user?.verified) {
            await this.createVerifiedHistoryEntry(ctx, createdCustomer.id);
        }
        await this.eventBus.publish(new CustomerEvent(ctx, createdCustomer, 'created', input));
        return createdCustomer;
    }

    async update(ctx: RequestContext, input: UpdateCustomerShopInput & { id: ID }): Promise<Customer>;
    async update(
        ctx: RequestContext,
        input: UpdateCustomerInput,
    ): Promise<ErrorResultUnion<UpdateCustomerResult, Customer>>;
    async update(
        ctx: RequestContext,
        input: UpdateCustomerInput | (UpdateCustomerShopInput & { id: ID }),
    ): Promise<ErrorResultUnion<UpdateCustomerResult, Customer>> {
        const hasEmailAddress = (i: any): i is UpdateCustomerInput & { emailAddress: string } =>
            Object.hasOwnProperty.call(i, 'emailAddress');

        const customer = await this.connection.getEntityOrThrow(ctx, Customer, input.id, {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
        });

        if (hasEmailAddress(input)) {
            input.emailAddress = normalizeEmailAddress(input.emailAddress);
            // A Customer may have been saved with capital letters, so the stored email address is
            // normalized too. A difference only in case is not a new email address. See #5559
            if (input.emailAddress !== normalizeEmailAddress(customer.emailAddress)) {
                const existingCustomerInChannel = await this.connection
                    .getRepository(ctx, Customer)
                    .createQueryBuilder('customer')
                    .leftJoin('customer.channels', 'channel')
                    // TODO(v4-channels P5-1): Customer membership is by CustomerPool; the email uniqueness check runs in ctx.pool.
                    .where('channel.id = :channelId', { channelId: ctx.channelId })
                    .andWhere('customer.emailAddress = :emailAddress', {
                        emailAddress: input.emailAddress,
                    })
                    .andWhere('customer.identityScope = :identityScope', {
                        identityScope: customer.identityScope,
                    })
                    .andWhere('customer.id != :customerId', { customerId: input.id })
                    .andWhere('customer.deletedAt is null')
                    .getOne();

                if (existingCustomerInChannel) {
                    return new EmailAddressConflictAdminError();
                }

                if (customer.user) {
                    // The conflict is checked in the Customer's own scope, which can differ from the
                    // scope of the Channel the administrator is working on.
                    const existingUserWithEmailAddress = await this.userService.getUserByEmailAddress(
                        ctx,
                        input.emailAddress,
                        'customer',
                        customer.identityScope,
                    );

                    if (
                        existingUserWithEmailAddress &&
                        !idsAreEqual(customer.user.id, existingUserWithEmailAddress.id)
                    ) {
                        return new EmailAddressConflictAdminError();
                    }

                    await this.userService.changeUserAndNativeIdentifier(
                        ctx,
                        customer.user.id,
                        input.emailAddress,
                    );
                }
            } else if (input.emailAddress !== customer.emailAddress) {
                // Only the case differs. Another Customer may already use the lowercase form, as
                // external logins before #5559 could create a second Customer for it. In that case
                // the stored email address is kept, so that no two Customers have the same email
                // address.
                const otherCustomerWithEmailAddress = await this.connection
                    .getRepository(ctx, Customer)
                    .createQueryBuilder('customer')
                    .where('customer.emailAddress = :emailAddress', { emailAddress: input.emailAddress })
                    .andWhere('customer.identityScope = :identityScope', {
                        identityScope: customer.identityScope,
                    })
                    .andWhere('customer.id != :customerId', { customerId: input.id })
                    .andWhere('customer.deletedAt is null')
                    .getOne();

                if (otherCustomerWithEmailAddress) {
                    input.emailAddress = customer.emailAddress;
                } else if (customer.user) {
                    await this.userService.changeUserAndNativeIdentifier(
                        ctx,
                        customer.user.id,
                        input.emailAddress,
                    );
                }
            }
        }

        const updatedCustomer = patchEntity(customer, input);
        await this.connection.getRepository(ctx, Customer).save(updatedCustomer, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Customer, input, updatedCustomer);
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_DETAIL_UPDATED,
            data: {
                input,
            },
        });
        await this.eventBus.publish(new CustomerEvent(ctx, customer, 'updated', input));
        return assertFound(this.findOne(ctx, customer.id));
    }

    /**
     * @description
     * Registers a new Customer account with the {@link NativeAuthenticationStrategy} and starts
     * the email verification flow (unless {@link AuthOptions} `requireVerification` is set to `false`)
     * by publishing an {@link AccountRegistrationEvent}.
     *
     * If an account with the given email address already exists via another authentication method
     * (for example an external/SSO strategy) and has no native credential yet, a native credential is
     * added in an unactivated state (no password) and an {@link AccountRegistrationEvent} is always
     * published, even when `requireVerification` is `false`. The password can then only be set by
     * whoever controls the email address, by completing the verification flow. This prevents an
     * unauthenticated caller from taking over such an account by registering a password against it.
     *
     * This method is intended to be used in storefront Customer-creation flows.
     */
    async registerCustomerAccount(
        ctx: RequestContext,
        input: RegisterCustomerInput,
    ): Promise<RegisterCustomerAccountResult | EmailAddressConflictError | PasswordValidationError> {
        if (!this.configService.authOptions.requireVerification) {
            if (!input.password) {
                return new MissingPasswordError();
            }
        }
        let user = await this.userService.getUserByEmailAddress(ctx, input.emailAddress);
        const isExistingUser = !!user;
        const nativeAuthMethod = user?.authenticationMethods.find(
            (m): m is NativeAuthenticationMethod => m instanceof NativeAuthenticationMethod,
        );
        const hasNativeAuthMethod = !!nativeAuthMethod;
        // True when we are adding a native credential to a pre-existing account (e.g. SSO-only). In
        // that case the credential is created unactivated and must be confirmed via email before use.
        const addingUnactivatedNativeMethod = isExistingUser && !hasNativeAuthMethod;
        // True when a previous registration already added an unactivated credential to this account
        // and nobody has claimed it yet: it carries a verification token and no password. Re-issue the
        // token instead of returning early, otherwise the first attempt would be the only chance the
        // mailbox owner ever gets to set a password.
        //
        // A verified account can also carry a token beside a real password, because
        // `resetPasswordByToken` in earlier releases set `verified` without clearing the token. That
        // credential is usable and its owner logs in with it, so it is not pending activation. Testing
        // the token alone would put those accounts on the registration path, where an anonymous caller
        // could rotate their token and send them a verification email on demand (GHSA-wr5h-x3x6-4h23).
        const reissueUnactivatedNativeMethod =
            !!user &&
            user.verified &&
            nativeAuthMethod?.verificationToken != null &&
            (await this.userService.nativeCredentialAwaitsActivation(ctx, user.id));
        // Either way the registration ends with a credential that still needs email confirmation.
        const pendingNativeActivation = addingUnactivatedNativeMethod || reissueUnactivatedNativeMethod;
        if (user && user.verified) {
            if (hasNativeAuthMethod && !reissueUnactivatedNativeMethod) {
                // If the user has already been verified and has already
                // registered with the native authentication strategy, do nothing.
                return { success: true };
            }
        }
        const customFields = (input as any).customFields;
        // The caller of this mutation is unauthenticated and has not proven they own the email address.
        // So when an account already exists for it, the caller-supplied profile fields must NOT be
        // written. createOrUpdate would patchEntity them onto the real owner's Customer, which lets an
        // attacker blank or overwrite their name, phone number and custom fields (GHSA-wr5h-x3x6-4h23).
        // A Customer with no User (a guest checkout) is not an account, so that one is still filled in.
        const customer = await this.createOrUpdate(
            ctx,
            isExistingUser
                ? { emailAddress: input.emailAddress }
                : {
                      emailAddress: input.emailAddress,
                      title: input.title || '',
                      firstName: input.firstName || '',
                      lastName: input.lastName || '',
                      phoneNumber: input.phoneNumber || '',
                      ...(customFields ? { customFields } : {}),
                  },
        );
        if (isGraphQlErrorResult(customer)) {
            return customer;
        }
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_REGISTERED,
            data: {
                strategy: NATIVE_AUTH_STRATEGY_NAME,
            },
        });
        if (!user) {
            const customerUser = await this.userService.createCustomerUser(
                ctx,
                input.emailAddress,
                input.password || undefined,
            );
            if (isGraphQlErrorResult(customerUser)) {
                return customerUser;
            } else {
                user = customerUser;
            }
        }
        if (pendingNativeActivation) {
            // This is the caller that must not let the supplied password reach storage: doing so would
            // let an unauthenticated caller set a working password on someone else's account
            // (GHSA-wr5h-x3x6-4h23). The User's `verified` state is left untouched, so an existing SSO
            // login keeps working.
            const addResult = await this.userService.addUnactivatedNativeAuthenticationMethod(
                ctx,
                user,
                input.emailAddress,
                input.password || undefined,
            );
            if (isGraphQlErrorResult(addResult)) {
                return addResult;
            }
            user = addResult;
        } else if (!hasNativeAuthMethod) {
            const addAuthenticationResult = await this.userService.addNativeAuthenticationMethod(
                ctx,
                user,
                input.emailAddress,
                input.password || undefined,
            );
            if (isGraphQlErrorResult(addAuthenticationResult)) {
                return addAuthenticationResult;
            } else {
                user = addAuthenticationResult;
            }
        }
        if (!user.verified && !pendingNativeActivation) {
            // Issue a verification token for a brand-new or still-pending native registration. When we
            // just added or refreshed an unactivated native method above, it already carries a fresh
            // token, so we skip this to avoid persisting a second one that invalidates the first.
            user = await this.userService.setVerificationToken(ctx, user);
        }

        customer.user = user;
        await this.connection.getRepository(ctx, User).save(user, { reload: false });
        await this.connection.getRepository(ctx, Customer).save(customer, { reload: false });
        if (!user.verified || pendingNativeActivation) {
            // Publish the registration event when there is a pending verification: either a brand-new
            // unverified account, or an unactivated native credential on an existing account (which
            // needs email confirmation before the password can be set, regardless of the
            // `requireVerification` setting).
            await this.eventBus.publish(new AccountRegistrationEvent(ctx, user));
        } else {
            await this.createVerifiedHistoryEntry(ctx, customer.id);
        }
        return { success: true };
    }

    /**
     * @description
     * Refreshes a stale email address verification token by generating a new one and
     * publishing a {@link AccountRegistrationEvent}.
     */
    async refreshVerificationToken(ctx: RequestContext, emailAddress: string): Promise<void> {
        const user = await this.userService.getUserByEmailAddress(ctx, emailAddress);
        if (user && !user.verified) {
            await this.userService.setVerificationToken(ctx, user);
            await this.eventBus.publish(new AccountRegistrationEvent(ctx, user));
        }
    }

    /**
     * @description
     * Given a valid verification token which has been published in an {@link AccountRegistrationEvent}, this
     * method is used to set the Customer as `verified` as part of the account registration flow.
     */
    async verifyCustomerEmailAddress(
        ctx: RequestContext,
        verificationToken: string,
        password?: string,
    ): Promise<ErrorResultUnion<VerifyCustomerAccountShopResult, Customer>> {
        if (!(await this.tokenBelongsToActiveScope(ctx, 'verificationToken', verificationToken))) {
            return new VerificationTokenInvalidError();
        }
        const result = await this.userService.verifyUserByToken(ctx, verificationToken, password);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        const customer = await this.findOneByUserId(ctx, result.id, false);
        if (!customer) {
            throw new InternalServerError('error.cannot-locate-customer-for-user');
        }
        // TODO(v4-channels P5-2): assigning a verified Customer to the Channel becomes a CustomerStore link to ctx.storeId inside ctx.pool.
        if (ctx.channelId) {
            // TODO(v4-channels P5-2): assigning a verified Customer to the Channel becomes a CustomerStore link to ctx.storeId inside ctx.pool.
            await this.channelService.assignToChannels(ctx, Customer, customer.id, [ctx.channelId]);
        }
        await this.createVerifiedHistoryEntry(ctx, customer.id);
        const user = assertFound(this.findOneByUserId(ctx, result.id));
        await this.eventBus.publish(new AccountVerifiedEvent(ctx, customer));
        return user;
    }

    /**
     * @description
     * Manually marks a Customer's email address as verified, for use by an administrator when the
     * customer has not received or cannot complete the verification email. See
     * {@link UserService.verifyUserWithoutToken} for the rules the `password` argument follows.
     *
     * A Customer with no User (a guest checkout) has no account to verify, and is rejected.
     *
     * @since 3.8.0
     */
    async verifyCustomerAccount(
        ctx: RequestContext,
        customerId: ID,
        password?: string,
    ): Promise<ErrorResultUnion<VerifyCustomerAccountAdminResult, Customer>> {
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, customerId, {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
            relations: ['user'],
        });
        if (!customer.user) {
            throw new UserInputError('error.customer-has-no-user-account');
        }
        const wasVerified = customer.user.verified;
        const result = await this.userService.verifyUserWithoutToken(ctx, customer.user.id, password);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        // `verifyUserWithoutToken` loads and saves a User of its own, so the relation loaded above
        // still reads `verified: false`. Subscribers of the event below are handed this Customer, so
        // it has to carry the saved User rather than the stale one.
        customer.user = result;
        // Re-running the mutation must not add a second history entry or publish a second event.
        if (!wasVerified) {
            await this.createVerifiedHistoryEntry(ctx, customer.id);
            await this.eventBus.publish(new AccountVerifiedEvent(ctx, customer));
        }
        return assertFound(this.findOne(ctx, customer.id));
    }

    /**
     * Whether a verification, password reset or identifier change token may be redeemed on the
     * active Channel. A token belongs to the Customer of the User it was issued to, and may only be
     * redeemed in that Customer's identity scope. Checked before the token is redeemed, so that a
     * token from another scope changes nothing. An unknown token returns `true`, so that the normal
     * flow reports it as invalid.
     */
    private async tokenBelongsToActiveScope(
        ctx: RequestContext,
        tokenColumn: 'verificationToken' | 'passwordResetToken' | 'identifierChangeToken',
        token: string,
    ): Promise<boolean> {
        const customer = await this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            .innerJoin('customer.user', 'user')
            .innerJoin('user.authenticationMethods', 'authenticationMethod')
            .where(`authenticationMethod.${tokenColumn} = :token`, { token })
            .andWhere('customer.deletedAt IS NULL')
            .select(['customer.id', 'customer.identityScope'])
            .getOne();
        if (!customer) {
            return true;
        }
        // TODO(v4-channels P5-1): isCustomerInChannelScope(customer, channel) becomes a CustomerPool check against ctx.pool.
        return this.identityScopeService.isCustomerInChannelScope(customer, ctx.channel);
    }

    private async createVerifiedHistoryEntry(ctx: RequestContext, customerId: ID): Promise<void> {
        await this.historyService.createHistoryEntryForCustomer({
            customerId,
            ctx,
            type: HistoryEntryType.CUSTOMER_VERIFIED,
            data: {
                strategy: NATIVE_AUTH_STRATEGY_NAME,
            },
        });
    }

    /**
     * @description
     * Publishes a new {@link PasswordResetEvent} for the given email address. This event creates
     * a token which can be used in the `resetPassword()` method.
     */
    async requestPasswordReset(ctx: RequestContext, emailAddress: string): Promise<void> {
        const user = await this.userService.setPasswordResetToken(ctx, emailAddress);
        if (user) {
            // The User was found in the active identity scope, so its Customer may act on this
            // Channel even if it has not joined it yet (it joins on its first authenticated request).
            const customer = await this.findOneByUserId(ctx, user.id, false);
            if (!customer) {
                throw new InternalServerError('error.cannot-locate-customer-for-user');
            }
            await this.publishPasswordResetRequested(ctx, user, customer.id);
        }
    }

    private async publishPasswordResetRequested(ctx: RequestContext, user: User, customerId: ID) {
        await this.eventBus.publish(new PasswordResetEvent(ctx, user));
        await this.historyService.createHistoryEntryForCustomer({
            customerId,
            ctx,
            type: HistoryEntryType.CUSTOMER_PASSWORD_RESET_REQUESTED,
            data: {},
        });
    }

    /**
     * @description
     * Given a valid password reset token created by a call to the `requestPasswordReset()` method,
     * this method will change the Customer's password to that given as the `password` argument.
     */
    async resetPassword(
        ctx: RequestContext,
        passwordResetToken: string,
        password: string,
    ): Promise<
        User | PasswordResetTokenExpiredError | PasswordResetTokenInvalidError | PasswordValidationError
    > {
        if (!(await this.tokenBelongsToActiveScope(ctx, 'passwordResetToken', passwordResetToken))) {
            return new PasswordResetTokenInvalidError();
        }
        const result = await this.userService.resetPasswordByToken(ctx, passwordResetToken, password);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        const customer = await this.findOneByUserId(ctx, result.id, false);
        if (!customer) {
            throw new InternalServerError('error.cannot-locate-customer-for-user');
        }
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_PASSWORD_RESET_VERIFIED,
            data: {},
        });
        await this.eventBus.publish(new PasswordResetVerifiedEvent(ctx, result));
        return result;
    }

    /**
     * @description
     * Requests a password reset email for the Customer on behalf of an administrator, the same as
     * {@link CustomerService.requestPasswordReset}: sets a reset token and publishes a
     * {@link PasswordResetEvent}. The event carries the administrator's RequestContext, so an email
     * sent from it uses the administrator's language.
     *
     * When `authOptions.requireVerification` is on, a Customer who has not verified their account is
     * marked as verified when they complete the reset. No {@link AccountVerifiedEvent} is published.
     *
     * A Customer with no User (a guest checkout), or whose User has no native authentication method,
     * has no native credential to reset, and is rejected.
     *
     * @since 3.9.0
     */
    async requestCustomerPasswordReset(ctx: RequestContext, customerId: ID): Promise<void> {
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, customerId, {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
            relations: ['user'],
        });
        if (!customer.user) {
            throw new UserInputError('error.customer-has-no-user-account');
        }
        // Loaded separately rather than as the `user.authenticationMethods` relation of the Customer
        // query: TypeORM 0.3.29+ drops that nested relation when it is merged into the already
        // loaded `user`.
        const userWithAuthMethods = await this.connection.getEntityOrThrow(ctx, User, customer.user.id, {
            relations: ['authenticationMethods'],
        });
        const user = await this.userService.setPasswordResetTokenForUser(ctx, userWithAuthMethods);
        if (!user) {
            throw new UserInputError('error.cannot-set-password-without-native-credential');
        }
        await this.publishPasswordResetRequested(ctx, user, customer.id);
    }

    /**
     * @description
     * Publishes a {@link IdentifierChangeRequestEvent} for the given User. This event contains a token
     * which is then used in the `updateEmailAddress()` method to change the email address of the User &
     * Customer.
     */
    async requestUpdateEmailAddress(
        ctx: RequestContext,
        userId: ID,
        newEmailAddress: string,
    ): Promise<boolean | EmailAddressConflictError> {
        const normalizedEmailAddress = normalizeEmailAddress(newEmailAddress);
        const userWithConflictingIdentifier = await this.userService.getUserByEmailAddress(
            ctx,
            newEmailAddress,
        );
        if (userWithConflictingIdentifier) {
            return new EmailAddressConflictError();
        }
        const user = await this.userService.getUserById(ctx, userId);
        if (!user) {
            return false;
        }
        const customer = await this.findOneByUserId(ctx, user.id);
        if (!customer) {
            return false;
        }
        // A guest checkout Customer has no User, so it is not covered by the `getUserByEmailAddress`
        // check above. Without this, the update would leave two live Customers on one email address.
        const otherCustomerWithEmailAddress = await this.connection.getRepository(ctx, Customer).findOne({
            select: { id: true },
            where: {
                emailAddress: normalizedEmailAddress,
                identityScope: customer.identityScope,
                id: Not(customer.id),
                deletedAt: IsNull(),
            },
        });
        if (otherCustomerWithEmailAddress) {
            return new EmailAddressConflictError();
        }
        const oldEmailAddress = customer.emailAddress;
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_EMAIL_UPDATE_REQUESTED,
            data: {
                oldEmailAddress,
                newEmailAddress: normalizedEmailAddress,
            },
        });
        if (this.configService.authOptions.requireVerification) {
            user.getNativeAuthenticationMethod().pendingIdentifier = normalizedEmailAddress;
            await this.userService.setIdentifierChangeToken(ctx, user);
            await this.eventBus.publish(new IdentifierChangeRequestEvent(ctx, user));
            return true;
        } else {
            const oldIdentifier = user.identifier;
            user.identifier = normalizedEmailAddress;
            customer.emailAddress = normalizedEmailAddress;
            await this.connection.getRepository(ctx, User).save(user, { reload: false });
            await this.connection.getRepository(ctx, Customer).save(customer, { reload: false });
            await this.eventBus.publish(new IdentifierChangeEvent(ctx, user, oldIdentifier));
            await this.historyService.createHistoryEntryForCustomer({
                customerId: customer.id,
                ctx,
                type: HistoryEntryType.CUSTOMER_EMAIL_UPDATE_VERIFIED,
                data: {
                    oldEmailAddress,
                    newEmailAddress: normalizedEmailAddress,
                },
            });
            return true;
        }
    }

    /**
     * @description
     * Given a valid email update token published in a {@link IdentifierChangeRequestEvent}, this method
     * will update the Customer & User email address.
     */
    async updateEmailAddress(
        ctx: RequestContext,
        token: string,
    ): Promise<boolean | IdentifierChangeTokenInvalidError | IdentifierChangeTokenExpiredError> {
        if (!(await this.tokenBelongsToActiveScope(ctx, 'identifierChangeToken', token))) {
            return new IdentifierChangeTokenInvalidError();
        }
        const result = await this.userService.changeIdentifierByToken(ctx, token);
        if (isGraphQlErrorResult(result)) {
            return result;
        }
        const { user, oldIdentifier } = result;
        if (!user) {
            return false;
        }
        // The scope was checked before the token was redeemed, so the Customer is found even if it
        // has not joined the active Channel yet.
        const customer = await this.findOneByUserId(ctx, user.id, false);
        if (!customer) {
            return false;
        }
        await this.eventBus.publish(new IdentifierChangeEvent(ctx, user, oldIdentifier));
        customer.emailAddress = user.identifier;
        await this.connection.getRepository(ctx, Customer).save(customer, { reload: false });
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_EMAIL_UPDATE_VERIFIED,
            data: {
                oldEmailAddress: oldIdentifier,
                newEmailAddress: customer.emailAddress,
            },
        });
        return true;
    }

    /**
     * @description
     * For guest checkouts, we assume that a matching email address is the same customer.
     */
    async createOrUpdate(
        ctx: RequestContext,
        input: Partial<CreateCustomerInput> & { emailAddress: string },
        errorOnExistingUser: boolean = false,
    ): Promise<Customer | EmailAddressConflictError> {
        input.emailAddress = normalizeEmailAddress(input.emailAddress);
        let customer: Customer;
        const identityScope = await this.identityScopeService.getActiveScope(ctx);
        const existing = await this.connection.getRepository(ctx, Customer).findOne({
            relations: { channels: true },
            where: {
                emailAddress: input.emailAddress,
                identityScope,
                deletedAt: IsNull(),
            },
        });
        if (existing) {
            if (existing.user && errorOnExistingUser) {
                // It is not permitted to modify an existing *registered* Customer
                return new EmailAddressConflictError();
            }
            await this.assignExistingCustomerToChannel(ctx, existing);
            customer = patchEntity(existing, input);
        } else {
            customer = await this.connection
                .getRepository(ctx, Customer)
                .save(new Customer({ ...input, identityScope }));
            await this.channelService.assignToCurrentChannel(customer, ctx);
            await this.eventBus.publish(new CustomerEvent(ctx, customer, 'created', input));
        }
        const saved = await this.connection.getRepository(ctx, Customer).save(customer);
        // Once assigned to the Channel, so that its channel assignment row exists
        await this.customFieldRelationService.updateChannelScopedFields(
            ctx,
            Customer,
            input.customFields,
            saved,
        );
        return saved;
    }

    /**
     * Assigns an existing Customer to the active Channel, unless it is already, with
     * `ChannelService.assignToChannels()`, so that its new assignment starts with the per-channel data
     * (such as channel-scoped custom fields) of an existing one. Its loaded `channels` are updated
     * too, so that saving it keeps the assignment.
     */
    private async assignExistingCustomerToChannel(ctx: RequestContext, customer: Customer) {
        // TODO(v4-channels P5-1): Customer membership is by CustomerPool; check ctx.pool, then the CustomerStore link (P5-2).
        if (customer.channels.some(channel => idsAreEqual(channel.id, ctx.channelId))) {
            return;
        }
        // TODO(v4-channels P5-2): assigning an existing Customer to the Channel becomes a CustomerStore link to ctx.storeId inside ctx.pool.
        await this.channelService.assignToChannels(ctx, Customer, customer.id, [ctx.channelId]);
        // TODO(v4-channels P5-2): pushes the whole Channel onto customer.channels; this becomes a CustomerStore link to ctx.store.
        customer.channels.push(ctx.channel);
    }

    /**
     * @description
     * Creates a new {@link Address} for the given Customer.
     */
    async createAddress(ctx: RequestContext, customerId: ID, input: CreateAddressInput): Promise<Address> {
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, customerId, {
            where: { deletedAt: IsNull() },
            relations: ['addresses'],
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
        });

        const country = await this.countryService.findOneByCode(ctx, input.countryCode);
        const address = new Address({
            ...input,
            country,
        });
        const createdAddress = await this.connection.getRepository(ctx, Address).save(address);
        await this.customFieldRelationService.updateRelations(ctx, Address, input, createdAddress);
        customer.addresses.push(createdAddress);
        await this.connection.getRepository(ctx, Customer).save(customer, { reload: false });
        await this.enforceSingleDefaultAddress(ctx, createdAddress.id, input);
        await this.historyService.createHistoryEntryForCustomer({
            customerId: customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_ADDRESS_CREATED,
            data: { address: addressToLine(createdAddress) },
        });
        createdAddress.customer = customer;
        await this.eventBus.publish(new CustomerAddressEvent(ctx, createdAddress, 'created', input));
        return createdAddress;
    }

    async updateAddress(ctx: RequestContext, input: UpdateAddressInput): Promise<Address> {
        const address = await this.connection.getEntityOrThrow(ctx, Address, input.id, {
            relations: ['customer', 'country'],
        });
        const customer = await this.connection.findOneInChannel<Customer>(
            ctx,
            Customer,
            address.customer.id,
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            ctx.channelId,
        );
        if (!customer) {
            throw new EntityNotFoundError('Address', input.id);
        }
        if (input.countryCode && input.countryCode !== address.country.code) {
            address.country = await this.countryService.findOneByCode(ctx, input.countryCode);
        } else {
            address.country = this.translator.translate(address.country, ctx);
        }
        let updatedAddress = patchEntity(address, input);
        updatedAddress = await this.connection.getRepository(ctx, Address).save(updatedAddress);
        await this.customFieldRelationService.updateRelations(ctx, Address, input, updatedAddress);
        await this.enforceSingleDefaultAddress(ctx, input.id, input);

        await this.historyService.createHistoryEntryForCustomer({
            customerId: address.customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_ADDRESS_UPDATED,
            data: {
                address: addressToLine(updatedAddress),
                input,
            },
        });
        updatedAddress.customer = customer;
        await this.eventBus.publish(new CustomerAddressEvent(ctx, updatedAddress, 'updated', input));
        return updatedAddress;
    }

    async deleteAddress(ctx: RequestContext, id: ID): Promise<boolean> {
        const address = await this.connection.getEntityOrThrow(ctx, Address, id, {
            relations: ['customer', 'country'],
        });
        const customer = await this.connection.findOneInChannel(
            ctx,
            Customer,
            address.customer.id,
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            ctx.channelId,
        );
        if (!customer) {
            throw new EntityNotFoundError('Address', id);
        }
        address.country = this.translator.translate(address.country, ctx);
        await this.reassignDefaultsForDeletedAddress(ctx, address);
        await this.historyService.createHistoryEntryForCustomer({
            customerId: address.customer.id,
            ctx,
            type: HistoryEntryType.CUSTOMER_ADDRESS_DELETED,
            data: {
                address: addressToLine(address),
            },
        });
        const deletedAddress = new Address(address);
        await this.connection.getRepository(ctx, Address).remove(address);
        address.customer = customer;
        await this.eventBus.publish(new CustomerAddressEvent(ctx, deletedAddress, 'deleted', id));
        return true;
    }

    async softDelete(ctx: RequestContext, customerId: ID): Promise<DeletionResponse> {
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, customerId, {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
        });
        await this.connection
            .getRepository(ctx, Customer)
            .update({ id: customerId }, { deletedAt: new Date() });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        if (customer.user) {
            await this.userService.softDelete(ctx, customer.user.id);
        }
        await this.eventBus.publish(new CustomerEvent(ctx, customer, 'deleted', customerId));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * If the Customer associated with the given Order does not yet have any Addresses,
     * this method will create new Address(es) based on the Order's shipping & billing
     * addresses.
     */
    async createAddressesForNewCustomer(ctx: RequestContext, order: Order) {
        if (!order.customer) {
            return;
        }
        const addresses = await this.findAddressesByCustomerId(ctx, order.customer.id);
        // If the Customer has no addresses yet, use the shipping/billing address data
        // to populate the initial default Address.
        if (addresses.length === 0 && order.shippingAddress?.country) {
            const shippingAddress = order.shippingAddress;
            const billingAddress = order.billingAddress;
            const hasSeparateBillingAddress =
                billingAddress?.streetLine1 && !this.addressesAreEqual(shippingAddress, billingAddress);
            if (shippingAddress.streetLine1) {
                await this.createAddress(ctx, order.customer.id, {
                    ...shippingAddress,
                    company: shippingAddress.company || '',
                    streetLine1: shippingAddress.streetLine1 || '',
                    streetLine2: shippingAddress.streetLine2 || '',
                    countryCode: shippingAddress.countryCode || '',
                    defaultBillingAddress: !hasSeparateBillingAddress,
                    defaultShippingAddress: true,
                });
            }
            if (hasSeparateBillingAddress) {
                await this.createAddress(ctx, order.customer.id, {
                    ...billingAddress,
                    company: billingAddress.company || '',
                    streetLine1: billingAddress.streetLine1 || '',
                    streetLine2: billingAddress.streetLine2 || '',
                    countryCode: billingAddress.countryCode || '',
                    defaultBillingAddress: true,
                    defaultShippingAddress: false,
                });
            }
        }
    }

    private addressesAreEqual(address1: OrderAddress, address2: OrderAddress): boolean {
        return (
            address1.streetLine1 === address2.streetLine1 &&
            address1.streetLine2 === address2.streetLine2 &&
            address1.postalCode === address2.postalCode
        );
    }

    async addNoteToCustomer(ctx: RequestContext, input: AddNoteToCustomerInput): Promise<Customer> {
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, input.id, {
            // TODO(v4-channels P5-1): Customer membership is by CustomerPool; find the customer in ctx.pool, not the Channel.
            channelId: ctx.channelId,
        });
        await this.historyService.createHistoryEntryForCustomer(
            {
                ctx,
                customerId: customer.id,
                type: HistoryEntryType.CUSTOMER_NOTE,
                data: {
                    note: input.note,
                },
            },
            input.isPublic,
        );
        return customer;
    }

    async updateCustomerNote(ctx: RequestContext, input: UpdateCustomerNoteInput): Promise<HistoryEntry> {
        return this.historyService.updateCustomerHistoryEntry(ctx, {
            type: HistoryEntryType.CUSTOMER_NOTE,
            data: input.note ? { note: input.note } : undefined,
            ctx,
            entryId: input.noteId,
        });
    }

    async deleteCustomerNote(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        try {
            await this.historyService.deleteCustomerHistoryEntry(ctx, id, {
                type: HistoryEntryType.CUSTOMER_NOTE,
            });
            return {
                result: DeletionResult.DELETED,
            };
        } catch (e: any) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: e.message,
            };
        }
    }

    private async enforceSingleDefaultAddress(
        ctx: RequestContext,
        addressId: ID,
        input: CreateAddressInput | UpdateAddressInput,
    ) {
        const result = await this.connection
            .getRepository(ctx, Address)
            .findOne({ where: { id: addressId }, relations: { customer: { addresses: true } } });
        if (result) {
            const customerAddressIds = result.customer.addresses
                .map(a => a.id)
                .filter(id => !idsAreEqual(id, addressId)) as string[];

            if (customerAddressIds.length) {
                if (input.defaultBillingAddress === true) {
                    await this.connection.getRepository(ctx, Address).update(customerAddressIds, {
                        defaultBillingAddress: false,
                    });
                }
                if (input.defaultShippingAddress === true) {
                    await this.connection.getRepository(ctx, Address).update(customerAddressIds, {
                        defaultShippingAddress: false,
                    });
                }
            }
        }
    }

    /**
     * If a Customer Address is to be deleted, check if it is assigned as a default for shipping or
     * billing. If so, attempt to transfer default status to one of the other addresses if there are
     * any.
     */
    private async reassignDefaultsForDeletedAddress(ctx: RequestContext, addressToDelete: Address) {
        if (!addressToDelete.defaultBillingAddress && !addressToDelete.defaultShippingAddress) {
            return;
        }
        const result = await this.connection
            .getRepository(ctx, Address)
            .findOne({ where: { id: addressToDelete.id }, relations: { customer: { addresses: true } } });
        if (result) {
            const customerAddresses = result.customer.addresses;
            if (1 < customerAddresses.length) {
                const otherAddresses = customerAddresses
                    .filter(address => !idsAreEqual(address.id, addressToDelete.id))
                    .sort((a, b) => (a.id < b.id ? -1 : 1));
                if (addressToDelete.defaultShippingAddress) {
                    otherAddresses[0].defaultShippingAddress = true;
                }
                if (addressToDelete.defaultBillingAddress) {
                    otherAddresses[0].defaultBillingAddress = true;
                }
                await this.connection.getRepository(ctx, Address).save(otherAddresses[0], { reload: false });
            }
        }
    }
}
