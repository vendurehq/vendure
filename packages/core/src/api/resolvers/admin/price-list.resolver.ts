import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationCreatePriceListArgs,
    MutationDeletePriceListArgs,
    MutationDeletePriceListEntriesArgs,
    MutationDeletePriceListsArgs,
    MutationUpdatePriceListArgs,
    MutationUpsertPriceListEntriesArgs,
    Permission,
    QueryPriceListArgs,
    QueryPriceListEntriesArgs,
    QueryPriceListsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { ListQueryOptions } from '../../../common/types/common-types';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { PriceListService } from '../../../service/services/price-list.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('PriceList')
export class PriceListResolver {
    constructor(private priceListService: PriceListService) {}

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceLists(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryPriceListsArgs,
        @Relations(PriceList) relations: RelationPaths<PriceList>,
    ): Promise<PaginatedList<PriceList>> {
        return this.priceListService.findAll(
            ctx,
            (args.options as ListQueryOptions<PriceList>) || undefined,
            relations,
        );
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceList(@Ctx() ctx: RequestContext, @Args() args: QueryPriceListArgs): Promise<PriceList | undefined> {
        return this.priceListService.findOne(ctx, args.id);
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryPriceListEntriesArgs,
        @Relations({ entity: PriceListEntry, omit: ['productVariant'] })
        relations: RelationPaths<PriceListEntry>,
    ): Promise<PaginatedList<PriceListEntry>> {
        return this.priceListService.findEntries(
            ctx,
            args.priceListId,
            (args.options as ListQueryOptions<PriceListEntry>) || undefined,
            relations,
        );
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateCatalog, Permission.CreatePriceList)
    createPriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreatePriceListArgs,
    ): Promise<PriceList> {
        return this.priceListService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    updatePriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdatePriceListArgs,
    ): Promise<PriceList> {
        return this.priceListService.update(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteCatalog, Permission.DeletePriceList)
    deletePriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListArgs,
    ): Promise<DeletionResponse> {
        return this.priceListService.delete(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteCatalog, Permission.DeletePriceList)
    deletePriceLists(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListsArgs,
    ): Promise<DeletionResponse[]> {
        return this.priceListService.deleteMany(ctx, args.ids);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    upsertPriceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpsertPriceListEntriesArgs,
    ): Promise<PriceListEntry[]> {
        return this.priceListService.upsertEntries(ctx, args.priceListId, args.entries);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    deletePriceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListEntriesArgs,
    ): Promise<DeletionResponse> {
        return this.priceListService.deleteEntries(ctx, args.priceListId, args.ids);
    }
}
