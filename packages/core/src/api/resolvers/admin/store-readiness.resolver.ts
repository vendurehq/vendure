import { Args, Query, Resolver } from '@nestjs/graphql';
import { Permission, QueryStoreReadinessArgs } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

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
        @Args() args: QueryStoreReadinessArgs & { storeIds?: ID[] | null },
    ): Promise<StoreReadinessReport> {
        return this.storeReadinessService.check(ctx, { storeIds: args.storeIds ?? undefined });
    }
}
