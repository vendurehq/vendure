import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Market } from '../../../entity/market/market.entity';
import { PaymentMethod } from '../../../entity/payment-method/payment-method.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/utils/owner-scope';
import { PaymentMethodService } from '../../../service/services/payment-method.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('PaymentMethod')
export class PaymentMethodAdminEntityResolver {
    constructor(private paymentMethodService: PaymentMethodService) {}

    @ResolveField()
    owner(@Parent() paymentMethod: PaymentMethod) {
        return toGraphQLOwner(getOwnerOf(paymentMethod));
    }

    @ResolveField()
    markets(@Ctx() ctx: RequestContext, @Parent() paymentMethod: PaymentMethod): Promise<Market[]> {
        return this.paymentMethodService.getMarkets(ctx, paymentMethod);
    }

    @ResolveField()
    salesChannels(
        @Ctx() ctx: RequestContext,
        @Parent() paymentMethod: PaymentMethod,
    ): Promise<SalesChannel[]> {
        return this.paymentMethodService.getSalesChannels(ctx, paymentMethod);
    }
}
