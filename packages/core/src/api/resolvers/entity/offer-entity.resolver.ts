import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { GraphQLResolveInfo } from 'graphql';
import { In } from 'typeorm';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { ConfigService } from '../../../config/config.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Seller } from '../../../entity/seller/seller.entity';
import {
    ApiPurchasableStatus,
    toApiPurchasableStatus,
} from '../../../service/helpers/utils/not-purchasable-reason';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { PurchasableArgs, PurchasableBuyerArg } from '../../common/purchasable-buyer-arg';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

import type { OfferResult } from './product-variant-entity.resolver';

@Resolver('Offer')
export class OfferEntityResolver {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private productVariantService: ProductVariantService,
        private purchasableBuyer: PurchasableBuyerArg,
        private requestContextCache: RequestContextCacheService,
    ) {}

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() offer: OfferResult): Promise<Seller | undefined> {
        if (offer.sellerId == null) {
            return undefined;
        }
        return this.getSellerLoader(ctx).load(offer.sellerId);
    }

    private getSellerLoader(ctx: RequestContext): DataLoader<ID, Seller | undefined, string> {
        return this.requestContextCache.get(
            ctx,
            'OfferEntityResolver.sellerLoader',
            () =>
                new DataLoader<ID, Seller | undefined, string>(
                    async sellerIds => {
                        const sellers = await this.connection.getRepository(ctx, Seller).find({
                            where: { id: In([...sellerIds]) },
                        });
                        const byId = new Map(sellers.map(s => [String(s.id), s]));
                        return sellerIds.map(id => byId.get(String(id)));
                    },
                    { maxBatchSize: 500, cacheKeyFn: String },
                ),
        );
    }

    @ResolveField()
    async stockLevel(@Ctx() ctx: RequestContext, @Parent() offer: OfferResult): Promise<string> {
        const { stockDisplayStrategy } = this.configService.catalogOptions;
        return stockDisplayStrategy.getStockLevel(ctx, offer.productVariant, offer.saleableStock);
    }

    @ResolveField()
    async purchasable(
        @Ctx() ctx: RequestContext,
        @Parent() offer: OfferResult,
        @Args() args: PurchasableArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<ApiPurchasableStatus> {
        const buyer = await this.purchasableBuyer.fromArgs(ctx, info, args);
        const status = buyer
            ? await this.productVariantService.getPurchasableStatus(ctx, offer.productVariant, {
                  buyer,
                  sellerId: offer.sellerId,
                  fresh: true,
              })
            : offer.purchasable;
        return toApiPurchasableStatus(ctx, status);
    }

    @ResolveField()
    buyerPrice(@Parent() offer: OfferResult) {
        return offer.buyerPrice && { productVariantId: offer.productVariant.id, ...offer.buyerPrice };
    }
}
