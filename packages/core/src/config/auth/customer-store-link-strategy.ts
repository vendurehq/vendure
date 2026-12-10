import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Customer } from '../../entity/customer/customer.entity';

/**
 * @description
 * Determines whether Vendure links an authenticated Customer to the active Store when the Customer
 * signs in or makes an authenticated request in that Store. For example, when a public retail
 * Store and an invite-only B2B or employee Store share one {@link CustomerPool} (so users keep a
 * single login), returning `false` on the B2B Store prevents retail shoppers from gaining wholesale
 * access on sign-in unless an administrator links them.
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
 * - The session remains authenticated, so `setCustomerForOrder` returns an `AlreadyLoggedInError`
 *   and the Customer cannot check out as a guest. Operations on the session's User, such as
 *   `updateCustomerPassword`, continue to work. Redirect or prompt the user in the storefront when
 *   access to a Store is declined, or customize guest checkout behaviour with a
 *   {@link GuestCheckoutStrategy}.
 * - Public operations are unaffected.
 *
 * Vendure skips this strategy in a global context, when `disableAuth` is true, and whenever a
 * Customer is created in the Store (registration, guest checkout, email verification, or
 * administrator creation). Creating a Customer with an email address that already exists in the
 * pool links that Customer to the Store without consulting this strategy. Placing an order in a
 * Store also links the Customer to that Store.
 *
 * This strategy only controls links within the Customer's {@link CustomerPool}. Vendure never
 * consults it for a Store in a different pool. In another pool's Store, the session is treated as
 * anonymous because the same email address may belong to a different Customer. Give Stores
 * separate pools for separate customer bases, and use this strategy to limit which Stores within
 * one pool a Customer may use.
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
