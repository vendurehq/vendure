import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Translated } from '../../../common/types/locale-types';
import { Channel } from '../../../entity/channel/channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { StoreGlobalCatalog } from '../../../entity/store/store.entity';
import { ChannelService } from '../../../service/services/channel.service';
import { SellerService } from '../../../service/services/seller.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Channel')
export class ChannelEntityResolver {
    constructor(private sellerService: SellerService) {}

    @ResolveField()
    async seller(
        @Ctx() ctx: RequestContext,
        @Parent() channel: Channel,
    ): Promise<Translated<Seller> | undefined> {
        // createChannel and updateChannel return a Channel whose seller relation was assigned in
        // memory without sellerId being populated, so fall back to the relation's own id.
        const sellerId = channel.sellerId ?? channel.seller?.id;
        return sellerId ? this.sellerService.findOne(ctx, sellerId) : undefined;
    }
}

@Resolver('Channel')
export class ChannelAdminEntityResolver {
    constructor(private channelService: ChannelService) {}

    // TODO(v4-channels P11-2): read from the Channel's Store while Channel exists; it moves to the Store type.
    @ResolveField()
    async globalCatalog(
        @Ctx() ctx: RequestContext,
        @Parent() channel: Channel,
    ): Promise<StoreGlobalCatalog | null> {
        const { store } = await this.channelService.getStoreMirror(ctx, channel.id);
        return store?.globalCatalog ?? null;
    }
}
