import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Customer } from '../../entity/customer/customer.entity';

/**
 * @description
 * Determines whether the administrator of the RequestContext may log in to the storefront as
 * the given Customer. It is consulted by the `createCustomerImpersonationCode` mutation of the
 * Admin API, after the check of the `ImpersonateCustomer` permission and after the Customer
 * was found in the scope of the context.
 *
 * Use it to add rules, for example to limit an administrator to the Customers of the companies
 * assigned to them. The {@link DefaultCustomerImpersonationStrategy} allows every administrator
 * with the `ImpersonateCustomer` permission. Only a global role assignment grants this permission.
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
}
