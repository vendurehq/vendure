import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { Translated } from '../../../common/types/locale-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Country } from '../../../entity/region/country.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { MarketService } from '../../../service/services/market.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Market')
export class MarketEntityResolver {
    constructor(
        private marketService: MarketService,
        private connection: TransactionalConnection,
    ) {}

    @ResolveField()
    isDefault(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<boolean> {
        return this.marketService.isDefault(ctx, market);
    }

    @ResolveField()
    countries(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Array<Translated<Country>>> {
        return this.marketService.getCountries(ctx, market);
    }

    @ResolveField()
    async defaultTaxZone(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Zone | undefined> {
        if (market.defaultTaxZone) {
            return market.defaultTaxZone;
        }
        if (!market.defaultTaxZoneId) {
            return undefined;
        }
        const zone = await this.connection
            .getRepository(ctx, Zone)
            .findOne({ where: { id: market.defaultTaxZoneId } });
        return zone ?? undefined;
    }

    @ResolveField()
    async defaultShippingZone(
        @Ctx() ctx: RequestContext,
        @Parent() market: Market,
    ): Promise<Zone | undefined> {
        if (market.defaultShippingZone) {
            return market.defaultShippingZone;
        }
        if (!market.defaultShippingZoneId) {
            return undefined;
        }
        const zone = await this.connection
            .getRepository(ctx, Zone)
            .findOne({ where: { id: market.defaultShippingZoneId } });
        return zone ?? undefined;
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
