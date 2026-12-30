import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ShippingMethodQuote } from '@vendure/common/lib/generated-types';

import { Seller } from '../../../entity/seller/seller.entity';
import { RequestContext } from '../../common/request-context';
import { SellerLoader } from '../../common/seller-loader';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('ShippingMethodQuote')
export class ShippingMethodQuoteEntityResolver {
    constructor(private sellerLoader: SellerLoader) {}

    @ResolveField()
    seller(@Ctx() ctx: RequestContext, @Parent() quote: ShippingMethodQuote): Promise<Seller | undefined> {
        return this.sellerLoader.load(ctx, quote.sellerId);
    }
}
