import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Permission, QueryCustomersArgs } from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { CustomerGroup } from '../../../entity/customer-group/customer-group.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { CustomerGroupService } from '../../../service/services/customer-group.service';
import { CustomerPoolService } from '../../../service/services/customer-pool.service';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('CustomerGroup')
export class CustomerGroupEntityResolver {
    constructor(
        private customerGroupService: CustomerGroupService,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}

    @Allow(Permission.ReadCustomer)
    @ResolveField()
    async customers(
        @Ctx() ctx: RequestContext,
        @Parent() customerGroup: CustomerGroup,
        @Args() args: QueryCustomersArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<PaginatedList<Customer>> {
        const { options } = this.idArgumentDecoder.decode(info, args);
        return this.customerGroupService.getGroupCustomers(ctx, customerGroup.id, options || undefined);
    }
}

@Resolver('CustomerGroup')
export class CustomerGroupAdminEntityResolver {
    constructor(private customerPoolService: CustomerPoolService) {}

    /**
     * The group's pool. It is shown to any administrator who can read the group, including a
     * Store administrator who cannot list the pools.
     */
    @ResolveField()
    async pool(@Ctx() ctx: RequestContext, @Parent() customerGroup: CustomerGroup): Promise<CustomerPool> {
        return customerGroup.pool ?? this.customerPoolService.findOneForPoolScoped(ctx, customerGroup.poolId);
    }
}
