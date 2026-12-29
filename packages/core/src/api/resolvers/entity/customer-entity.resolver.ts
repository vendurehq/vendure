import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { HistoryEntryListOptions, QueryOrdersArgs, SortOrder } from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { Address } from '../../../entity/address/address.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { Order } from '../../../entity/order/order.entity';
import { GuestCustomer } from '../../../service/helpers/guest-customer/guest-customer';
import { CustomerPoolService } from '../../../service/services/customer-pool.service';
import { CustomerService } from '../../../service/services/customer.service';
import { HistoryService } from '../../../service/services/history.service';
import { OrderService } from '../../../service/services/order.service';
import { ApiType } from '../../common/get-api-type';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Customer')
export class CustomerEntityResolver {
    constructor(
        private customerService: CustomerService,
        private orderService: OrderService,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}
    @ResolveField()
    async addresses(
        @Ctx() ctx: RequestContext,
        @Parent() customer: Customer,
        @Api() apiType: ApiType,
    ): Promise<Address[]> {
        if (apiType === 'shop' && (!ctx.activeUserId || customer instanceof GuestCustomer)) {
            // Guest customers should not be able to see this data
            return [];
        }
        return this.customerService.findAddressesByCustomerId(ctx, customer.id);
    }

    @ResolveField()
    async orders(
        @Ctx() ctx: RequestContext,
        @Parent() customer: Customer,
        @Args() args: QueryOrdersArgs,
        @Info() info: GraphQLResolveInfo,
        @Api() apiType: ApiType,
        @Relations(Order) relations: RelationPaths<Order>,
    ): Promise<PaginatedList<Order>> {
        if (apiType === 'shop' && (!ctx.activeUserId || customer instanceof GuestCustomer)) {
            // Guest customers should not be able to see this data
            return { items: [], totalItems: 0 };
        }
        const { options } = this.idArgumentDecoder.decode(info, args);
        return this.orderService.findByCustomerId(ctx, customer.id, options || undefined, relations);
    }

    @ResolveField()
    async user(@Ctx() ctx: RequestContext, @Parent() customer: Customer) {
        if (customer instanceof GuestCustomer) {
            return null;
        }
        if (customer.user) {
            return customer.user;
        }
        // Re-load the customer's actual user relation rather than looking up by email,
        // since an email lookup can return a User belonging to a different Customer entity.
        const loaded = await this.customerService.findOne(ctx, customer.id, ['user']);
        return loaded?.user ?? null;
    }
}

@Resolver('Customer')
export class CustomerAdminEntityResolver {
    constructor(
        private customerService: CustomerService,
        private historyService: HistoryService,
        private idArgumentDecoder: IdArgumentDecoder,
        private customerPoolService: CustomerPoolService,
    ) {}

    /**
     * The Customer's pool. It is shown to any administrator who can read the Customer, including a
     * Store administrator who cannot list the pools.
     */
    @ResolveField()
    async pool(@Ctx() ctx: RequestContext, @Parent() customer: Customer): Promise<CustomerPool> {
        return customer.pool ?? this.customerPoolService.findOneForPoolScoped(ctx, customer.poolId);
    }

    @ResolveField()
    groups(@Ctx() ctx: RequestContext, @Parent() customer: Customer) {
        if (customer.groups) {
            return customer.groups;
        }
        return this.customerService.getCustomerGroups(ctx, customer.id);
    }

    @ResolveField()
    async history(
        @Ctx() ctx: RequestContext,
        @Api() apiType: ApiType,
        @Parent() order: Order,
        @Args() args: any,
        @Info() info: GraphQLResolveInfo,
    ) {
        const publicOnly = apiType === 'shop';
        const options: HistoryEntryListOptions = { ...this.idArgumentDecoder.decode(info, args).options };
        if (!options.sort) {
            options.sort = { createdAt: SortOrder.ASC };
        }
        return this.historyService.getHistoryForCustomer(ctx, order.id, publicOnly, options);
    }
}
