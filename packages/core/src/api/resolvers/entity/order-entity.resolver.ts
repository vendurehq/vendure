import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import {
    HistoryEntryListOptions,
    OrderHistoryArgs,
    Permission,
    SortOrder,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { holdsSomePermissionFor } from '../../../common/permission-coverage';
import { assertFound, idsAreEqual } from '../../../common/utils';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { CustomerService, TranslatorService } from '../../../service/index';
import { ChannelService } from '../../../service/services/channel.service';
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
        private channelService: ChannelService,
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
        return this.sellerService.findOne(ctx, order.sellerId, { includeListedStores: true });
    }

    @ResolveField()
    async market(@Ctx() ctx: RequestContext, @Parent() order: Order): Promise<Market | null> {
        if (order.market) {
            return order.market;
        }
        if (order.marketId == null || order.storeId == null) {
            return null;
        }
        const markets = await this.channelService.getStoreMarkets(ctx, order.storeId);
        return markets.find(market => idsAreEqual(market.id, order.marketId)) ?? null;
    }

    @ResolveField()
    async channels(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        const channels = order.channels ?? (await this.orderService.getOrderChannels(ctx, order));
        return channels.filter(channel => this.holdsPermissionsInChannel(ctx, channel.id));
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
        // Only the seller Orders the active user may read: a Seller context reads its own Seller's
        // only, with ReadOrder for that Seller, and any other context those in a Channel where the
        // user holds ReadOrder
        if (ctx.isSellerContext) {
            if (!ctx.userHasPermissions([Permission.ReadOrder], { sellerId: ctx.sellerId })) {
                return [];
            }
            return sellerOrders.filter(
                sellerOrder =>
                    sellerOrder.sellerId != null && idsAreEqual(sellerOrder.sellerId, ctx.sellerId),
            );
        }
        return sellerOrders.filter(sellerOrder => this.canReadOrdersInAnyChannel(ctx, sellerOrder));
    }

    @ResolveField()
    async aggregateOrder(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        // The aggregate Order holds the lines of every Seller, so a Seller context never reads it.
        // getAggregateOrder() also returns nothing there.
        if (ctx.isSellerContext) {
            return undefined;
        }
        const aggregateOrder = await this.orderService.getAggregateOrder(ctx, order);
        return aggregateOrder && this.canReadOrdersInAnyChannel(ctx, aggregateOrder)
            ? aggregateOrder
            : undefined;
    }

    /**
     * Whether the active user holds ReadOrder in the Store of one of the Order's Channels, which
     * has the Channel's id. Any other permission there does not let the user read the Order.
     */
    private canReadOrdersInAnyChannel(ctx: RequestContext, order: Order): boolean {
        // TODO(v4-channels P6-3): an Order's Channels stand for its Store and its Seller; check the Order's Store and Seller instead.
        return order.channels.some(channel =>
            ctx.userHasPermissions([Permission.ReadOrder], { storeId: channel.id }),
        );
    }

    /**
     * Whether the active user holds any permission in the Store of the Channel, which has the
     * Channel's id. A global role assignment covers every Store.
     */
    private holdsPermissionsInChannel(ctx: RequestContext, channelId: ID): boolean {
        // TODO(v4-channels P6-3): an Order's Channels stand for its Store and its Seller; check the Order's Store and Seller instead.
        const user = ctx.session?.user;
        return !!user && holdsSomePermissionFor(user, { storeId: channelId });
    }
}
