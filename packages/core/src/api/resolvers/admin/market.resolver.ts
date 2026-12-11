import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationAddMarketExclusionsArgs,
    MutationCreateMarketArgs,
    MutationDeleteMarketArgs,
    MutationRemoveMarketExclusionsArgs,
    MutationUpdateMarketArgs,
    Permission,
    QueryMarketArgs,
    QueryMarketsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { Market } from '../../../entity/market/market.entity';
import { MarketService } from '../../../service/services/market.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('Market')
export class MarketResolver {
    constructor(private marketService: MarketService) {}

    @Query()
    @Allow(Permission.ReadSettings, Permission.ReadMarket)
    async markets(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryMarketsArgs,
        @Relations(Market) relations: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        if (args.sellerId != null) {
            return this.marketService.findAllOfSeller(
                ctx,
                args.sellerId,
                args.storeId,
                args.options || undefined,
                relations,
            );
        }
        return this.marketService.findAll(ctx, args.storeId, args.options || undefined, relations);
    }

    @Query()
    @Allow(Permission.ReadSettings, Permission.ReadMarket)
    async market(@Ctx() ctx: RequestContext, @Args() args: QueryMarketArgs): Promise<Market | undefined> {
        return this.marketService.findOne(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateSettings, Permission.CreateMarket)
    async createMarket(@Ctx() ctx: RequestContext, @Args() args: MutationCreateMarketArgs): Promise<Market> {
        return this.marketService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateMarket)
    async updateMarket(@Ctx() ctx: RequestContext, @Args() args: MutationUpdateMarketArgs): Promise<Market> {
        return this.marketService.update(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteSettings, Permission.DeleteMarket)
    async deleteMarket(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeleteMarketArgs,
    ): Promise<DeletionResponse> {
        return this.marketService.delete(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateMarket)
    async addMarketExclusions(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationAddMarketExclusionsArgs,
    ): Promise<Market> {
        return this.marketService.addExclusions(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateMarket)
    async removeMarketExclusions(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationRemoveMarketExclusionsArgs,
    ): Promise<Market> {
        return this.marketService.removeExclusions(ctx, args.input);
    }
}
