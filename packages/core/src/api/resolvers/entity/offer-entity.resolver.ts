import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { ConfigService } from '../../../config/config.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Seller } from '../../../entity/seller/seller.entity';
import { toApiNotPurchasableReason } from '../../../service/helpers/utils/not-purchasable-reason';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

import type { OfferResult } from './product-variant-entity.resolver';

@Resolver('Offer')
export class OfferEntityResolver {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
    ) {}

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() offer: OfferResult): Promise<Seller | undefined> {
        if (offer.sellerId == null) {
            return undefined;
        }
        const seller = await this.connection.getRepository(ctx, Seller).findOne({
            where: { id: offer.sellerId },
        });
        return seller ?? undefined;
    }

    @ResolveField()
    async stockLevel(@Ctx() ctx: RequestContext, @Parent() offer: OfferResult): Promise<string> {
        const { stockDisplayStrategy } = this.configService.catalogOptions;
        return stockDisplayStrategy.getStockLevel(ctx, offer.productVariant, offer.saleableStock);
    }

    @ResolveField()
    purchasable(
        @Ctx() ctx: RequestContext,
        @Parent() offer: OfferResult,
    ): { isPurchasable: boolean; reason: string | null } {
        const { isPurchasable, reason } = offer.purchasable;
        return {
            isPurchasable,
            reason: reason ? toApiNotPurchasableReason(ctx, reason as any) : null,
        };
    }

    @ResolveField()
    buyerPrice(@Parent() offer: OfferResult) {
        return offer.buyerPrice && { productVariantId: offer.productVariant.id, ...offer.buyerPrice };
    }
}
