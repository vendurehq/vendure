import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { Store } from '../../../entity/store/store.entity';
import { SalesChannelService } from '../../../service/services/sales-channel.service';
import { StoreService } from '../../../service/services/store.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('SalesChannel')
export class SalesChannelEntityResolver {
    constructor(
        private salesChannelService: SalesChannelService,
        private storeService: StoreService,
    ) {}

    @ResolveField()
    async store(
        @Ctx() ctx: RequestContext,
        @Parent() salesChannel: SalesChannel,
    ): Promise<Store | undefined> {
        return (await this.storeService.getStoreScope(ctx, salesChannel.storeId)).store;
    }

    @ResolveField()
    isDefault(@Ctx() ctx: RequestContext, @Parent() salesChannel: SalesChannel): Promise<boolean> {
        return this.salesChannelService.isDefault(ctx, salesChannel);
    }

    @ResolveField()
    async defaultMarket(
        @Ctx() ctx: RequestContext,
        @Parent() salesChannel: SalesChannel,
    ): Promise<Market | undefined> {
        return this.salesChannelService.getDefaultMarket(ctx, salesChannel);
    }

    @ResolveField()
    allowedMarkets(@Ctx() ctx: RequestContext, @Parent() salesChannel: SalesChannel): Promise<Market[]> {
        return this.salesChannelService.getAllowedMarkets(ctx, salesChannel);
    }
}

@Resolver('SalesChannel')
export class SalesChannelAdminEntityResolver {
    constructor(private salesChannelService: SalesChannelService) {}

    @ResolveField()
    async assortmentProductIds(
        @Ctx() ctx: RequestContext,
        @Parent() salesChannel: SalesChannel,
    ): Promise<ID[]> {
        return (await this.salesChannelService.getAssortment(ctx, salesChannel)).productIds;
    }

    @ResolveField()
    async assortmentVariantIds(
        @Ctx() ctx: RequestContext,
        @Parent() salesChannel: SalesChannel,
    ): Promise<ID[]> {
        return (await this.salesChannelService.getAssortment(ctx, salesChannel)).productVariantIds;
    }

    @ResolveField()
    stockLocations(
        @Ctx() ctx: RequestContext,
        @Parent() salesChannel: SalesChannel,
    ): Promise<StockLocation[]> {
        return this.salesChannelService.getStockLocations(ctx, salesChannel);
    }
}
