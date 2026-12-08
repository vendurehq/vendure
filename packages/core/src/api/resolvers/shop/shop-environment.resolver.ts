import { Query, Resolver } from '@nestjs/graphql';
import { BuyerVisibility as GqlBuyerVisibility } from '@vendure/common/lib/generated-shop-types';

import { InternalServerError } from '../../../common/error/errors';
import { Channel } from '../../../entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';
import { BuyerVisibilityService } from '../../../service/services/buyer-visibility.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class ShopEnvironmentResolver {
    constructor(private buyerVisibilityService: BuyerVisibilityService) {}

    @Query()
    async activeChannel(@Ctx() ctx: RequestContext): Promise<Channel> {
        // TODO(v4-channels P11-2): remove activeChannel once Channel is deleted.
        return ctx.channel;
    }

    @Query()
    async activeStore(@Ctx() ctx: RequestContext): Promise<Store> {
        if (!ctx.store) {
            throw new InternalServerError('error.no-active-store');
        }
        return ctx.store;
    }

    @Query()
    async activeMarket(@Ctx() ctx: RequestContext): Promise<Market> {
        if (!ctx.market) {
            throw new InternalServerError('error.no-active-market');
        }
        return ctx.market;
    }

    @Query()
    async activeSalesChannel(@Ctx() ctx: RequestContext): Promise<SalesChannel> {
        if (!ctx.salesChannel) {
            throw new InternalServerError('error.no-active-sales-channel');
        }
        return ctx.salesChannel;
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
