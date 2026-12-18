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
    Permission,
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
import {
    EntityNotFoundError,
    IllegalOperationError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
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
import { getStoreScopedCustomFields } from '../../config/custom-field/custom-field-types';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureFindOneOptions } from '../../connection/types';
import { Address } from '../../entity/address/address.entity';
import { NativeAuthenticationMethod } from '../../entity/authentication-method/native-authentication-method.entity';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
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
import { CustomerStoreLinkService } from '../helpers/customer-store-link/customer-store-link.service';
import {
    isCustomerVisible,
    joinLinkedToStore,
    restrictToVisibleCustomers,
} from '../helpers/customer-store-link/customer-visibility';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { TranslatorService } from '../helpers/translator/translator.service';
import { addressToLine } from '../helpers/utils/address-to-line';
import { patchEntity } from '../helpers/utils/patch-entity';
import { getActivePoolId } from '../helpers/utils/pool-scope';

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
        private customerStoreLinkService: CustomerStoreLinkService,
        private customFieldRelationService: CustomFieldRelationService,
        private translator: TranslatorService,
    ) {}

    async findAll(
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
        const qb = this.listQueryBuilder.build(Customer, options, {
            relations,
            where: { deletedAt: IsNull() },
            ctx,
            customPropertyMap,
        });
        return restrictToVisibleCustomers(ctx, qb, qb.alias)
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    findOne(
        ctx: RequestContext,
        id: ID,
        relations: RelationPaths<Customer> = [],
    ): Promise<Customer | undefined> {
        return this.findOneInScope(ctx, id, { relations, where: { deletedAt: IsNull() } });
    }

    /**
     * A Customer which the context may see: in the pool the context reads (every pool in a global
     * context), and visible by the rule of `getCustomerVisibility()`.
     */
    private async findOneInScope(
        ctx: RequestContext,
        id: ID,
        options: VendureFindOneOptions<Customer> = {},
    ): Promise<Customer | undefined> {
        const customer = await this.connection.findOneInPool(ctx, Customer, id, options);
        if (!customer) {
            return undefined;
        }
        return (await isCustomerVisible(ctx, this.connection, customer.id)) ? customer : undefined;
    }

    /**
     * Like `findOneInScope()`, but throws an EntityNotFoundError for a missing or soft-deleted
     * Customer, as `getEntityOrThrow()` does.
     */
    private async getCustomerInScopeOrThrow(
        ctx: RequestContext,
        id: ID,
        options: VendureFindOneOptions<Customer> = {},
    ): Promise<Customer> {
        const customer = await this.findOneInScope(ctx, id, options);
        if (!customer || customer.deletedAt !== null) {
            throw new EntityNotFoundError('Customer', id);
        }
        return customer;
    }

    /**
     * @description
     * Returns the Customer entity associated with the given userId, if one exists.
     * Setting `filterOnChannel` to `true` (the default) limits the result to a Customer who may act
     * in the active Store: one of the Store's pool (see {@link CustomerPool}) which is linked to the
     * Store (see {@link CustomerStore}). A global context serves the whole pool, so there any
     * Customer of the pool is found.
     */
    async findOneByUserId(
        ctx: RequestContext,
        userId: ID,
        filterOnChannel = true,
    ): Promise<Customer | undefined> {
        let query = this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            .leftJoinAndSelect('customer.user', 'user')
            .where('user.id = :userId', { userId })
            .andWhere('customer.deletedAt is null');
        if (filterOnChannel) {
            if (ctx.store == null) {
                // A context without a Store, such as `RequestContext.empty()`, a global context
                // with several Stores or a Seller context which names no Store, has no Store whose
                // Customers it reads.
                return undefined;
            }
            if (!ctx.isGlobal) {
                query = joinLinkedToStore(query, 'customer', ctx.storeId);
            }
            // A Customer only acts on a Store of its own pool.
            query = query.andWhere('customer.poolId = :poolId', {
                poolId: await getActivePoolId(ctx, this.connection),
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
        // A Customer's groups are in its own pool.
        const customerWithGroups = await this.findOneInScope(ctx, customerId, {
            relations: ['groups'],
            where: {
                deletedAt: IsNull(),
            },
        });
        if (customerWithGroups) {
            return customerWithGroups.groups;
        } else {
            return [];
        }
    }

    /**
     * @description
     * Creates a new Customer, including creation of a new User. Customer permissions are
     * derived from store membership (see {@link CUSTOMER_PERMISSIONS}), so no Role is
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
        const poolId = await getActivePoolId(ctx, this.connection);
        const customer = new Customer({ ...input, poolId });

        const existingCustomer = await this.connection.getRepository(ctx, Customer).findOne({
            where: {
                emailAddress: input.emailAddress,
                poolId,
                deletedAt: IsNull(),
            },
        });
        const existingUser = await this.userService.getUserByEmailAddress(
            ctx,
            input.emailAddress,
            'customer',
        );

        if (
            existingCustomer &&
            (await this.customerStoreLinkService.isServedByActiveStore(ctx, existingCustomer.id))
        ) {
            return new EmailAddressConflictAdminError();
        }
        // Creating a pool Customer who is not linked here links it, without changing its profile.
        if (existingCustomer && existingUser) {
            // Linking reveals a Customer of another Store of the pool, which only an administrator
            // who may read the whole pool may see.
            if (ctx.apiType === 'admin' && !ctx.userHasPermissions([Permission.ReadPoolCustomers])) {
                return new EmailAddressConflictAdminError();
            }
            // The Customer exists in the pool but is not linked to this Store yet. Link it, which
            // is how an administrator adds an existing Customer to a Store. Its profile belongs to
            // the whole pool, so the input does not overwrite it, but the Store-scoped custom
            // fields belong to the new link.
            await this.customerStoreLinkService.linkToStore(ctx, existingCustomer.id);
            await this.customFieldRelationService.updateStoreScopedFields(
                ctx,
                Customer,
                input.customFields,
                existingCustomer,
            );
            return existingCustomer;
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
        const createdCustomer = await this.connection.getRepository(ctx, Customer).save(customer);
        await this.customerStoreLinkService.linkToStore(ctx, createdCustomer.id);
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

        const customer = await this.getCustomerInScopeOrThrow(ctx, input.id);
        // The Store-scoped custom fields belong to the link to the active Store, so UpdateCustomer
        // in the Store is enough for them. The other fields are shared by every Store of the pool.
        if (this.changesPoolFields(input)) {
            await this.customerStoreLinkService.assertMayChangePoolCustomer(ctx, customer.id);
        }

        if (hasEmailAddress(input)) {
            input.emailAddress = normalizeEmailAddress(input.emailAddress);
            // A Customer may have been saved with capital letters, so the stored email address is
            // normalized too. A difference only in case is not a new email address. See #5559
            if (input.emailAddress !== normalizeEmailAddress(customer.emailAddress)) {
                // Every Store of the pool shares the email addresses of its Customers
                const existingCustomerInPool = await this.connection
                    .getRepository(ctx, Customer)
                    .createQueryBuilder('customer')
                    .where('customer.emailAddress = :emailAddress', {
                        emailAddress: input.emailAddress,
                    })
                    .andWhere('customer.poolId = :poolId', { poolId: customer.poolId })
                    .andWhere('customer.id != :customerId', { customerId: input.id })
                    .andWhere('customer.deletedAt is null')
                    .getOne();

                if (existingCustomerInPool) {
                    return new EmailAddressConflictAdminError();
                }

                if (customer.user) {
                    // The conflict is checked in the Customer's own pool, which can differ from the
                    // pool of the Store the administrator is working in.
                    const existingUserWithEmailAddress = await this.userService.getUserByEmailAddress(
                        ctx,
                        input.emailAddress,
                        'customer',
                        customer.poolId,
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
                    .andWhere('customer.poolId = :poolId', { poolId: customer.poolId })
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

    /** Whether the update input changes a field other than the Store-scoped custom fields. */
    private changesPoolFields(input: object): boolean {
        const storeScoped = new Set(
            getStoreScopedCustomFields(this.configService.customFields, 'Customer').flatMap(field => [
                field.name,
                `${field.name}Id`,
                `${field.name}Ids`,
            ]),
        );
        return Object.entries(input).some(([key, value]) => {
            if (key === 'id' || value === undefined) {
                return false;
            }
            if (key !== 'customFields' || value === null || typeof value !== 'object') {
                return true;
            }
            return Object.keys(value).some(name => !storeScoped.has(name));
        });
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
        // The Customer is linked to the Store once the account is verified, so that the
        // CustomerStoreLinkStrategy can decline the link.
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
            false,
            { linkToStore: false },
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
            await this.customerStoreLinkService.tryLinkCustomer(ctx, customer);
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
        if (!(await this.tokenBelongsToActivePool(ctx, 'verificationToken', verificationToken))) {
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
        await this.customerStoreLinkService.tryLinkCustomer(ctx, customer);
        await this.createVerifiedHistoryEntry(ctx, customer.id);
        // Not limited to the active Store: the CustomerStoreLinkStrategy may have declined the link
        const user = assertFound(this.findOneByUserId(ctx, result.id, false));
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
        const customer = await this.getCustomerInScopeOrThrow(ctx, customerId, {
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
     * active Store. A token belongs to the Customer of the User it was issued to, and may only be
     * redeemed in a Store of that Customer's pool. Checked before the token is redeemed, so that a
     * token from another pool changes nothing. An unknown token returns `true`, so that the normal
     * flow reports it as invalid.
     */
    private async tokenBelongsToActivePool(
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
            .select(['customer.id', 'customer.poolId'])
            .getOne();
        if (!customer) {
            return true;
        }
        return idsAreEqual(customer.poolId, await getActivePoolId(ctx, this.connection));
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
            // The User was found in the active CustomerPool, so its Customer may act on this
            // Store even if it has not joined it yet (it joins on its first authenticated request).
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
        if (!(await this.tokenBelongsToActivePool(ctx, 'passwordResetToken', passwordResetToken))) {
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
     * The request is also rejected when `authOptions.shopAuthenticationStrategy` has no
     * {@link NativeAuthenticationStrategy}, since the Shop API then cannot complete the reset.
     *
     * @since 3.9.0
     */
    async requestCustomerPasswordReset(ctx: RequestContext, customerId: ID): Promise<void> {
        const shopHasNativeAuthStrategy = this.configService.authOptions.shopAuthenticationStrategy.some(
            strategy => strategy.name === NATIVE_AUTH_STRATEGY_NAME,
        );
        if (!shopHasNativeAuthStrategy) {
            throw new IllegalOperationError('error.shop-has-no-native-auth-strategy');
        }
        const customer = await this.getCustomerInScopeOrThrow(ctx, customerId, {
            relations: ['user', 'user.authenticationMethods'],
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
                poolId: customer.poolId,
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
        if (!(await this.tokenBelongsToActivePool(ctx, 'identifierChangeToken', token))) {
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
        // has not joined the active Store yet.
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
     *
     * The Customer is linked to the active Store, unless `options.linkToStore` is `false`. Without
     * the link, the Store-scoped custom fields of the input are not written.
     */
    async createOrUpdate(
        ctx: RequestContext,
        input: Partial<CreateCustomerInput> & { emailAddress: string },
        errorOnExistingUser: boolean = false,
        options: { linkToStore?: boolean } = {},
    ): Promise<Customer | EmailAddressConflictError> {
        const linkToStore = options.linkToStore ?? true;
        input.emailAddress = normalizeEmailAddress(input.emailAddress);
        let customer: Customer;
        const poolId = await getActivePoolId(ctx, this.connection);
        const existing = await this.connection.getRepository(ctx, Customer).findOne({
            where: {
                emailAddress: input.emailAddress,
                poolId,
                deletedAt: IsNull(),
            },
        });
        if (existing) {
            if (existing.user && errorOnExistingUser) {
                // It is not permitted to modify an existing *registered* Customer
                return new EmailAddressConflictError();
            }
            if (linkToStore) {
                await this.customerStoreLinkService.linkToStore(ctx, existing.id);
            }
            customer = patchEntity(existing, input);
        } else {
            customer = await this.connection
                .getRepository(ctx, Customer)
                .save(new Customer({ ...input, poolId }));
            if (linkToStore) {
                await this.customerStoreLinkService.linkToStore(ctx, customer.id);
            }
            await this.eventBus.publish(new CustomerEvent(ctx, customer, 'created', input));
        }
        const saved = await this.connection.getRepository(ctx, Customer).save(customer);
        // Once linked to the Store, so that the link row which holds the values exists. Without a
        // link, there is nowhere to write them.
        if (linkToStore) {
            await this.customFieldRelationService.updateStoreScopedFields(
                ctx,
                Customer,
                input.customFields,
                saved,
            );
        }
        return saved;
    }

    /**
     * @description
     * Creates a new {@link Address} for the given Customer.
     */
    async createAddress(ctx: RequestContext, customerId: ID, input: CreateAddressInput): Promise<Address> {
        const customer = await this.getCustomerInScopeOrThrow(ctx, customerId, {
            where: { deletedAt: IsNull() },
            relations: ['addresses'],
        });
        await this.customerStoreLinkService.assertMayChangePoolCustomer(ctx, customer.id);

        const country = await this.countryService.findOneByCode(ctx, input.countryCode);
        const address = new Address({
            ...input,
            country,
            customer,
        });
        const createdAddress = await this.connection.getRepository(ctx, Address).save(address);
        await this.customFieldRelationService.updateRelations(ctx, Address, input, createdAddress);
        // Linked through the address's own customerId rather than by saving customer.addresses:
        // that save nullifies the customerId of any address a concurrent create committed after
        // the list was loaded (TypeORM's default orphanedRowAction). See #5819.
        customer.addresses.push(createdAddress);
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
        const customer = await this.findOneInScope(ctx, address.customer.id);
        if (!customer) {
            throw new EntityNotFoundError('Address', input.id);
        }
        await this.customerStoreLinkService.assertMayChangePoolCustomer(ctx, customer.id);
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
        const customer = await this.findOneInScope(ctx, address.customer.id);
        if (!customer) {
            throw new EntityNotFoundError('Address', id);
        }
        await this.customerStoreLinkService.assertMayChangePoolCustomer(ctx, customer.id);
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

    /**
     * @description
     * Deletes the Customer and its User. In a Store context, without the `UpdatePoolCustomers`
     * permission, a Customer who is also linked to other Stores of the pool is only unlinked from
     * the active Store. The result is then `DELETED` with a message which says so.
     */
    async softDelete(ctx: RequestContext, customerId: ID): Promise<DeletionResponse> {
        const customer = await this.getCustomerInScopeOrThrow(ctx, customerId);
        if (!(await this.customerStoreLinkService.mayChangePoolCustomer(ctx, customer.id))) {
            // The Customer is shared with other Stores of the pool, which keep it. Deleting it in this
            // Store removes it from this Store only.
            await this.customerStoreLinkService.unlinkFromStore(ctx, customer.id, ctx.storeId);
            return {
                result: DeletionResult.DELETED,
                message: ctx.translate('message.customer-unlinked-from-store'),
            };
        }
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
        const customer = await this.getCustomerInScopeOrThrow(ctx, input.id);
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
