import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { HistoryEntryListOptions, OrderHistoryArgs, SortOrder } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { holdsSomePermissionFor } from '../../../common/permission-coverage';
import { assertFound } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { CustomerService, TranslatorService } from '../../../service/index';
import { HistoryService } from '../../../service/services/history.service';
import { OrderService } from '../../../service/services/order.service';
import { SellerService } from '../../../service/services/seller.service';
import { ApiType } from '../../common/get-api-type';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Order')
export class OrderEntityResolver {
    constructor(
        private orderService: OrderService,
        private customerService: CustomerService,
        private historyService: HistoryService,
        private translator: TranslatorService,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}

    @ResolveField()
    async payments(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.payments) {
            return order.payments;
        }
        return this.orderService.getOrderPayments(ctx, order.id);
    }

    @ResolveField()
    async fulfillments(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.fulfillments) {
            return order.fulfillments;
        }
        return this.orderService.getOrderFulfillments(ctx, order);
    }

    @ResolveField()
    async lineGroups(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        return this.orderService.getOrderLineGroups(ctx, order.id);
    }

    @ResolveField()
    async surcharges(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.surcharges) {
            return order.surcharges;
        }
        return this.orderService.getOrderSurcharges(ctx, order.id);
    }

    @ResolveField()
    async customer(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.customer) {
            return order.customer;
        }
        if (order.customerId) {
            return this.customerService.findOne(ctx, order.customerId);
        }
    }

    @ResolveField()
    async lines(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.lines) {
            return order.lines;
        }
        const { lines } = await assertFound(this.orderService.findOne(ctx, order.id));
        return lines;
    }

    @ResolveField()
    async shippingLines(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.shippingLines) {
            return order.shippingLines;
        }
        const { shippingLines } = await assertFound(
            this.orderService.findOne(ctx, order.id, ['shippingLines.shippingMethod']),
        );
        return shippingLines;
    }

    @ResolveField()
    async history(
        @Ctx() ctx: RequestContext,
        @Api() apiType: ApiType,
        @Parent() order: Order,
        @Args() args: OrderHistoryArgs,
        @Info() info: GraphQLResolveInfo,
    ) {
        const publicOnly = apiType === 'shop';
        const options: HistoryEntryListOptions = { ...this.idArgumentDecoder.decode(info, args).options };
        if (!options.sort) {
            options.sort = { createdAt: SortOrder.ASC };
        }
        return this.historyService.getHistoryForOrder(ctx, order.id, publicOnly, options);
    }

    @ResolveField()
    pricingProblems(@Parent() order: Order) {
        return order.pricingProblems ?? [];
    }

    @ResolveField()
    async promotions(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        // If the order has been hydrated with the promotions, then we can just return those
        // as long as they have the translations joined.
        if (
            order.promotions &&
            (order.promotions.length === 0 ||
                (order.promotions.length > 0 && order.promotions[0].translations))
        ) {
            return order.promotions.map(p => this.translator.translate(p, ctx));
        }
        return this.orderService.getOrderPromotions(ctx, order.id);
    }
}

@Resolver('Order')
export class OrderAdminEntityResolver {
    constructor(
        private orderService: OrderService,
        private connection: TransactionalConnection,
        private sellerService: SellerService,
        private translator: TranslatorService,
    ) {}

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() order: Order): Promise<Seller | undefined> {
        if (order.sellerId == null) {
            return;
        }
        // The list queries join the Seller when it is selected; fall back if translations weren't joined
        if (order.seller?.translations) {
            return this.translator.translate(order.seller, ctx);
        }
        return this.sellerService.findOne(ctx, order.sellerId);
    }

    @ResolveField()
    async market(@Ctx() ctx: RequestContext, @Parent() order: Order): Promise<Market | null> {
        if (order.market) {
            return order.market;
        }
        if (order.marketId == null) {
            return null;
        }
        const market = await this.connection
            .getRepository(ctx, Market)
            .findOne({ where: { id: order.marketId } });
        return market ?? null;
    }

    @ResolveField()
    async modifications(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.modifications) {
            return order.modifications;
        }
        return this.orderService.getOrderModifications(ctx, order.id);
    }

    @ResolveField()
    async nextStates(@Parent() order: Order) {
        return this.orderService.getNextOrderStates(order);
    }

    @ResolveField()
    async sellerOrders(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        const sellerOrders = await this.orderService.getSellerOrders(ctx, order);
        // Only return seller orders in scopes to which the active user has access.
        return sellerOrders.filter(sellerOrder => this.holdsPermissionsForOrder(ctx, sellerOrder));
    }

    @ResolveField()
    async aggregateOrder(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        const aggregateOrder = await this.orderService.getAggregateOrder(ctx, order);
        // Only return the aggregate order if the active user has permissions on its Store
        return aggregateOrder && this.holdsPermissionsForOrder(ctx, aggregateOrder)
            ? aggregateOrder
            : undefined;
    }

    /**
     * Whether the active user holds any permission covering the Order's Store or Seller.
     * A global role assignment covers every Store and Seller.
     */
    private holdsPermissionsForOrder(ctx: RequestContext, order: Order): boolean {
        const user = ctx.session?.user;
        if (!user) {
            return false;
        }
        return holdsSomePermissionFor(user, {
            storeId: order.storeId ?? undefined,
            sellerId: order.sellerId ?? undefined,
        });
    }
}
