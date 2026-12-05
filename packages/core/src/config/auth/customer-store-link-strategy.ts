import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Customer } from '../../entity/customer/customer.entity';

/**
 * @description
 * Determines whether an authenticated Customer is linked to the active Store when it signs in, or
 * makes an authenticated request, there. Use this to keep the Stores of one
 * {@link CustomerPool} apart, for example for an invite-only B2B Store.
 *
 * A {@link CustomerStore} link grants the Customer the `Authenticated` permission in the Store,
 * and shows the Customer to the Store's administrators. Declining the link means that in that
 * Store:
 *
 * - Operations gated on `Permission.Authenticated` (the `me` query and any custom operation
 *   using that permission) fail with a `ForbiddenError`.
 * - Operations gated on `Permission.Owner`, which include `activeCustomer`, `activeOrder`,
 *   `addItemToOrder` and the checkout mutations, need only a session and still run. The
 *   Customer record is resolved per Store, so `activeCustomer` returns `null` and an Order
 *   started there has no Customer.
 * - The session is still signed in, so it is not a guest session. `setCustomerForOrder` returns
 *   an `AlreadyLoggedInError`, so the Customer cannot check out there. Operations which act on
 *   the session's User, such as `updateCustomerPassword`, still work. Handle a declined Store
 *   in the storefront, or with a custom {@link GuestCheckoutStrategy}.
 * - Public operations are unaffected.
 *
 * The strategy is not consulted in a global context, which serves the whole pool, under
 * `disableAuth`, or when a Customer is created in the Store: on registration, guest checkout,
 * email verification, or when an administrator creates a Customer (with an email address that
 * already exists in the pool, which is how an administrator links an existing Customer to a
 * Store). Placing an order in a Store also links the Customer to it.
 *
 * The strategy only decides links within the Customer's {@link CustomerPool}. It is never
 * consulted for a Store of another pool: the Customer is never linked to such a Store, and the
 * session is treated as anonymous there, because the same email address may belong to a
 * different Customer. Give Stores separate pools for separate customer bases, and use this
 * strategy to limit which Stores of one pool a Customer may use.
 *
 * @example
 * ```ts
 * // Links are made by an admin, never on sign-in.
 * class InviteOnlyStoreStrategy implements CustomerStoreLinkStrategy {
 *     canLinkCustomerToStore() {
 *         return false;
 *     }
 * }
 * ```
 *
 * :::info
 *
 * This is configured via the `authOptions.customerStoreLinkStrategy` property of your
 * VendureConfig.
 *
 * :::
 *
 * @docsCategory auth
 * @docsPage CustomerStoreLinkStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface CustomerStoreLinkStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns `true` if the Customer may be linked to the Store of the RequestContext
     * (`ctx.store`).
     */
    canLinkCustomerToStore(ctx: RequestContext, customer: Customer): boolean | Promise<boolean>;
}
