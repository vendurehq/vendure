import { Args, Query, Resolver } from '@nestjs/graphql';
import { Permission, QueryStoreReadinessArgs } from '@vendure/common/lib/generated-types';

import { StoreReadinessReport } from '../../../service/helpers/store-readiness/store-readiness-types';
import { StoreReadinessService } from '../../../service/services/store-readiness.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class StoreReadinessResolver {
    constructor(private readonly storeReadinessService: StoreReadinessService) {}

    /**
     * Checks every Store on which the active user holds `ReadSettings`, or only the given ones.
     * Gated on `Authenticated` so multi-Store administrators without a global role can call it
     * without a `vendure-store` header; `StoreReadinessService.check()` enforces `ReadSettings`
     * authorization (rejecting Seller contexts, targeted Stores without `ReadSettings`, callers
     * with no `ReadSettings` anywhere, and uncovered `storeIds`).
     */
    @Query()
    @Allow(Permission.Authenticated)
    storeReadiness(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryStoreReadinessArgs,
    ): Promise<StoreReadinessReport> {
        return this.storeReadinessService.check(ctx, { storeIds: args.storeIds ?? undefined });
    }
}
