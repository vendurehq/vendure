import { Permission } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { Customer } from '../../entity/customer/customer.entity';

import {
    CustomerImpersonationStorefrontUrlInput,
    CustomerImpersonationStrategy,
} from './customer-impersonation-strategy';

/**
 * @description
 * The options of the {@link DefaultCustomerImpersonationStrategy}.
 *
 * @docsCategory auth
 * @docsPage CustomerImpersonationStrategy
 * @since 4.0.0
 */
export interface DefaultCustomerImpersonationStrategyOptions {
    /**
     * @description
     * Returns the URL of the storefront page which exchanges the code for a session. Without it,
     * the strategy returns no URL, and logging in as a Customer is not configured. See
     * {@link CustomerImpersonationStrategy}`.getStorefrontUrl()`.
     *
     * @example
     * ```ts
     * new DefaultCustomerImpersonationStrategy({
     *     getStorefrontUrl: (ctx, { code }) => `https://shop.example.com/impersonate#code=${code}`,
     * });
     * ```
     */
    getStorefrontUrl?: (
        ctx: RequestContext,
        input: CustomerImpersonationStorefrontUrlInput,
    ) => string | undefined | Promise<string | undefined>;
}

/**
 * @description
 * The default {@link CustomerImpersonationStrategy}. It allows an administrator who has the
 * `ImpersonateCustomer` permission in the Store of the context to log in as any Customer which the
 * administrator can see. It returns the storefront URL from the `getStorefrontUrl` option, and no
 * URL without it.
 *
 * @docsCategory auth
 * @docsPage CustomerImpersonationStrategy
 * @since 4.0.0
 */
export class DefaultCustomerImpersonationStrategy implements CustomerImpersonationStrategy {
    constructor(private readonly options: DefaultCustomerImpersonationStrategyOptions = {}) {}

    canImpersonate(ctx: RequestContext, customer: Customer): boolean | Promise<boolean> {
        return ctx.userHasPermissions([Permission.ImpersonateCustomer]);
    }

    getStorefrontUrl(
        ctx: RequestContext,
        input: CustomerImpersonationStorefrontUrlInput,
    ): string | undefined | Promise<string | undefined> {
        return this.options.getStorefrontUrl?.(ctx, input);
    }
}
