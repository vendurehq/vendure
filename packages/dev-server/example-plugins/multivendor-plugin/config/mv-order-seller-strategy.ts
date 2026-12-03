import {
    ChannelAssignmentService,
    ChannelService,
    EntityHydrator,
    ID,
    idsAreEqual,
    Injector,
    InternalServerError,
    isGraphQlErrorResult,
    Order,
    OrderLine,
    OrderSellerStrategy,
    OrderService,
    PaymentMethod,
    PaymentMethodService,
    PaymentService,
    ProductVariant,
    RequestContext,
    RequestContextService,
    SplitOrderContents,
    Surcharge,
    TransactionalConnection,
} from '@vendure/core';

import { CONNECTED_PAYMENT_METHOD_CODE, MULTIVENDOR_PLUGIN_OPTIONS } from '../constants';
import { MultivendorPluginOptions } from '../types';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomSellerFields {
        connectedAccountId: string;
    }
}

export class MultivendorSellerStrategy implements OrderSellerStrategy {
    private entityHydrator: EntityHydrator;
    private channelService: ChannelService;
    private channelAssignmentService: ChannelAssignmentService;
    private paymentService: PaymentService;
    private paymentMethodService: PaymentMethodService;
    private connection: TransactionalConnection;
    private orderService: OrderService;
    private requestContextService: RequestContextService;
    private options: MultivendorPluginOptions;

    init(injector: Injector) {
        this.entityHydrator = injector.get(EntityHydrator);
        this.channelService = injector.get(ChannelService);
        this.channelAssignmentService = injector.get(ChannelAssignmentService);
        this.paymentService = injector.get(PaymentService);
        this.paymentMethodService = injector.get(PaymentMethodService);
        this.connection = injector.get(TransactionalConnection);
        this.orderService = injector.get(OrderService);
        this.requestContextService = injector.get(RequestContextService);
        this.options = injector.get(MULTIVENDOR_PLUGIN_OPTIONS);
    }

    async setOrderLineSellerChannel(ctx: RequestContext, orderLine: OrderLine) {
        const variantChannels =
            (
                await this.channelAssignmentService.getChannelsOfMembers(ctx, ProductVariant, [
                    orderLine.productVariant.id,
                ])
            ).get(String(orderLine.productVariant.id)) ?? [];
        const defaultChannel = await this.channelService.getDefaultChannel();

        // If a ProductVariant is in exactly 2 Channels, then one is the default Channel
        // and the other is the seller's Channel.
        if (variantChannels.length === 2) {
            const sellerChannel = variantChannels.find(c => !idsAreEqual(c.id, defaultChannel.id));
            if (sellerChannel) {
                return sellerChannel;
            }
        }
    }

    async splitOrder(ctx: RequestContext, order: Order): Promise<SplitOrderContents[]> {
        const partialOrders = new Map<ID, SplitOrderContents>();
        for (const line of order.lines) {
            const sellerChannelId = line.sellerChannelId;
            if (sellerChannelId) {
                let partialOrder = partialOrders.get(sellerChannelId);
                if (!partialOrder) {
                    partialOrder = {
                        channelId: sellerChannelId,
                        shippingLines: [],
                        lines: [],
                        state: 'ArrangingPayment',
                    };
                    partialOrders.set(sellerChannelId, partialOrder);
                }
                partialOrder.lines.push(line);
            }
        }

        for (const partialOrder of partialOrders.values()) {
            const shippingLineIds = new Set(partialOrder.lines.map(l => l.shippingLineId));
            partialOrder.shippingLines = order.shippingLines.filter(shippingLine =>
                shippingLineIds.has(shippingLine.id),
            );
        }

        return [...partialOrders.values()];
    }

    async afterSellerOrdersCreated(ctx: RequestContext, aggregateOrder: Order, sellerOrders: Order[]) {
        const paymentMethod = await this.connection.rawConnection.getRepository(PaymentMethod).findOne({
            where: {
                code: CONNECTED_PAYMENT_METHOD_CODE,
            },
        });
        if (!paymentMethod) {
            return;
        }
        const defaultChannel = await this.channelService.getDefaultChannel();
        for (const sellerOrder of sellerOrders) {
            const sellerChannel = sellerOrder.channels.find(c => !idsAreEqual(c.id, defaultChannel.id));
            if (!sellerChannel) {
                throw new InternalServerError(
                    `Could not determine Seller Channel for Order ${sellerOrder.code}`,
                );
            }
            sellerOrder.surcharges = [await this.createPlatformFeeSurcharge(ctx, sellerOrder)];
            // Price adjustments must be applied in the seller Channel's context, otherwise
            // Promotions are resolved from the aggregate Order's Channel and leak into this
            // seller Order. `ctx` is copied so that everything else (including the current
            // transaction, the currency and the language) is carried over. The Channel on
            // `sellerOrder.channels` is a stub carrying only an id, so it is re-fetched here to
            // get the defaultTaxZone needed to calculate the Order.
            const fullSellerChannel = await this.channelService.findOne(ctx, sellerChannel.id);
            if (!fullSellerChannel) {
                throw new InternalServerError(`Could not load Channel ${sellerChannel.id as string}`);
            }
            const sellerCtx = await this.requestContextService.forChannel(ctx, fullSellerChannel, {
                keepCurrencyAndLanguage: true,
            });
            // ShippingLine prices are not recalculated: they were already calculated on the
            // aggregate Order, and ShippingMethod resolution is Channel-scoped, so a method which
            // is not assigned to the seller Channel would be dropped from the seller Order.
            // Shipping Promotions are still re-applied in the seller Channel.
            await this.orderService.applyPriceAdjustments(sellerCtx, sellerOrder, undefined, undefined, {
                recalculateShipping: false,
                recalculateShippingPromotions: true,
            });
            await this.entityHydrator.hydrate(ctx, sellerChannel, { relations: ['seller'] });
            const result = await this.orderService.addPaymentToOrder(ctx, sellerOrder.id, {
                method: paymentMethod.code,
                metadata: {
                    transfer_group: aggregateOrder.code,
                    connectedAccountId: sellerChannel.seller?.customFields.connectedAccountId,
                },
            });
            if (isGraphQlErrorResult(result)) {
                throw new InternalServerError(result.message);
            }
        }
    }

    private async createPlatformFeeSurcharge(ctx: RequestContext, sellerOrder: Order) {
        const platformFee = Math.round(sellerOrder.totalWithTax * -(this.options.platformFeePercent / 100));
        return this.connection.getRepository(ctx, Surcharge).save(
            new Surcharge({
                taxLines: [],
                sku: this.options.platformFeeSKU,
                description: 'Platform fee',
                listPrice: platformFee,
                listPriceIncludesTax: true,
                order: sellerOrder,
            }),
        );
    }
}
