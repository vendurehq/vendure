import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { ForbiddenError } from '../../../common/error/errors';
import { Translated } from '../../../common/types/locale-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Country } from '../../../entity/region/country.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { MarketService } from '../../../service/services/market.service';
import { StoreService } from '../../../service/services/store.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

/**
 * A Seller context reads a Market for its own price lists: its identity, currency and countries.
 * The Store's Zones, stock locations and assortment lists stay hidden from it, also when it
 * reaches the Market through a price list.
 */
function assertNotSellerContext(ctx: RequestContext): void {
    if (ctx.isSellerContext) {
        throw new ForbiddenError();
    }
}

@Resolver('Market')
export class MarketEntityResolver {
    constructor(
        private marketService: MarketService,
        private storeService: StoreService,
        private connection: TransactionalConnection,
    ) {}

    @ResolveField()
    async store(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Store | undefined> {
        return (await this.storeService.getStoreScope(ctx, market.storeId)).store;
    }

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
        assertNotSellerContext(ctx);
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
        assertNotSellerContext(ctx);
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
        assertNotSellerContext(ctx);
        return this.marketService.getStockLocations(ctx, market);
    }

    @ResolveField()
    async assortmentProductIds(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<ID[]> {
        assertNotSellerContext(ctx);
        return (await this.marketService.getAssortment(ctx, market)).productIds;
    }

    @ResolveField()
    async assortmentVariantIds(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<ID[]> {
        assertNotSellerContext(ctx);
        return (await this.marketService.getAssortment(ctx, market)).productVariantIds;
    }
}
