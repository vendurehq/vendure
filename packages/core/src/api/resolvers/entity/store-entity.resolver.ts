import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Permission, StoreMarketsArgs, StoreSalesChannelsArgs } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { ForbiddenError } from '../../../common/error/errors';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';
import { CustomerPoolService } from '../../../service/services/customer-pool.service';
import { MarketService } from '../../../service/services/market.service';
import { SalesChannelService } from '../../../service/services/sales-channel.service';
import { StoreService } from '../../../service/services/store.service';
import { ActiveScope } from '../../common/active-scope';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

/**
 * A SalesChannel carries its token, so reading one through a Store or the scope of a request
 * needs a SalesChannel permission in the Store which owns it, as the salesChannels query does.
 */
export function assertCanReadSalesChannelsOfStore(ctx: RequestContext, storeId: ID): void {
    if (
        !ctx.userHasPermissions([Permission.ReadSettings, Permission.ReadSalesChannel], {
            kind: 'store',
            storeId,
        })
    ) {
        throw new ForbiddenError();
    }
}

@Resolver('Store')
export class StoreEntityResolver {
    constructor(private storeService: StoreService) {}

    @ResolveField()
    defaultMarket(@Ctx() ctx: RequestContext, @Parent() store: Store): Promise<Market> {
        return this.storeService.getDefaultMarket(ctx, store);
    }
}

@Resolver('Store')
export class StoreAdminEntityResolver {
    constructor(
        private storeService: StoreService,
        private customerPoolService: CustomerPoolService,
        private marketService: MarketService,
        private salesChannelService: SalesChannelService,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}

    /**
     * The permission is checked in the parent Store, not the Store of the request, since a
     * SalesChannel carries its token.
     */
    @ResolveField()
    defaultSalesChannel(@Ctx() ctx: RequestContext, @Parent() store: Store): Promise<SalesChannel> {
        assertCanReadSalesChannelsOfStore(ctx, store.id);
        return this.storeService.getDefaultSalesChannel(ctx, store);
    }

    @ResolveField()
    pool(@Ctx() ctx: RequestContext, @Parent() store: Store): Promise<CustomerPool> {
        return this.customerPoolService.findOneForPoolScoped(ctx, store.poolId);
    }

    /**
     * Any administrator who covers the Store reads its Markets, as a Market picker lists them.
     */
    @ResolveField()
    markets(
        @Ctx() ctx: RequestContext,
        @Parent() store: Store,
        @Args() args: StoreMarketsArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<PaginatedList<Market>> {
        const { options } = this.idArgumentDecoder.decode(info, args);
        return this.marketService.findByStore(ctx, store.id, options || undefined);
    }

    /**
     * The permission is checked in the parent Store, not the Store of the request, since a
     * SalesChannel carries its token.
     */
    @ResolveField()
    salesChannels(
        @Ctx() ctx: RequestContext,
        @Parent() store: Store,
        @Args() args: StoreSalesChannelsArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<PaginatedList<SalesChannel>> {
        assertCanReadSalesChannelsOfStore(ctx, store.id);
        const { options } = this.idArgumentDecoder.decode(info, args);
        return this.salesChannelService.findByStore(ctx, store.id, options || undefined);
    }
}

@Resolver('ActiveScope')
export class ActiveScopeEntityResolver {
    /**
     * The permission is checked in the Store of the SalesChannel, since a SalesChannel carries its
     * token.
     */
    @ResolveField()
    salesChannel(@Ctx() ctx: RequestContext, @Parent() scope: ActiveScope): SalesChannel | null {
        if (!scope.salesChannel) {
            return null;
        }
        assertCanReadSalesChannelsOfStore(ctx, scope.salesChannel.storeId);
        return scope.salesChannel;
    }
}
