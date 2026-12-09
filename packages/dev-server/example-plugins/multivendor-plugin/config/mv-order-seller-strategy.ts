import {
    Injector,
    InternalServerError,
    isGraphQlErrorResult,
    Order,
    OrderSellerStrategy,
    OrderService,
    PaymentMethod,
    RequestContext,
    Seller,
    splitOrderBySeller,
    SplitOrderContents,
    TransactionalConnection,
} from '@vendure/core';

import { CONNECTED_PAYMENT_METHOD_CODE, MULTIVENDOR_PLUGIN_OPTIONS } from '../constants';
import { MultivendorPluginOptions } from '../types';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomSellerFields {
        connectedAccountId: string;
    }
}

/**
 * Splits the Order by the Seller of each line, which the customer chose when adding it (the
 * `sellerId` of `addItemToOrder`). Each seller Order is then charged the platform fee and paid
 * through the Seller's connected account.
 */
export class MultivendorSellerStrategy implements OrderSellerStrategy {
    private connection: TransactionalConnection;
    private orderService: OrderService;
    private options: MultivendorPluginOptions;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.orderService = injector.get(OrderService);
        this.options = injector.get(MULTIVENDOR_PLUGIN_OPTIONS);
    }

    splitOrder(ctx: RequestContext, order: Order): SplitOrderContents[] {
        // Paid in afterSellerOrdersCreated()
        return splitOrderBySeller(order, 'ArrangingPayment');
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
        for (const sellerOrder of sellerOrders) {
            const seller =
                sellerOrder.sellerId != null
                    ? await this.connection.getRepository(ctx, Seller).findOne({
                          where: { id: sellerOrder.sellerId },
                      })
                    : undefined;
            if (!seller) {
                throw new InternalServerError(`Could not determine the Seller of Order ${sellerOrder.code}`);
            }
            // addSurchargeToOrder prices the seller Order with the fee, in the Store and Market of
            // its aggregate Order, so the fee has its tax lines and the totals include it. A seller
            // Order keeps its line and shipping prices.
            const withFee = await this.orderService.addSurchargeToOrder(ctx, sellerOrder.id, {
                sku: this.options.platformFeeSKU,
                description: 'Platform fee',
                // The OrderSplitter priced the seller Order before this runs
                listPrice: Math.round(sellerOrder.totalWithTax * -(this.options.platformFeePercent / 100)),
                listPriceIncludesTax: true,
            });
            if (isGraphQlErrorResult(withFee)) {
                throw new InternalServerError(withFee.message);
            }
            const result = await this.orderService.addPaymentToOrder(ctx, sellerOrder.id, {
                method: paymentMethod.code,
                metadata: {
                    transfer_group: aggregateOrder.code,
                    connectedAccountId: seller.customFields.connectedAccountId,
                },
            });
            if (isGraphQlErrorResult(result)) {
                throw new InternalServerError(result.message);
            }
        }
    }
}
