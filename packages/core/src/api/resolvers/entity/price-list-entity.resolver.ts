import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { toOwnerResult } from '../../../service/helpers/utils/owner-scope';
import { PriceListService } from '../../../service/services/price-list.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('PriceList')
export class PriceListAdminEntityResolver {
    constructor(private priceListService: PriceListService) {}

    @ResolveField()
    owner(@Parent() priceList: PriceList) {
        return toOwnerResult(priceList);
    }

    @ResolveField()
    marketIds(@Ctx() ctx: RequestContext, @Parent() priceList: PriceList) {
        return this.priceListService.getMarketIds(ctx, priceList);
    }

    @ResolveField()
    async targets(@Ctx() ctx: RequestContext, @Parent() priceList: PriceList) {
        const targets = await this.priceListService.getTargets(ctx, priceList);
        return targets.map(target => ({ type: target.type, targetId: target.targetId || null }));
    }
}

@Resolver('PriceListEntry')
export class PriceListEntryAdminEntityResolver {
    constructor(private priceListService: PriceListService) {}

    @ResolveField()
    productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() entry: PriceListEntry,
    ): Promise<ProductVariant | undefined> {
        return this.priceListService.getEntryVariant(ctx, entry);
    }
}
