import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationAddToSalesChannelAssortmentArgs,
    MutationCreateSalesChannelArgs,
    MutationDeleteSalesChannelArgs,
    MutationRemoveFromSalesChannelAssortmentArgs,
    MutationUpdateSalesChannelArgs,
    Permission,
    QuerySalesChannelArgs,
    QuerySalesChannelsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { SalesChannelService } from '../../../service/services/sales-channel.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('SalesChannel')
export class SalesChannelResolver {
    constructor(private salesChannelService: SalesChannelService) {}

    @Query()
    @Allow(Permission.ReadSettings, Permission.ReadSalesChannel)
    async salesChannels(
        @Ctx() ctx: RequestContext,
        @Args() args: QuerySalesChannelsArgs,
        @Relations(SalesChannel) relations: RelationPaths<SalesChannel>,
    ): Promise<PaginatedList<SalesChannel>> {
        return this.salesChannelService.findAll(ctx, args.storeId, args.options || undefined, relations, {
            allStores: args.allStores,
        });
    }

    @Query()
    @Allow(Permission.ReadSettings, Permission.ReadSalesChannel)
    async salesChannel(
        @Ctx() ctx: RequestContext,
        @Args() args: QuerySalesChannelArgs,
    ): Promise<SalesChannel | undefined> {
        return this.salesChannelService.findOne(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateSettings, Permission.CreateSalesChannel)
    async createSalesChannel(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreateSalesChannelArgs,
    ): Promise<SalesChannel> {
        return this.salesChannelService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateSalesChannel)
    async updateSalesChannel(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdateSalesChannelArgs,
    ): Promise<SalesChannel> {
        return this.salesChannelService.update(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteSettings, Permission.DeleteSalesChannel)
    async deleteSalesChannel(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeleteSalesChannelArgs,
    ): Promise<DeletionResponse> {
        return this.salesChannelService.delete(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateSalesChannel)
    async addToSalesChannelAssortment(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationAddToSalesChannelAssortmentArgs,
    ): Promise<SalesChannel> {
        return this.salesChannelService.addToAssortment(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateSettings, Permission.UpdateSalesChannel)
    async removeFromSalesChannelAssortment(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationRemoveFromSalesChannelAssortmentArgs,
    ): Promise<SalesChannel> {
        return this.salesChannelService.removeFromAssortment(ctx, args.input);
    }
}
