import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    CustomerImpersonationCode,
    MutationCreateCustomerImpersonationCodeArgs,
    MutationEndCustomerImpersonationSessionArgs,
    Permission,
    QueryCustomerImpersonationSessionsArgs,
    Success,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { CustomerHasNoUserError } from '../../../common/error/generated-graphql-admin-errors';
import {
    CustomerImpersonationService,
    CustomerImpersonationSession,
} from '../../../service/services/customer-impersonation.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver()
export class CustomerImpersonationResolver {
    constructor(private customerImpersonationService: CustomerImpersonationService) {}

    @Query()
    @Allow(Permission.ImpersonateCustomer)
    async customerImpersonationSessions(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryCustomerImpersonationSessionsArgs,
    ): Promise<PaginatedList<CustomerImpersonationSession>> {
        return this.customerImpersonationService.findAll(ctx, args.options ?? undefined);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.ImpersonateCustomer)
    async createCustomerImpersonationCode(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreateCustomerImpersonationCodeArgs,
    ): Promise<CustomerImpersonationCode | CustomerHasNoUserError> {
        return this.customerImpersonationService.createCode(ctx, args.customerId);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.ImpersonateCustomer)
    async endCustomerImpersonationSession(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationEndCustomerImpersonationSessionArgs,
    ): Promise<Success> {
        await this.customerImpersonationService.endSession(ctx, args.id);
        return { success: true };
    }
}
