import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { Market } from '../../../entity/market/market.entity';
import { Country } from '../../../entity/region/country.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { MarketService } from '../../../service/services/market.service';
import { ZoneService } from '../../../service/services/zone.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Market')
export class MarketEntityResolver {
    constructor(
        private marketService: MarketService,
        private zoneService: ZoneService,
    ) {}

    @ResolveField()
    isDefault(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<boolean> {
        return this.marketService.isDefault(ctx, market);
    }

    @ResolveField()
    countries(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Country[]> {
        return this.marketService.getCountries(ctx, market);
    }

    @ResolveField()
    async defaultTaxZone(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Zone | undefined> {
        if (market.defaultTaxZone) {
            return market.defaultTaxZone;
        }
        return market.defaultTaxZoneId ? this.zoneService.findOne(ctx, market.defaultTaxZoneId) : undefined;
    }

    @ResolveField()
    async defaultShippingZone(
        @Ctx() ctx: RequestContext,
        @Parent() market: Market,
    ): Promise<Zone | undefined> {
        if (market.defaultShippingZone) {
            return market.defaultShippingZone;
        }
        return market.defaultShippingZoneId
            ? this.zoneService.findOne(ctx, market.defaultShippingZoneId)
            : undefined;
    }
}

@Resolver('Market')
export class MarketAdminEntityResolver {
    constructor(private marketService: MarketService) {}

    @ResolveField()
    stockLocations(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<StockLocation[]> {
        return this.marketService.getStockLocations(ctx, market);
    }

    @ResolveField()
    async excludedProductIds(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<ID[]> {
        return (await this.marketService.getExclusions(ctx, market)).productIds;
    }

    @ResolveField()
    async excludedVariantIds(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<ID[]> {
        return (await this.marketService.getExclusions(ctx, market)).productVariantIds;
    }
}
