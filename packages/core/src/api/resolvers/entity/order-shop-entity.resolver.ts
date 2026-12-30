import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Order } from '../../../entity/order/order.entity';
import { TranslatorService } from '../../../service/helpers/translator/translator.service';
import { OrderService } from '../../../service/services/order.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Order')
export class OrderShopEntityResolver {
    constructor(private orderService: OrderService) {}

    @ResolveField()
    sellerOrders(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        return this.orderService.getSellerOrders(ctx, order);
    }
}

/** Resolves the `SellerOrder` of the Shop API, which is an Order of the type `Seller`. */
@Resolver('SellerOrder')
export class SellerOrderEntityResolver {
    constructor(
        private orderService: OrderService,
        private translator: TranslatorService,
    ) {}

    @ResolveField()
    seller(@Ctx() ctx: RequestContext, @Parent() sellerOrder: Order) {
        return sellerOrder.seller && this.translator.translate(sellerOrder.seller, ctx);
    }

    @ResolveField()
    fulfillments(@Ctx() ctx: RequestContext, @Parent() sellerOrder: Order) {
        return this.orderService.getOrderFulfillments(ctx, sellerOrder);
    }
}
