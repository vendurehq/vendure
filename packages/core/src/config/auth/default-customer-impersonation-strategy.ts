import { Permission } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { Customer } from '../../entity/customer/customer.entity';

import { CustomerImpersonationStrategy } from './customer-impersonation-strategy';

/**
 * @description
 * The default {@link CustomerImpersonationStrategy}. It allows an administrator who has the
 * `ImpersonateCustomer` permission to log in as any Customer which the administrator can see. Only
 * a global role assignment grants this permission.
 *
 * @docsCategory auth
 * @docsPage CustomerImpersonationStrategy
 * @since 4.0.0
 */
export class DefaultCustomerImpersonationStrategy implements CustomerImpersonationStrategy {
    canImpersonate(ctx: RequestContext, customer: Customer): boolean | Promise<boolean> {
        return ctx.userHasPermissions([Permission.ImpersonateCustomer]);
    }
}
