import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationCreateListingArgs,
    MutationDeleteListingArgs,
    MutationSetListingStatusArgs,
    MutationSetListingStockArgs,
    Permission,
    QueryListingArgs,
    QueryListingsArgs,
    QueryOfferableProductVariantsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { ForbiddenError } from '../../../common/error/errors';
import { Translated } from '../../../common/types/locale-types';
import { idsAreEqual } from '../../../common/utils';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Store } from '../../../entity/store/store.entity';
import { ListingService } from '../../../service/services/listing.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { StockMovementService } from '../../../service/services/stock-movement.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('Listing')
export class ListingResolver {
    constructor(
        private listingService: ListingService,
        private productVariantService: ProductVariantService,
        private stockMovementService: StockMovementService,
    ) {}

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

    @Query()
    @Allow(Permission.CreateListing)
    async offerableProductVariants(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryOfferableProductVariantsArgs,
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        const ownSellerId = ctx.isSellerContext ? ctx.sellerId : undefined;
        const sellerId = args.sellerId ?? ownSellerId;
        if (ownSellerId != null && !idsAreEqual(ownSellerId, sellerId)) {
            throw new ForbiddenError();
        }
        return this.productVariantService.findOfferable(ctx, sellerId, args.options || undefined);
    }

    @Query()
    @Allow(Permission.CreateListing)
    async listingStores(@Ctx() ctx: RequestContext): Promise<Store[]> {
        return this.listingService.getStoresForNewListings(ctx);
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
    @Allow(Permission.UpdateListing)
    async setListingStock(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSetListingStockArgs,
    ): Promise<Listing> {
        return this.stockMovementService.setListingStock(ctx, args.input);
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
