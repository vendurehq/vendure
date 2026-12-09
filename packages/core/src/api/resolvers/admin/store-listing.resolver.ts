import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    MutationAssignStockLocationsToStoresArgs,
    MutationRemoveStockLocationsFromStoresArgs,
    MutationSetCollectionsStoreListingArgs,
    MutationSetProductsStoreListingArgs,
    MutationSetProductVariantsStoreListingArgs,
    Permission,
    QueryProductStoreListingsArgs,
    QueryProductVariantStoreListingsArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { Translated } from '../../../common/types/locale-types';
import { Collection } from '../../../entity/collection/collection.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import {
    ProductStoreListing,
    ProductVariantStoreListing,
    StoreListingService,
} from '../../../service/services/store-listing.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver()
export class StoreListingResolver {
    constructor(private storeListingService: StoreListingService) {}

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct)
    async productStoreListings(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryProductStoreListingsArgs,
    ): Promise<PaginatedList<ProductStoreListing>> {
        return this.storeListingService.getProductStoreListings(
            ctx,
            args.productId,
            args.options ?? undefined,
        );
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct)
    async productVariantStoreListings(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryProductVariantStoreListingsArgs,
    ): Promise<PaginatedList<ProductVariantStoreListing>> {
        return this.storeListingService.getProductVariantStoreListings(
            ctx,
            args.productVariantId,
            args.options ?? undefined,
        );
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdateProduct)
    async setProductsStoreListing(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSetProductsStoreListingArgs,
    ): Promise<ProductStoreListing[]> {
        return this.storeListingService.setProductsStoreListing(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    // As for assignProductVariantsToChannel: the service needs UpdateCatalog in each Store, and an
    // aggregate alone may not guard an operation (see permission-scopes.spec.ts)
    @Allow(Permission.UpdateCatalog, Permission.UpdateProduct)
    async setProductVariantsStoreListing(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSetProductVariantsStoreListingArgs,
    ): Promise<ProductVariantStoreListing[]> {
        return this.storeListingService.setProductVariantsStoreListing(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(
        Permission.UpdateCatalog,
        Permission.UpdateCollection,
        Permission.DeleteCatalog,
        Permission.DeleteCollection,
    )
    async setCollectionsStoreListing(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSetCollectionsStoreListingArgs,
    ): Promise<Array<Translated<Collection>>> {
        return this.storeListingService.setCollectionsStoreListing(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateStockLocation)
    async assignStockLocationsToStores(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationAssignStockLocationsToStoresArgs,
    ): Promise<StockLocation[]> {
        return this.storeListingService.assignStockLocationsToStores(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteStockLocation)
    async removeStockLocationsFromStores(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationRemoveStockLocationsFromStoresArgs,
    ): Promise<StockLocation[]> {
        return this.storeListingService.removeStockLocationsFromStores(ctx, args.input);
    }
}
