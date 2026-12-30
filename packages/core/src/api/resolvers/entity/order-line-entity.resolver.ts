import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import {
    Asset,
    FulfillmentLine,
    Order,
    OrderLine,
    OrderLineGroup,
    ProductVariant,
    Seller,
} from '../../../entity';
import {
    AssetService,
    FulfillmentService,
    OrderService,
    ProductVariantService,
    StockReservationService,
} from '../../../service';
import { getDryRunLineGroup } from '../../../service/helpers/order-modifier/dry-run-line-groups';
import { toApiNotPurchasableReason } from '../../../service/helpers/utils/not-purchasable-reason';
import { RequestContext } from '../../common/request-context';
import { SellerLoader } from '../../common/seller-loader';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('OrderLine')
export class OrderLineEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private assetService: AssetService,
        private orderService: OrderService,
        private fulfillmentService: FulfillmentService,
        private stockReservationService: StockReservationService,
        private sellerLoader: SellerLoader,
    ) {}

    @ResolveField()
    seller(@Ctx() ctx: RequestContext, @Parent() orderLine: OrderLine): Promise<Seller | undefined> {
        return this.sellerLoader.load(ctx, orderLine.sellerId);
    }

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
    ): Promise<ProductVariant> {
        if (orderLine.productVariant) {
            return orderLine.productVariant;
        }
        return this.productVariantService.getVariantByOrderLineId(ctx, orderLine.id);
    }

    @ResolveField()
    async featuredAsset(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
    ): Promise<Asset | undefined> {
        // In some scenarios (e.g. modifying an order to add a new item), orderLine.featuredAsset is an object
        // with only an `id`. Since the resolver expects the featuredAsset to be a full Asset object, we need to
        // fetch the full Asset object if it's not already populated.
        if (!orderLine.featuredAsset?.preview) {
            return this.assetService.getFeaturedAsset(ctx, orderLine);
        } else {
            return orderLine.featuredAsset;
        }
    }

    @ResolveField()
    async order(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
        @Relations(Order) relations: RelationPaths<Order>,
    ): Promise<Order | undefined> {
        return this.orderService.findOneByOrderLineId(ctx, orderLine.id, relations);
    }

    @ResolveField()
    async group(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
    ): Promise<OrderLineGroup | undefined> {
        const dryRunGroup = getDryRunLineGroup(orderLine);
        if (dryRunGroup !== undefined) {
            return dryRunGroup ?? undefined;
        }
        if (orderLine.group) {
            return orderLine.group;
        }
        return orderLine.groupId == null
            ? undefined
            : this.orderService.getOrderLineGroup(ctx, orderLine.groupId);
    }

    @ResolveField()
    async fulfillmentLines(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
        @Relations(Order) relations: RelationPaths<Order>,
    ): Promise<FulfillmentLine[]> {
        return this.fulfillmentService.getFulfillmentsLinesForOrderLine(ctx, orderLine.id);
    }

    /**
     * The reason of the last check, in the terms of the API: the Shop API gives fewer reasons.
     */
    @ResolveField()
    notPurchasableReason(@Ctx() ctx: RequestContext, @Parent() orderLine: OrderLine) {
        const { notPurchasableReason } = orderLine;
        return notPurchasableReason ? toApiNotPurchasableReason(ctx, notPurchasableReason) : null;
    }

    @ResolveField()
    async stockReservationExpiresAt(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
    ): Promise<Date | null> {
        const reservations = await this.stockReservationService.getActiveReservationsForOrderLine(
            ctx,
            orderLine.id,
        );
        return reservations.length
            ? new Date(Math.min(...reservations.map(r => r.expiresAt.getTime())))
            : null;
    }

    @ResolveField()
    async stockReservedQuantity(
        @Ctx() ctx: RequestContext,
        @Parent() orderLine: OrderLine,
    ): Promise<number | null> {
        const reservations = await this.stockReservationService.getActiveReservationsForOrderLine(
            ctx,
            orderLine.id,
        );
        return reservations.length ? Math.min(...reservations.map(r => r.quantity)) : null;
    }
}
