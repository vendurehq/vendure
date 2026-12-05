import { Injectable } from '@nestjs/common';
import { OrderType } from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { ConfigService } from '../../../config/config.service';
import { OrderLinePriceResult } from '../../../config/order/order-pricing-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ChannelService } from '../../services/channel.service';
import { MarketService } from '../../services/market.service';
import { OrderService } from '../../services/order.service';
import { readStoredLinePriceResult } from '../order-pricing/order-cancellation';
import { RequestContextService } from '../request-context/request-context.service';

@Injectable()
export class OrderSplitter {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private channelService: ChannelService,
        private orderService: OrderService,
        private requestContextService: RequestContextService,
        private marketService: MarketService,
    ) {}

    async createSellerOrders(ctx: RequestContext, order: Order): Promise<Order[]> {
        const { orderSellerStrategy } = this.configService.orderOptions;
        const partialOrders = await orderSellerStrategy.splitOrder?.(ctx, order);
        if (!partialOrders || partialOrders.length === 0) {
            // No split is needed
            return [];
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);

        order.type = OrderType.Aggregate;
        const sellerOrders: Order[] = [];
        for (const partialOrder of partialOrders) {
            const lines: OrderLine[] = [];
            // The lines as they were paid on the aggregate Order, with the ids of their copies
            const previousLines: OrderLinePriceResult[] = [];
            for (const line of partialOrder.lines) {
                const copy = await this.duplicateOrderLine(ctx, line);
                lines.push(copy);
                previousLines.push({ ...readStoredLinePriceResult(line), orderLineId: copy.id });
            }
            const shippingLines: ShippingLine[] = [];
            for (const shippingLine of partialOrder.shippingLines) {
                const newShippingLine = await this.duplicateShippingLine(ctx, shippingLine);
                for (const line of lines) {
                    if (shippingLine.id === line.shippingLineId) {
                        line.shippingLineId = newShippingLine.id;
                        await this.connection.getRepository(ctx, OrderLine).save(line);
                    }
                }
                shippingLines.push(newShippingLine);
            }
            // The seller Order belongs to the seller's Store, and keeps the customer's currency in a
            // Market of that Store
            // TODO(v4-channels P11-2): the seller Channel's Store has its id.
            const sellerMarket = await this.marketService.findOrCreateForCurrency(
                ctx,
                partialOrder.channelId,
                order.currencyCode,
            );
            const sellerCtx = await this.createSellerChannelContext(ctx, partialOrder.channelId);
            const sellerOrder = await this.connection.getRepository(ctx, Order).save(
                new Order({
                    type: OrderType.Seller,
                    storeId: sellerMarket.storeId,
                    marketId: sellerMarket.id,
                    salesChannelId: sellerCtx.salesChannel?.id ?? null,
                    aggregateOrderId: order.id,
                    code: await this.configService.orderOptions.orderCodeStrategy.generate(ctx),
                    active: false,
                    orderPlacedAt: new Date(),
                    customer: order.customer,
                    channels:
                        partialOrder.channelId === defaultChannel.id
                            ? [defaultChannel]
                            : [new Channel({ id: partialOrder.channelId }), defaultChannel],
                    state: partialOrder.state,
                    lines,
                    surcharges: [],
                    shippingLines,
                    couponCodes: order.couponCodes,
                    modifications: [],
                    shippingAddress: order.shippingAddress,
                    billingAddress: order.billingAddress,
                    subTotal: 0,
                    subTotalWithTax: 0,
                    currencyCode: order.currencyCode,
                }),
            );

            await this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder()
                .relation('sellerOrders')
                .of(order)
                .add(sellerOrder);
            // OrderService prices a seller Order as a split run: see its `priceAndSave()`.
            await this.orderService.repriceOrder(sellerCtx, sellerOrder, {
                reason: 'split',
                previous: { lines: previousLines },
            });
            sellerOrders.push(sellerOrder);
        }
        await orderSellerStrategy.afterSellerOrdersCreated?.(ctx, order, sellerOrders);
        return order.sellerOrders;
    }

    /**
     * A seller Order belongs to the seller's Channel, so price adjustments must be applied in a
     * RequestContext scoped to that Channel. Otherwise Promotions are resolved from the aggregate
     * Order's Channel and leak into seller Orders belonging to other Channels.
     *
     * The context is copied rather than constructed from scratch so that everything else is
     * carried over: the session (which the built-in Promotion conditions do not read, but
     * plugin-supplied conditions and strategies may), the currencyCode (so that a seller Channel
     * with a different default currency does not cause the seller Order to be re-priced into that
     * currency), the languageCode (the seller Order is a copy of the customer's Order, so it keeps
     * the language the customer ordered in rather than the seller Channel's default), and the
     * transaction manager (so that the price adjustments are saved inside the same transaction).
     */
    private async createSellerChannelContext(ctx: RequestContext, channelId: ID): Promise<RequestContext> {
        const sellerChannel = await this.channelService.findOne(ctx, channelId);
        if (!sellerChannel) {
            throw new InternalServerError(`Could not load Channel ${channelId as string}`);
        }
        return this.requestContextService.forChannel(ctx, sellerChannel, { keepCurrencyAndLanguage: true });
    }

    private async duplicateOrderLine(ctx: RequestContext, line: OrderLine): Promise<OrderLine> {
        const newLine = await this.connection.getRepository(ctx, OrderLine).save(
            new OrderLine({
                ...pick(line, [
                    'quantity',
                    'productVariant',
                    'productVariantId',
                    'taxCategory',
                    'taxCategoryId',
                    'featuredAsset',
                    'shippingLine',
                    'shippingLineId',
                    'customFields',
                    'sellerChannel',
                    'sellerChannelId',
                    'initialListPrice',
                    'quotedLinePrice',
                    'quotedQuantity',
                    'appliedPriceList',
                    'listPrice',
                    'listPriceIncludesTax',
                    'adjustments',
                    'taxLines',
                    'orderPlacedQuantity',
                ]),
            }),
        );
        return newLine;
    }

    private async duplicateShippingLine(
        ctx: RequestContext,
        shippingLine: ShippingLine,
    ): Promise<ShippingLine> {
        return await this.connection.getRepository(ctx, ShippingLine).save(
            new ShippingLine({
                ...pick(shippingLine, [
                    'shippingMethodId',
                    'order',
                    'listPrice',
                    'listPriceIncludesTax',
                    'adjustments',
                    'taxLines',
                    'shippingOptionCode',
                    'shippingOptionName',
                ]),
            }),
        );
    }
}
