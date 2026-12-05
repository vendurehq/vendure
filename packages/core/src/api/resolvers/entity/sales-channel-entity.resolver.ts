import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { SalesChannelService } from '../../../service/services/sales-channel.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('SalesChannel')
export class SalesChannelEntityResolver {
    constructor(private salesChannelService: SalesChannelService) {}

    @ResolveField()
    isDefault(@Ctx() ctx: RequestContext, @Parent() salesChannel: SalesChannel): Promise<boolean> {
        return this.salesChannelService.isDefault(ctx, salesChannel);
    }

    @ResolveField()
    allowedMarkets(@Ctx() ctx: RequestContext, @Parent() salesChannel: SalesChannel): Promise<Market[]> {
        return this.salesChannelService.getAllowedMarkets(ctx, salesChannel);
    }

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
