import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    CurrencyCode,
    DeletionResponse,
    MutationAddToMarketAssortmentArgs,
    MutationCreateMarketArgs,
    MutationDeleteMarketArgs,
    MutationRemoveFromMarketAssortmentArgs,
    MutationUpdateMarketArgs,
    Permission,
    QueryMarketArgs,
    QueryMarketsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { ForbiddenError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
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

    // A Seller context reads the Markets of its own Seller with ReadPriceList, which ReadMarket
    // and ReadSettings never grant there. Other contexts need one of those two.
    @Query()
    @Allow(Permission.ReadSettings, Permission.ReadMarket, Permission.ReadPriceList)
    async markets(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryMarketsArgs,
        @Relations(Market) relations: RelationPaths<Market>,
    ): Promise<PaginatedList<Market>> {
        if (ctx.isSellerContext) {
            if (args.sellerId == null || !idsAreEqual(args.sellerId, ctx.sellerId)) {
                throw new ForbiddenError();
            }
        } else if (!ctx.userHasPermissions([Permission.ReadSettings, Permission.ReadMarket])) {
            throw new ForbiddenError();
        }
        if (args.sellerId != null) {
            return this.marketService.findBySeller(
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
    @Allow(Permission.Authenticated)
    marketCurrencyCodes(@Ctx() ctx: RequestContext): Promise<CurrencyCode[]> {
        if (ctx.isUnscoped) {
            throw new ForbiddenError();
        }
        return this.marketService.getCurrencyCodes(ctx);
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
    async addToMarketAssortment(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationAddToMarketAssortmentArgs,
    ): Promise<Market> {
        return this.marketService.addToAssortment(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateMarket)
    async removeFromMarketAssortment(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationRemoveFromMarketAssortmentArgs,
    ): Promise<Market> {
        return this.marketService.removeFromAssortment(ctx, args.input);
    }
}
