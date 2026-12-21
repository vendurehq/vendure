import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationCreateListingArgs,
    MutationDeleteListingArgs,
    MutationSetListingStatusArgs,
    Permission,
    QueryListingArgs,
    QueryListingsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { Listing } from '../../../entity/listing/listing.entity';
import { ListingService } from '../../../service/services/listing.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('Listing')
export class ListingResolver {
    constructor(private listingService: ListingService) {}

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct, Permission.ReadListing)
    async listings(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryListingsArgs,
        @Relations(Listing) relations: RelationPaths<Listing>,
    ): Promise<PaginatedList<Listing>> {
        return this.listingService.findAll(ctx, args.options || undefined, relations);
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct, Permission.ReadListing)
    async listing(@Ctx() ctx: RequestContext, @Args() args: QueryListingArgs): Promise<Listing | undefined> {
        return this.listingService.findOne(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateListing)
    async createListing(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreateListingArgs,
    ): Promise<Listing> {
        return this.listingService.create(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.ApproveListing, Permission.UpdateListing)
    async setListingStatus(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSetListingStatusArgs,
    ): Promise<Listing> {
        return this.listingService.setStatus(ctx, args.id, args.status);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteListing)
    async deleteListing(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeleteListingArgs,
    ): Promise<DeletionResponse> {
        return this.listingService.delete(ctx, args.id);
    }
}
