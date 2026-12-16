import { Args, Query, Resolver } from '@nestjs/graphql';
import { Permission, QueryStoreReadinessArgs } from '@vendure/common/lib/generated-types';

import { ForbiddenError } from '../../../common/error/errors';
import { LogLevel } from '../../../config/logger/vendure-logger';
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
     * without a `vendure-store` header; `canCheckReadiness` enforces `ReadSettings` on the active
     * scope or at least one covered Store, and `StoreReadinessService` enforces per-Store access.
     */
    @Query()
    @Allow(Permission.Authenticated)
    storeReadiness(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryStoreReadinessArgs,
    ): Promise<StoreReadinessReport> {
        if (!this.canCheckReadiness(ctx)) {
            throw new ForbiddenError(LogLevel.Verbose);
        }
        return this.storeReadinessService.check(ctx, { storeIds: args.storeIds ?? undefined });
    }

    private canCheckReadiness(ctx: RequestContext): boolean {
        if (ctx.userHasPermissions([Permission.ReadSettings])) {
            return true;
        }
        const user = ctx.session?.user;
        if (!user || ctx.isSellerContext) {
            return false;
        }
        return user.storePermissions.some(entry =>
            ctx.userHasPermissions([Permission.ReadSettings], { storeId: entry.storeId }),
        );
    }
}
