import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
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
}
