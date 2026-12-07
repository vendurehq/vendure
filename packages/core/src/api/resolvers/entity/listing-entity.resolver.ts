import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { IsNull } from 'typeorm';

import { Translated } from '../../../common/types/locale-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { TranslatorService } from '../../../service/helpers/translator/translator.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { SellerService } from '../../../service/services/seller.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Listing')
export class ListingEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private sellerService: SellerService,
        private connection: TransactionalConnection,
        private translator: TranslatorService,
    ) {}

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() listing: Listing,
    ): Promise<Translated<ProductVariant> | undefined> {
        const variant = await this.productVariantService.findOne(ctx, listing.productVariantId);
        if (variant) {
            return variant;
        }
        // A Store reviewing a Seller's PENDING Listing reads the variant it is asked to approve
        // even before the variant is listed in the Store.
        const raw = await this.connection.getRepository(ctx, ProductVariant).findOne({
            where: { id: listing.productVariantId, deletedAt: IsNull() },
            relations: { product: { featuredAsset: true }, featuredAsset: true, taxCategory: true },
        });
        if (!raw) {
            return undefined;
        }
        return this.translator.translate(
            await this.productVariantService.applyChannelPriceAndTax(raw, ctx),
            ctx,
            ['product'],
        );
    }

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() listing: Listing): Promise<Seller | undefined> {
        if (listing.sellerId == null) {
            return;
        }
        return listing.seller ?? this.sellerService.findOne(ctx, listing.sellerId);
    }
}
