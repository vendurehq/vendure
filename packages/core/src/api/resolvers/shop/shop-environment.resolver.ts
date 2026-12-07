import { Query, Resolver } from '@nestjs/graphql';
import { BuyerVisibility as GqlBuyerVisibility } from '@vendure/common/lib/generated-shop-types';

import { Channel } from '../../../entity';
import { BuyerVisibilityService } from '../../../service/services/buyer-visibility.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class ShopEnvironmentResolver {
    constructor(private buyerVisibilityService: BuyerVisibilityService) {}

    @Query()
    async activeChannel(@Ctx() ctx: RequestContext): Promise<Channel> {
        // TODO(v4-channels P11-2): the activeChannel query returns the Channel until the API exposes the active Store, Market and SalesChannel.
        return ctx.channel;
    }

    @Query()
    async activeBuyerVisibility(@Ctx() ctx: RequestContext): Promise<GqlBuyerVisibility> {
        const visibility = await this.buyerVisibilityService.getActiveBuyerVisibility(ctx);
        return {
            hash: this.buyerVisibilityService.getHash(visibility),
            restricted: !visibility.unrestricted,
        };
    }
}
