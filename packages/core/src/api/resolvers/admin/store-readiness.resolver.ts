import { Args, Query, Resolver } from '@nestjs/graphql';
import {
    Permission,
    QueryStoreReadinessArgs,
    QueryStoreReadinessMissingPricesArgs,
} from '@vendure/common/lib/generated-types';

import { MissingPricesPage } from '../../../service/helpers/store-readiness/missing-prices';
import { StoreReadinessReport } from '../../../service/helpers/store-readiness/store-readiness-types';
import { StoreReadinessService } from '../../../service/services/store-readiness.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class StoreReadinessResolver {
    constructor(private readonly storeReadinessService: StoreReadinessService) {}

    @Query()
    @Allow(Permission.ReadSettings)
    storeReadiness(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryStoreReadinessArgs,
    ): Promise<StoreReadinessReport> {
        return this.storeReadinessService.check(ctx, { storeIds: args.storeIds ?? undefined });
    }

    /** The service checks `ReadSettings` and catalog access on the Store of the Market. */
    @Query()
    @Allow(Permission.ReadSettings)
    storeReadinessMissingPrices(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryStoreReadinessMissingPricesArgs,
    ): Promise<MissingPricesPage> {
        return this.storeReadinessService.findMissingPrices(ctx, {
            marketId: args.marketId,
            skip: args.options?.skip,
            take: args.options?.take,
        });
    }
}
