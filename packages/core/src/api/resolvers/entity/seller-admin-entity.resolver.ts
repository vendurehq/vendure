import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { SellerTaxOrigin } from '../../../entity/seller/seller-tax-origin.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { SellerService } from '../../../service/services/seller.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Seller')
export class SellerAdminEntityResolver {
    constructor(private sellerService: SellerService) {}

    @ResolveField()
    async taxOrigins(@Ctx() ctx: RequestContext, @Parent() seller: Seller): Promise<SellerTaxOrigin[]> {
        return this.sellerService.getTaxOrigins(ctx, seller.id);
    }
}
