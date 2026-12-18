import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationCreateCustomerPoolArgs,
    MutationDeleteCustomerPoolArgs,
    MutationUpdateCustomerPoolArgs,
    Permission,
    QueryCustomerPoolArgs,
    QueryCustomerPoolsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { CustomerPoolService } from '../../../service/services/customer-pool.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('CustomerPool')
export class CustomerPoolResolver {
    constructor(private customerPoolService: CustomerPoolService) {}

    @Query()
    @Allow(Permission.ReadCustomerPool)
    async customerPools(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryCustomerPoolsArgs,
    ): Promise<PaginatedList<CustomerPool>> {
        return this.customerPoolService.findAll(ctx, args.options ?? undefined);
    }

    @Query()
    @Allow(Permission.ReadCustomerPool)
    async customerPool(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryCustomerPoolArgs,
    ): Promise<CustomerPool | undefined> {
        return this.customerPoolService.findOne(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateCustomerPool)
    async createCustomerPool(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreateCustomerPoolArgs,
    ): Promise<CustomerPool> {
        return this.customerPoolService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCustomerPool)
    async updateCustomerPool(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdateCustomerPoolArgs,
    ): Promise<CustomerPool> {
        return this.customerPoolService.update(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteCustomerPool)
    async deleteCustomerPool(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeleteCustomerPoolArgs,
    ): Promise<DeletionResponse> {
        return this.customerPoolService.delete(ctx, args.id);
    }
}
