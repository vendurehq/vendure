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
 * `sellerId` of `addItemToOrder`). Each seller Order is then paid in full, as the customer paid for
 * it. The platform fee is kept back from the transfer to the Seller's connected account. It is not
 * a part of the Order: a refund can then return all that the customer paid.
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
            const result = await this.orderService.addPaymentToOrder(ctx, sellerOrder.id, {
                method: paymentMethod.code,
                metadata: {
                    transfer_group: aggregateOrder.code,
                    connectedAccountId: seller.customFields.connectedAccountId,
                    platformFeePercent: this.options.platformFeePercent,
                },
            });
            if (isGraphQlErrorResult(result)) {
                throw new InternalServerError(result.message);
            }
        }
    }
}
