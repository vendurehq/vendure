import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Seller } from '../../../entity/seller/seller.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ShippingMethodService } from '../../../service/services/shipping-method.service';
import { RequestContext } from '../../common/request-context';
import { SellerLoader } from '../../common/seller-loader';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('ShippingLine')
export class ShippingLineEntityResolver {
    constructor(
        private shippingMethodService: ShippingMethodService,
        private sellerLoader: SellerLoader,
        private requestContextCache: RequestContextCacheService,
    ) {}

    @ResolveField()
    async shippingMethod(@Ctx() ctx: RequestContext, @Parent() shippingLine: ShippingLine) {
        if (shippingLine.shippingMethodId) {
            // Does not need to be decoded because it is an internal property
            // which is never exposed to the outside world.
            const shippingMethodId = shippingLine.shippingMethodId;
            // The fields of a line, and the lines of a list of Orders, share one lookup for each method
            return this.requestContextCache.get(
                ctx,
                `ShippingLineEntityResolver.shippingMethod:${shippingMethodId}`,
                () => this.findShippingMethod(ctx, shippingMethodId),
            );
        } else {
            return null;
        }
    }

    @ResolveField()
    async sellerId(
        @Ctx() ctx: RequestContext,
        @Parent() shippingLine: ShippingLine,
    ): Promise<ID | null | undefined> {
        return (await this.shippingMethod(ctx, shippingLine))?.ownerSellerId;
    }

    @ResolveField()
    async seller(
        @Ctx() ctx: RequestContext,
        @Parent() shippingLine: ShippingLine,
    ): Promise<Seller | undefined> {
        return this.sellerLoader.load(ctx, await this.sellerId(ctx, shippingLine));
    }

    private async findShippingMethod(ctx: RequestContext, shippingMethodId: ID) {
        // Fall back to an unscoped lookup only when the method is no longer in
        // this store (unassigned/deleted but still referenced), so the
        // non-nullable field resolves without broadening visibility otherwise.
        const scoped = await this.shippingMethodService.findOne(ctx, shippingMethodId, true);
        return scoped ?? this.shippingMethodService.findOne(ctx, shippingMethodId, true, [], false);
    }
}
