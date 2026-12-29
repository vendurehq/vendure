import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import {
    HistoryEntryListOptions,
    OrderHistoryArgs,
    Permission,
    SortOrder,
} from '@vendure/common/lib/generated-types';
import { GraphQLResolveInfo } from 'graphql';

import { assertFound, idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { createGuestCustomer } from '../../../service/helpers/guest-customer/guest-customer';
import { getDryRunLineGroups } from '../../../service/helpers/order-modifier/dry-run-line-groups';
import { CustomerService, TranslatorService } from '../../../service/index';
import { HistoryService } from '../../../service/services/history.service';
import { OrderService } from '../../../service/services/order.service';
import { SellerService } from '../../../service/services/seller.service';
import { StoreService } from '../../../service/services/store.service';
import { ApiType } from '../../common/get-api-type';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

import { assertCanReadSalesChannelsOfStore } from './store-entity.resolver';

@Resolver('Order')
export class OrderEntityResolver {
    constructor(
        private orderService: OrderService,
        private customerService: CustomerService,
        private historyService: HistoryService,
        private translator: TranslatorService,
        private idArgumentDecoder: IdArgumentDecoder,
        private storeService: StoreService,
        private configService: ConfigService,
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
        return getDryRunLineGroups(order) ?? this.orderService.getOrderLineGroups(ctx, order.id);
    }

    @ResolveField()
    async surcharges(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (order.surcharges) {
            return order.surcharges;
        }
        return this.orderService.getOrderSurcharges(ctx, order.id);
    }

    @ResolveField()
    async customer(@Ctx() ctx: RequestContext, @Api() apiType: ApiType, @Parent() order: Order) {
        if (apiType === 'shop') {
            const details = order.guestCustomerDetails;
            if (details && !(await this.isOrderOfActiveUser(ctx, order))) {
                return createGuestCustomer(order, details, this.configService.customFields.Customer);
            }
            if (!details && !ctx.activeUserId) {
                return null;
            }
        }
        if (order.customer) {
            return order.customer;
        }
        if (order.customerId) {
            return this.customerService.findOne(ctx, order.customerId);
        }
    }

    private async isOrderOfActiveUser(ctx: RequestContext, order: Order): Promise<boolean> {
        const customerId = order.customer?.id ?? order.customerId;
        if (!ctx.activeUserId || !customerId) {
            return false;
        }
        const customer = order.customer?.user
            ? order.customer
            : await this.customerService.findOne(ctx, customerId, ['user']);
        return idsAreEqual(ctx.activeUserId, customer?.user?.id);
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

    @ResolveField()
    async market(@Ctx() ctx: RequestContext, @Parent() order: Order): Promise<Market | null> {
        if (order.market) {
            return order.market;
        }
        if (order.marketId == null || order.storeId == null) {
            return null;
        }
        // Cached per process, so a list of Orders does not query them one by one
        const markets = await this.storeService.getStoreMarkets(ctx, order.storeId);
        return markets.find(market => idsAreEqual(market.id, order.marketId)) ?? null;
    }
}

@Resolver('Order')
export class OrderAdminEntityResolver {
    constructor(
        private orderService: OrderService,
        private storeService: StoreService,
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
    async store(@Ctx() ctx: RequestContext, @Parent() order: Order): Promise<Store | undefined> {
        if (order.storeId == null) {
            return undefined;
        }
        return (await this.storeService.getStoreScope(ctx, order.storeId)).store;
    }

    /**
     * The permission is checked in the Store of the Order, since a SalesChannel carries its token.
     */
    @ResolveField()
    async salesChannel(
        @Ctx() ctx: RequestContext,
        @Parent() order: Order,
    ): Promise<SalesChannel | undefined> {
        if (order.salesChannelId == null || order.storeId == null) {
            return undefined;
        }
        assertCanReadSalesChannelsOfStore(ctx, order.storeId);
        const salesChannels = await this.storeService.getStoreSalesChannels(ctx, order.storeId);
        return salesChannels.find(salesChannel => idsAreEqual(salesChannel.id, order.salesChannelId));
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
        // only, with ReadOrder for that Seller, and any other context those of a Store or Seller
        // where the user holds ReadOrder
        if (ctx.isSellerContext) {
            if (!ctx.userHasPermissions([Permission.ReadOrder], { kind: 'seller', sellerId: ctx.sellerId })) {
                return [];
            }
            return sellerOrders.filter(
                sellerOrder =>
                    sellerOrder.sellerId != null && idsAreEqual(sellerOrder.sellerId, ctx.sellerId),
            );
        }
        return sellerOrders.filter(sellerOrder => this.canReadOrder(ctx, sellerOrder));
    }

    @ResolveField()
    async aggregateOrder(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        // The aggregate Order holds the lines of every Seller, so a Seller context never reads it.
        // getAggregateOrder() also returns nothing there.
        if (ctx.isSellerContext) {
            return undefined;
        }
        const aggregateOrder = await this.orderService.getAggregateOrder(ctx, order);
        return aggregateOrder && this.canReadOrder(ctx, aggregateOrder) ? aggregateOrder : undefined;
    }

    /**
     * Whether the active user holds ReadOrder in the Order's Store, or for the Seller of a seller
     * Order. Any other permission there does not let the user read the Order.
     */
    private canReadOrder(ctx: RequestContext, order: Order): boolean {
        return (
            (order.storeId != null &&
                ctx.userHasPermissions([Permission.ReadOrder], { kind: 'store', storeId: order.storeId })) ||
            (order.sellerId != null &&
                ctx.userHasPermissions([Permission.ReadOrder], { kind: 'seller', sellerId: order.sellerId }))
        );
    }
}
