import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Translated } from '../../../common/types/locale-types';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { SellerService } from '../../../service/services/seller.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Listing')
export class ListingEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private sellerService: SellerService,
    ) {}

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() listing: Listing,
    ): Promise<Translated<ProductVariant> | undefined> {
        return this.productVariantService.findOne(ctx, listing.productVariantId);
    }

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() listing: Listing): Promise<Seller | undefined> {
        if (listing.sellerId == null) {
            return;
        }
        return listing.seller ?? this.sellerService.findOne(ctx, listing.sellerId);
    }
}
