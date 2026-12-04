import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Market } from '../../../entity/market/market.entity';
import { Country } from '../../../entity/region/country.entity';
import { MarketService } from '../../../service/services/market.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Market')
export class MarketEntityResolver {
    constructor(private marketService: MarketService) {}

    @ResolveField()
    isDefault(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<boolean> {
        return this.marketService.isDefault(ctx, market);
    }

    @ResolveField()
    countries(@Ctx() ctx: RequestContext, @Parent() market: Market): Promise<Country[]> {
        return this.marketService.getCountries(ctx, market);
    }
}
