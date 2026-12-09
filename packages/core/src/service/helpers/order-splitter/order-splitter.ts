import { Injectable } from '@nestjs/common';
import { OrderType } from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { lineQuoteOf } from '../../../common/order-pricing/price-arithmetic';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { OrderLinePriceResult } from '../../../config/order/order-pricing-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { ChannelService } from '../../services/channel.service';
import { OrderService } from '../../services/order.service';
import { readStoredLinePriceResult } from '../order-pricing/order-cancellation';

@Injectable()
export class OrderSplitter {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private channelService: ChannelService,
        private orderService: OrderService,
    ) {}

    /**
     * Splits the Order into seller Orders with its `OrderSellerStrategy`, and returns the seller
     * Orders it created.
     */
    async createSellerOrders(ctx: RequestContext, order: Order): Promise<Order[]> {
        const { orderSellerStrategy } = this.configService.orderOptions;
        const partialOrders = await orderSellerStrategy.splitOrder?.(ctx, order);
        if (!partialOrders || partialOrders.length === 0) {
            // No split is needed
            return [];
        }
        // The seller Orders are in the Channels of the aggregate Order, which include its Store's
        const aggregateChannels = await this.getChannelsOfOrder(ctx, order);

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
            // The seller Order belongs to the Store, Market and SalesChannel of the aggregate Order,
            // where the customer bought, and records its Seller
            const sellerOrder = await this.connection.getRepository(ctx, Order).save(
                new Order({
                    type: OrderType.Seller,
                    storeId: order.storeId ?? null,
                    marketId: order.marketId ?? null,
                    salesChannelId: order.salesChannelId ?? null,
                    sellerId: partialOrder.sellerId,
                    aggregateOrderId: order.id,
                    code: await this.configService.orderOptions.orderCodeStrategy.generate(ctx),
                    active: false,
                    orderPlacedAt: new Date(),
                    customer: order.customer,
                    channels: await this.getSellerOrderChannels(
                        ctx,
                        aggregateChannels,
                        partialOrder.sellerId,
                    ),
                    state: partialOrder.state,
                    lines,
                    surcharges: [],
                    shippingLines,
                    // The aggregate Order holds the coupon codes and their Promotions; the seller
                    // Order keeps only their discounts on its lines
                    couponCodes: [],
                    modifications: [],
                    shippingAddress: order.shippingAddress,
                    billingAddress: order.billingAddress,
                    subTotal: 0,
                    subTotalWithTax: 0,
                    currencyCode: order.currencyCode,
                }),
            );

            await this.duplicateOrderLineGroups(ctx, sellerOrder, partialOrder.lines, lines);
            await this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder()
                .relation('sellerOrders')
                .of(order)
                .add(sellerOrder);
            // OrderService prices a seller Order as a split run, in the Store and Market of the
            // Order, with the discounts copied from the aggregate Order: see its `priceAndSave()`.
            await this.orderService.repriceOrder(ctx, sellerOrder, {
                reason: 'split',
                previous: { lines: previousLines },
            });
            sellerOrders.push(sellerOrder);
        }
        await orderSellerStrategy.afterSellerOrdersCreated?.(ctx, order, sellerOrders);
        return sellerOrders;
    }

    private async getChannelsOfOrder(ctx: RequestContext, order: Order): Promise<Channel[]> {
        const loaded = await this.connection.getRepository(ctx, Order).findOne({
            where: { id: order.id },
            relations: { channels: true },
            loadEagerRelations: false,
        });
        return loaded?.channels ?? [await this.channelService.getDefaultChannel(ctx)];
    }

    /**
     * The Channels of a seller Order: those of its aggregate Order, and the Channels of its Seller.
     */
    private async getSellerOrderChannels(
        ctx: RequestContext,
        aggregateChannels: Channel[],
        sellerId: ID,
    ): Promise<Channel[]> {
        // A Seller context reads the seller Order by its sellerId. Joining it to the Seller's Channels
        // is for the Store admins of those Channels, as the multivendor example plugin makes its
        // seller admins.
        // TODO(v4-channels P6-7): drop the Seller's Channels once multivendor seller admins are Seller-scoped
        const sellerChannels = await this.connection.getRepository(ctx, Channel).find({
            where: { sellerId },
            select: { id: true },
            loadEagerRelations: false,
        });
        const channels = [...aggregateChannels];
        for (const channel of sellerChannels) {
            if (!channels.some(c => idsAreEqual(c.id, channel.id))) {
                channels.push(channel);
            }
        }
        return channels;
    }

    /**
     * Gives the seller Order a copy of each {@link OrderLineGroup} of the lines it copies, and puts
     * each copy of a line in the copy of its group. `copies` are in the order of `lines`.
     */
    private async duplicateOrderLineGroups(
        ctx: RequestContext,
        sellerOrder: Order,
        lines: OrderLine[],
        copies: OrderLine[],
    ) {
        const groupIds = unique(lines.filter(line => line.groupId != null).map(line => String(line.groupId)));
        for (const groupId of groupIds) {
            const group = await this.connection
                .getRepository(ctx, OrderLineGroup)
                .findOneOrFail({ where: { id: groupId } });
            const groupCopy = await this.connection.getRepository(ctx, OrderLineGroup).save(
                new OrderLineGroup({
                    ...pick(group, [
                        'productVariantId',
                        'sellerId',
                        'quantity',
                        'name',
                        'sku',
                        'featuredAssetId',
                    ]),
                    orderId: sellerOrder.id,
                }),
            );
            const lineCopies = copies.filter((_, i) => idsAreEqual(lines[i].groupId as ID, groupId));
            for (const copy of lineCopies) {
                copy.groupId = groupCopy.id;
            }
            await this.connection
                .getRepository(ctx, OrderLine)
                .update({ id: In(lineCopies.map(copy => copy.id)) }, { groupId: groupCopy.id });
        }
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
                    'sellerId',
                    'initialListPrice',
                    'appliedPriceList',
                    'listPrice',
                    'listPriceIncludesTax',
                    'adjustments',
                    'taxLines',
                    'orderPlacedQuantity',
                    'groupQuantity',
                ]),
            }),
        );
        // The seller line is priced like the line it copies, which may have a quote.
        return Object.assign(newLine, lineQuoteOf(line));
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
