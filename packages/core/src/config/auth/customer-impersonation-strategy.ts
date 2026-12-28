import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Customer } from '../../entity/customer/customer.entity';

/**
 * @description
 * Determines whether the administrator of the RequestContext may log in to the storefront as
 * the given Customer, and which storefront page exchanges the code. It is consulted by the
 * `createCustomerImpersonationCode` mutation of the Admin API, after the check of the
 * `ImpersonateCustomer` permission and after the Customer was found in the scope of the context.
 *
 * Use it to add rules, for example to limit an administrator to the Customers of the companies
 * assigned to them. The {@link DefaultCustomerImpersonationStrategy} allows every administrator
 * with the `ImpersonateCustomer` permission in the Store of the context. It returns a storefront
 * URL only when it is given the `getStorefrontUrl` option.
 *
 * @example
 * ```ts
 * // Only Customers of the "key-accounts" group can be impersonated
 * class KeyAccountsOnlyStrategy extends DefaultCustomerImpersonationStrategy {
 *     private customerService: CustomerService;
 *
 *     init(injector: Injector) {
 *         this.customerService = injector.get(CustomerService);
 *     }
 *
 *     async canImpersonate(ctx: RequestContext, customer: Customer) {
 *         if (!(await super.canImpersonate(ctx, customer))) {
 *             return false;
 *         }
 *         const groups = await this.customerService.getCustomerGroups(ctx, customer.id);
 *         return groups.some(group => group.name === 'key-accounts');
 *     }
 * }
 * ```
 *
 * :::info
 *
 * This is configured via the `authOptions.customerImpersonation.impersonationStrategy` property
 * of your VendureConfig.
 *
 * :::
 *
 * @docsCategory auth
 * @docsPage CustomerImpersonationStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface CustomerImpersonationStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns `true` if the active administrator of the context may log in as the Customer.
     */
    canImpersonate(ctx: RequestContext, customer: Customer): boolean | Promise<boolean>;

    /**
     * @description
     * Returns the URL of the storefront page which exchanges the code for a session. The
     * Dashboard opens this URL in a new tab. If the strategy does not implement this method, or
     * it returns `undefined`, the `createCustomerImpersonationCode` mutation returns no URL and
     * the Dashboard tells the administrator that logging in as a Customer is not configured.
     *
     * The code is a credential until it is used or expires. Put it in the URL fragment, or let
     * the storefront page redirect to a URL without the code at once, so that it does not stay
     * in browser history, server logs or `Referer` headers. With several storefronts, use
     * `ctx.store` to choose the storefront host.
     *
     * For a URL that needs no services, pass the `getStorefrontUrl` option to the
     * {@link DefaultCustomerImpersonationStrategy}. Implement this method in a subclass when the
     * URL needs services from the `Injector`.
     */
    getStorefrontUrl?(
        ctx: RequestContext,
        input: CustomerImpersonationStorefrontUrlInput,
    ): string | undefined | Promise<string | undefined>;
}

/**
 * @description
 * The input of {@link CustomerImpersonationStrategy}`.getStorefrontUrl()`.
 *
 * @docsCategory auth
 * @docsPage CustomerImpersonationStrategy
 * @since 4.0.0
 */
export interface CustomerImpersonationStorefrontUrlInput {
    /**
     * @description
     * The one-time code which the storefront exchanges for a session.
     */
    code: string;
    /**
     * @description
     * The Customer who is impersonated.
     */
    customer: Customer;
    /**
     * @description
     * The time at which the code expires.
     */
    expiresAt: Date;
}
