import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Store } from '../../../entity/store/store.entity';
import { EntityLoaderService } from '../../../service/helpers/entity-loader/entity-loader.service';
import { VariantBasePriceSummary } from '../../../service/helpers/price-list/base-price-summary.service';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';
import { BuyerTargetService } from '../../../service/services/buyer-target.service';
import { PriceListService } from '../../../service/services/price-list.service';
import { IdCodecService } from '../../common/id-codec.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('PriceList')
export class PriceListAdminEntityResolver {
    constructor(
        private priceListService: PriceListService,
        private buyerTargetService: BuyerTargetService,
        private idCodecService: IdCodecService,
    ) {}

    @ResolveField()
    owner(@Parent() priceList: PriceList) {
        return toGraphQLOwner(getOwnerOf(priceList));
    }

    @ResolveField()
    marketIds(@Ctx() ctx: RequestContext, @Parent() priceList: PriceList) {
        return this.priceListService.getMarketIds(ctx, priceList);
    }

    @ResolveField()
    markets(@Ctx() ctx: RequestContext, @Parent() priceList: PriceList) {
        return this.priceListService.getMarkets(ctx, priceList);
    }

    @ResolveField()
    async targets(@Ctx() ctx: RequestContext, @Parent() priceList: PriceList) {
        const targets = await this.priceListService.getTargets(ctx, priceList);
        return targets.map(({ type, targetId }) => ({
            type,
            targetId:
                targetId && this.buyerTargetService.hasEntityIds(type)
                    ? this.idCodecService.encode(targetId)
                    : targetId || null,
        }));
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

    @ResolveField()
    priceList(@Ctx() ctx: RequestContext, @Parent() entry: PriceListEntry): Promise<PriceList | undefined> {
        return this.priceListService.getEntryPriceList(ctx, entry);
    }
}

@Resolver('VariantBasePriceSummary')
export class VariantBasePriceSummaryAdminEntityResolver {
    constructor(private entityLoader: EntityLoaderService) {}

    @ResolveField()
    store(
        @Ctx() ctx: RequestContext,
        @Parent() { storeId }: VariantBasePriceSummary,
    ): Promise<Store | undefined> | undefined {
        return storeId == null ? undefined : this.entityLoader.byId(ctx, Store).load(storeId);
    }
}
