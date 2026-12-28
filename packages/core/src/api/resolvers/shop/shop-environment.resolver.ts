import { Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { BuyerVisibility as GqlBuyerVisibility } from '@vendure/common/lib/generated-shop-types';

import { InternalServerError } from '../../../common/error/errors';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';
import { BuyerVisibilityService } from '../../../service/services/buyer-visibility.service';
import { SalesChannelService } from '../../../service/services/sales-channel.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class ShopEnvironmentResolver {
    constructor(private buyerVisibilityService: BuyerVisibilityService) {}

    @Query()
    activeScope(@Ctx() ctx: RequestContext): { store: Store; market: Market; salesChannel: SalesChannel } {
        if (!ctx.store) {
            throw new InternalServerError('error.no-active-store');
        }
        if (!ctx.market) {
            throw new InternalServerError('error.no-active-market');
        }
        if (!ctx.salesChannel) {
            throw new InternalServerError('error.no-active-sales-channel');
        }
        return { store: ctx.store, market: ctx.market, salesChannel: ctx.salesChannel };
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

@Resolver('ActiveScope')
export class ShopActiveScopeResolver {
    constructor(private readonly salesChannelService: SalesChannelService) {}

    @ResolveField()
    availableMarkets(
        @Ctx() ctx: RequestContext,
        @Parent() scope: { salesChannel: SalesChannel },
    ): Promise<Market[]> {
        return this.salesChannelService.getAvailableMarkets(ctx, scope.salesChannel);
    }
}
