import { HistoryEntryType, OrderLineInput, OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { UnpurchasableOrderLinesError } from '../../common/error/errors';
import { idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { OrderModification } from '../../entity/order-modification/order-modification.entity';
import { Order } from '../../entity/order/order.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Allocation } from '../../entity/stock-movement/allocation.entity';
import { OrderPlacedEvent } from '../../event-bus/events/order-placed-event';
import { OrderState } from '../../service/helpers/order-state-machine/order-state';
import { findFulfilledOrderState } from '../../service/helpers/utils/find-fulfilled-order-state';
import {
    orderItemsAreDelivered,
    orderItemsArePartiallyDelivered,
    orderItemsArePartiallyShipped,
    orderItemsAreShipped,
    orderLinesAreAllCancelled,
    orderTotalIsCovered,
    totalCoveredByPayments,
} from '../../service/helpers/utils/order-utils';
import {
    FULFILLED_ORDER_STATES,
    findSellerOrdersOfLines,
} from '../../service/helpers/utils/seller-order-parts';

import { OrderProcess } from './order-process';

declare module '../../service/helpers/order-state-machine/order-state' {
    interface OrderStates {
        ArrangingPayment: never;
        PaymentAuthorized: never;
        PaymentSettled: never;
        PartiallyShipped: never;
        Shipped: never;
        PartiallyDelivered: never;
        Delivered: never;
        Modifying: never;
        ArrangingAdditionalPayment: never;
    }
}

/**
 * @description
 * Options which can be passed to the {@link configureDefaultOrderProcess} function
 * to configure an instance of the default {@link OrderProcess}. By default, all
 * options are set to `true`.
 *
 * @docsCategory Orders
 * @docsPage OrderProcess
 * @since 2.0.0
 */
export interface DefaultOrderProcessOptions {
    /**
     * @description
     * Prevents an Order from transitioning out of the `Modifying` state if
     * the Order price has changed and there is no Payment or Refund associated
     * with the Modification.
     *
     * @default true
     */
    checkModificationPayments?: boolean;
    /**
     * @description
     * Prevents an Order from transitioning out of the `ArrangingAdditionalPayment` state (except
     * to `Cancelled`) if the Order's Payments do not cover the full amount of `totalWithTax`.
     *
     * @default true
     */
    checkAdditionalPaymentsAmount?: boolean;
    /**
     * @description
     * Prevents the transition from `AddingItems` to any other state (apart from `Cancelled`) if
     * and of the ProductVariants no longer exists due to deletion.
     *
     * @default true
     */
    checkAllVariantsExist?: boolean;
    /**
     * @description
     * Prevents transition to the `ArrangingPayment` state if the active Order has no lines.
     *
     * @default true
     */
    arrangingPaymentRequiresContents?: boolean;
    /**
     * @description
     * Prevents transition to the `ArrangingPayment` state if the active Order has no customer
     * associated with it.
     *
     * @default true
     */
    arrangingPaymentRequiresCustomer?: boolean;
    /**
     * @description
     * Prevents transition to the `ArrangingPayment` state if the active Order has no shipping
     * method set, if none of its shipping methods ships the lines of one of its Sellers or the shop's
     * own lines next to those of a Seller, or if the `checkout` pricing run reports a problem for one of its ShippingLines,
     * such as a ShippingMethod that is no longer eligible: see {@link OrderPricingReason}. With an
     * {@link OrderPricingStrategy} that doesn't set `reportsShippingProblems`, the eligibility of the
     * chosen ShippingMethods is also checked directly.
     *
     * @default true
     */
    arrangingPaymentRequiresShipping?: boolean;
    /**
     * @description
     * Prevents transition to the `ArrangingPayment` state if there is insufficient saleable
     * stock to cover the contents of the Order.
     *
     * @default true
     */
    arrangingPaymentRequiresStock?: boolean;
    /**
     * @description
     * Prevents the transition from `AddingItems` to `ArrangingPayment` while a line of the Order
     * can't be bought, as `OrderService.checkOrderLines()` finds. Each such line records why in its
     * `notPurchasableReason`, and `OrderService.transitionToState()` returns an
     * `OrderLinesNotPurchasableError` listing them. A line with no saleable stock (`OUT_OF_STOCK`)
     * blocks only while `arrangingPaymentRequiresStock` is on.
     *
     * @default true
     * @since 4.0.0
     */
    arrangingPaymentRequiresPurchasableLines?: boolean;
    /**
     * @description
     * Prevents transition to the `ArrangingPayment` state while the Order's `pricingStatus` is
     * `estimate`, for example while an external price service is unavailable, or while the Order
     * has a pricing problem that makes its prices an estimate. The prices are checked after the
     * Order is priced for payment.
     *
     * @default true
     * @since 4.0.0
     */
    arrangingPaymentRequiresFinalPrices?: boolean;
    /**
     * @description
     * Prevents transition to the `PaymentAuthorized` or `PaymentSettled` states if the order
     * `totalWithTax` amount is not covered by Payment(s) in the corresponding states.
     *
     * @default true
     */
    checkPaymentsCoverTotal?: boolean;
    /**
     * @description
     * Prevents transition to the `Cancelled` state unless all OrderItems are already
     * cancelled.
     *
     * @default true
     */
    checkAllItemsBeforeCancel?: boolean;
    /**
     * @description
     * Prevents transition to the `Shipped`, `PartiallyShipped`, `Delivered` & `PartiallyDelivered` states unless
     * there are corresponding Fulfillments in the correct states to allow this. E.g. `Shipped` only if all items in
     * the Order are part of a Fulfillment which itself is in the `Shipped` state.
     *
     * For an `OrderType.Aggregate` Order, the states of its seller Orders are checked together with the
     * Fulfillments of the lines that the shop sells itself, unless `syncAggregateOrder` is `false`.
     *
     * @default true
     */
    checkFulfillmentStates?: boolean;
    /**
     * @description
     * If set to `true`, an aggregate Order follows its seller Orders: when they are shipped or
     * delivered, it moves to `PartiallyShipped`, `Shipped`, `PartiallyDelivered` or `Delivered`. The
     * lines that the shop sells itself count too, and a cancelled seller Order does not.
     *
     * @since 4.0.0
     * @default true
     */
    syncAggregateOrder?: boolean;
    /**
     * @description
     * If set to `true`, cancelling an aggregate Order also cancels its seller Orders. It is refused
     * when a part of a seller Order is already shipped: the other seller Orders can then be
     * cancelled one by one.
     *
     * @since 4.0.0
     * @default true
     */
    cancelSellerOrders?: boolean;
}

/**
 * True if the Order has lines of a Seller, and the lines of one Seller, or the shop's own, have no
 * ShippingLine. Each Seller ships its own lines, so the customer pays for the shipping of each. One
 * line with a ShippingLine is enough, as a ShippingLineAssignmentStrategy may leave out a line which
 * is not shipped, such as a digital product.
 */
function hasSellerWithoutShipping(order: Order): boolean {
    const lines = order.lines.filter(line => line.quantity > 0);
    if (lines.every(line => line.sellerId == null)) {
        return false;
    }
    const sellerOf = (line: OrderLine) => String(line.sellerId ?? '');
    const withShipping = new Set(lines.filter(line => line.shippingLineId != null).map(sellerOf));
    return lines.some(line => !withShipping.has(sellerOf(line)));
}

/**
 * @description
 * Used to configure a customized instance of the default {@link OrderProcess} that ships with Vendure.
 * Using this function allows you to turn off certain checks and constraints that are enabled by default.
 *
 * ```ts
 * import { configureDefaultOrderProcess, VendureConfig } from '\@vendure/core';
 *
 * const myCustomOrderProcess = configureDefaultOrderProcess({
 *   // Disable the constraint that requires
 *   // Orders to have a shipping method assigned
 *   // before payment.
 *   arrangingPaymentRequiresShipping: false,
 * });
 *
 * export const config: VendureConfig = {
 *   orderOptions: {
 *     process: [myCustomOrderProcess],
 *   },
 * };
 * ```
 * The {@link DefaultOrderProcessOptions} type defines all available options. If you require even
 * more customization, you can create your own implementation of the {@link OrderProcess} interface.
 *
 *
 * @docsCategory Orders
 * @docsPage OrderProcess
 * @since 2.0.0
 */
export function configureDefaultOrderProcess(options: DefaultOrderProcessOptions) {
    let connection: TransactionalConnection;
    let productVariantService: import('../../service/index').ProductVariantService;
    let configService: import('../config.service').ConfigService;
    let eventBus: import('../../event-bus/index').EventBus;
    let stockMovementService: import('../../service/index').StockMovementService;
    let stockLevelService: import('../../service/index').StockLevelService;
    let requestContextService: import('../../service/helpers/request-context/request-context.service').RequestContextService;
    let historyService: import('../../service/index').HistoryService;
    let orderSplitter: import('../../service/index').OrderSplitter;
    let orderService: import('../../service/index').OrderService;

    /**
     * A strategy with `reportsShippingProblems` reports an ineligible method or a withdrawn option
     * as a pricing problem of the `checkout` run. Another strategy may not, so for one the
     * eligibility is checked here: a chosen method that is no longer eligible, or a chosen option
     * that is no longer offered. When this check and the strategy disagree, the check wins: the
     * move is refused even if the strategy reported no problem.
     */
    async function hasIneligibleShippingLine(ctx: RequestContext, order: Order): Promise<boolean> {
        const { orderPricingStrategy } = configService.orderOptions;
        const lines = (order.shippingLines ?? []).filter(line => line.shippingMethodId != null);
        if (orderPricingStrategy.reportsShippingProblems === true || !lines.length) {
            return false;
        }
        const eligibleMethods = await orderService.getEligibleShippingMethods(ctx, order.id);
        return lines.some(line => {
            const method = eligibleMethods.find(m => idsAreEqual(m.id, line.shippingMethodId));
            return (
                !method ||
                (line.shippingOptionCode != null &&
                    !method.options.some(option => option.code === line.shippingOptionCode))
            );
        });
    }

    const orderProcess: OrderProcess<OrderState> = {
        transitions: {
            Created: {
                to: ['AddingItems', 'Draft'],
            },
            Draft: {
                to: ['Cancelled', 'ArrangingPayment'],
            },
            AddingItems: {
                to: ['ArrangingPayment', 'Cancelled'],
            },
            ArrangingPayment: {
                to: ['PaymentAuthorized', 'PaymentSettled', 'AddingItems', 'Cancelled'],
            },
            PaymentAuthorized: {
                to: ['PaymentSettled', 'Cancelled', 'Modifying', 'ArrangingAdditionalPayment'],
            },
            PaymentSettled: {
                to: [
                    'PartiallyDelivered',
                    'Delivered',
                    'PartiallyShipped',
                    'Shipped',
                    'Cancelled',
                    'Modifying',
                    'ArrangingAdditionalPayment',
                ],
            },
            PartiallyShipped: {
                to: ['Shipped', 'PartiallyDelivered', 'Cancelled', 'Modifying'],
            },
            Shipped: {
                to: ['PartiallyDelivered', 'Delivered', 'Cancelled', 'Modifying'],
            },
            PartiallyDelivered: {
                to: ['Delivered', 'Cancelled', 'Modifying'],
            },
            Delivered: {
                to: ['Cancelled'],
            },
            Modifying: {
                to: [
                    'PaymentAuthorized',
                    'PaymentSettled',
                    'PartiallyShipped',
                    'Shipped',
                    'PartiallyDelivered',
                    'ArrangingAdditionalPayment',
                ],
            },
            ArrangingAdditionalPayment: {
                to: [
                    'PaymentAuthorized',
                    'PaymentSettled',
                    'PartiallyShipped',
                    'Shipped',
                    'PartiallyDelivered',
                    'Cancelled',
                ],
            },
            Cancelled: {
                to: [],
            },
        },
        async init(injector) {
            // Lazily import these services to avoid a circular dependency error
            // due to this being used as part of the DefaultConfig
            const ConfigService = await import('../config.service.js').then(m => m.ConfigService);
            const EventBus = await import('../../event-bus/index.js').then(m => m.EventBus);
            const StockMovementService = await import('../../service/index.js').then(
                m => m.StockMovementService,
            );
            const StockLevelService = await import('../../service/index.js').then(m => m.StockLevelService);
            const HistoryService = await import('../../service/index.js').then(m => m.HistoryService);
            const OrderSplitter = await import('../../service/index.js').then(m => m.OrderSplitter);
            const ProductVariantService = await import('../../service/index.js').then(
                m => m.ProductVariantService,
            );
            const OrderService = await import('../../service/index.js').then(m => m.OrderService);
            const RequestContextService = await import('../../service/index.js').then(
                m => m.RequestContextService,
            );
            connection = injector.get(TransactionalConnection);
            productVariantService = injector.get(ProductVariantService);
            configService = injector.get(ConfigService);
            eventBus = injector.get(EventBus);
            stockMovementService = injector.get(StockMovementService);
            stockLevelService = injector.get(StockLevelService);
            requestContextService = injector.get(RequestContextService);
            historyService = injector.get(HistoryService);
            orderSplitter = injector.get(OrderSplitter);
            orderService = injector.get(OrderService);
        },

        async onTransitionStart(fromState, toState, { ctx, order }) {
            if (options.checkModificationPayments !== false && fromState === 'Modifying') {
                const modifications = await connection
                    .getRepository(ctx, OrderModification)
                    .find({ where: { order: { id: order.id } }, relations: { refund: true, payment: true } });
                if (toState === 'ArrangingAdditionalPayment') {
                    if (
                        0 < modifications.length &&
                        modifications.every(modification => modification.isSettled)
                    ) {
                        return 'message.cannot-transition-no-additional-payments-needed';
                    }
                } else {
                    if (modifications.some(modification => !modification.isSettled)) {
                        return 'message.cannot-transition-without-modification-payment';
                    }
                }
            }
            if (
                options.checkAdditionalPaymentsAmount !== false &&
                fromState === 'ArrangingAdditionalPayment' &&
                toState !== 'Cancelled'
            ) {
                const existingPayments = await connection.getRepository(ctx, Payment).find({
                    relations: { refunds: true },
                    where: {
                        order: { id: order.id },
                    },
                });
                order.payments = existingPayments;
                const deficit = order.totalWithTax - totalCoveredByPayments(order);
                if (0 < deficit) {
                    return 'message.cannot-transition-from-arranging-additional-payment';
                }
            }
            if (
                options.checkAllVariantsExist !== false &&
                fromState === 'AddingItems' &&
                toState !== 'Cancelled' &&
                order.lines.length > 0
            ) {
                const variantIds = unique(order.lines.map(l => l.productVariant.id));
                const qb = connection
                    .getRepository(ctx, ProductVariant)
                    .createQueryBuilder('variant')
                    .leftJoin('variant.product', 'product')
                    .where('variant.deletedAt IS NULL')
                    .andWhere('product.deletedAt IS NULL')
                    .andWhere('variant.id IN (:...variantIds)', { variantIds });
                const availableVariants = await qb.getMany();
                if (availableVariants.length !== variantIds.length) {
                    return 'message.cannot-transition-order-contains-products-which-are-unavailable';
                }
            }
            if (toState === 'ArrangingPayment') {
                if (options.arrangingPaymentRequiresContents !== false && order.lines.length === 0) {
                    return 'message.cannot-transition-to-payment-when-order-is-empty';
                }
                if (options.arrangingPaymentRequiresCustomer !== false && !order.customer) {
                    return 'message.cannot-transition-to-payment-without-customer';
                }
                if (
                    options.arrangingPaymentRequiresShipping !== false &&
                    (!order.shippingLines || order.shippingLines.length === 0)
                ) {
                    return 'message.cannot-transition-to-payment-without-shipping-method';
                }
                if (options.arrangingPaymentRequiresShipping !== false && hasSellerWithoutShipping(order)) {
                    return 'message.cannot-transition-to-payment-without-shipping-method-of-each-seller';
                }
                if (
                    options.arrangingPaymentRequiresPurchasableLines !== false &&
                    fromState === 'AddingItems'
                ) {
                    const failingLines = await orderService.checkOrderLines(ctx, order);
                    // Without the stock requirement, a line with no saleable stock does not block
                    const blockingLines =
                        options.arrangingPaymentRequiresStock === false
                            ? failingLines.filter(line => line.notPurchasableReason !== 'OUT_OF_STOCK')
                            : failingLines;
                    if (blockingLines.length) {
                        throw new UnpurchasableOrderLinesError(blockingLines);
                    }
                }
                // The move to ArrangingPayment is priced once, with the `checkout` reason: the
                // chosen shipping options are priced again without switching methods, and the
                // customer then pays exactly this snapshot. A chosen method or option which is no
                // longer offered is stored as a pricing problem, and refuses the move.
                // The coupons are checked first, under a lock, so a usage-limited coupon is
                // claimed by one Order only. A coupon removed here is gone from the price the
                // customer sees before paying.
                await orderService.revalidateCouponCodes(ctx, order);
                const checkedOut = await orderService.repriceOrder(ctx, order, {
                    reason: 'checkout',
                    changedLines: order.lines,
                });
                if (
                    options.arrangingPaymentRequiresShipping !== false &&
                    (checkedOut.pricingProblems?.some(problem => problem.shippingLineId != null) ||
                        (await hasIneligibleShippingLine(ctx, checkedOut)))
                ) {
                    return 'message.cannot-transition-to-payment-with-ineligible-shipping-method';
                }
                if (options.arrangingPaymentRequiresStock !== false) {
                    // A write lock on the StockLevel rows only closes the gap between this check
                    // and the allocation if the allocation happens in this same transition, and
                    // therefore in this same transaction. The default StockAllocationStrategy
                    // allocates later, on the transition to PaymentAuthorized or PaymentSettled,
                    // which is a separate request and a separate transaction, so a lock taken here
                    // would be released long before it could serialize anything. Ask the configured
                    // strategy and only lock when it is going to allocate now.
                    const { stockAllocationStrategy } = configService.orderOptions;
                    const lockStockLevels = await stockAllocationStrategy.shouldAllocateStock(
                        ctx,
                        fromState,
                        toState,
                        order,
                    );
                    // Judged in the Order's Store, not the Store of whoever transitions it.
                    // The lock is taken in the same Store, so it covers exactly the variants
                    // the check below treats as tracked.
                    const stockCtx = await requestContextService.forOrder(ctx, order.id);
                    if (lockStockLevels) {
                        await stockLevelService.lockStockLevelsForVariants(
                            stockCtx,
                            order.lines.map(line => line.productVariantId),
                        );
                    }
                    // A variant can be on several lines, for example a paid line and a free gift
                    // of the same variant, so the stock is checked against their total per offer
                    // (variant + Seller, or null for the Store's own offer).
                    const quantityByOffer = new Map<
                        string,
                        { variant: ProductVariant; sellerId: ID | null; quantity: number }
                    >();
                    for (const line of order.lines) {
                        const sellerId = line.sellerId ?? null;
                        const key = `${String(line.productVariantId)}:${String(sellerId ?? '')}`;
                        const entry = quantityByOffer.get(key);
                        quantityByOffer.set(key, {
                            variant: line.productVariant,
                            sellerId,
                            quantity: (entry?.quantity ?? 0) + line.quantity,
                        });
                    }
                    const variantsWithInsufficientSaleableStock: ProductVariant[] = [];
                    for (const { variant, sellerId, quantity } of quantityByOffer.values()) {
                        const availableStock = await productVariantService.getSaleableStockLevel(
                            stockCtx,
                            variant,
                            // The Order's own stock reservations do not compete with it
                            { lockStockLevels, orderId: order.id, sellerId },
                        );
                        if (quantity > availableStock) {
                            variantsWithInsufficientSaleableStock.push(variant);
                        }
                    }
                    if (variantsWithInsufficientSaleableStock.length) {
                        return ctx.translate(
                            'message.cannot-transition-to-payment-due-to-insufficient-stock',
                            {
                                productVariantNames: unique(variantsWithInsufficientSaleableStock, 'id')
                                    .map(v => v.name)
                                    .join(', '),
                            },
                        );
                    }
                }
                if (
                    options.arrangingPaymentRequiresFinalPrices !== false &&
                    order.pricingStatus === 'estimate'
                ) {
                    return 'message.cannot-transition-to-payment-with-estimated-prices';
                }
            }
            if (options.checkPaymentsCoverTotal !== false) {
                if (toState === 'PaymentAuthorized') {
                    const hasAnAuthorizedPayment = !!order.payments.find(p => p.state === 'Authorized');
                    if (!orderTotalIsCovered(order, ['Authorized', 'Settled']) || !hasAnAuthorizedPayment) {
                        return 'message.cannot-transition-without-authorized-payments';
                    }
                }
                if (toState === 'PaymentSettled' && !orderTotalIsCovered(order, 'Settled')) {
                    return 'message.cannot-transition-without-settled-payments';
                }
            }
            if (options.checkAllItemsBeforeCancel !== false) {
                if (
                    toState === 'Cancelled' &&
                    fromState !== 'AddingItems' &&
                    fromState !== 'ArrangingPayment'
                ) {
                    if (!orderLinesAreAllCancelled(order)) {
                        return 'message.cannot-transition-unless-all-cancelled';
                    }
                }
            }
            if (
                options.cancelSellerOrders !== false &&
                toState === 'Cancelled' &&
                order.type === OrderType.Aggregate
            ) {
                const shipped = (await orderService.getSellerOrders(ctx, order)).filter(sellerOrder =>
                    FULFILLED_ORDER_STATES.includes(sellerOrder.state),
                );
                if (shipped.length) {
                    return ctx.translate('message.cannot-cancel-order-with-shipped-seller-orders', {
                        orderCodes: shipped.map(sellerOrder => sellerOrder.code).join(', '),
                    });
                }
            }
            if (
                options.checkFulfillmentStates !== false &&
                // Code that moves the aggregate Order itself may have other rules for its state
                options.syncAggregateOrder !== false &&
                order.type === OrderType.Aggregate &&
                FULFILLED_ORDER_STATES.includes(toState) &&
                (await findFulfilledOrderState(ctx, connection, order.id)) !== toState
            ) {
                return 'message.cannot-transition-unless-seller-orders-match';
            }
            // The Fulfillments of an aggregate Order cover only the shop's own lines, so these checks
            // of all its lines do not apply to it.
            if (options.checkFulfillmentStates !== false && order.type !== OrderType.Aggregate) {
                if (toState === 'PartiallyShipped') {
                    const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                    if (!orderItemsArePartiallyShipped(orderWithFulfillments)) {
                        return 'message.cannot-transition-unless-some-order-items-shipped';
                    }
                }
                if (toState === 'Shipped') {
                    const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                    if (!orderItemsAreShipped(orderWithFulfillments)) {
                        return 'message.cannot-transition-unless-all-order-items-shipped';
                    }
                }
                if (toState === 'PartiallyDelivered') {
                    const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                    if (!orderItemsArePartiallyDelivered(orderWithFulfillments)) {
                        return 'message.cannot-transition-unless-some-order-items-delivered';
                    }
                }
                if (toState === 'Delivered') {
                    const orderWithFulfillments = await findOrderWithFulfillments(ctx, order.id);
                    if (!orderItemsAreDelivered(orderWithFulfillments)) {
                        return 'message.cannot-transition-unless-all-order-items-delivered';
                    }
                }
            }
        },
        async onTransitionEnd(fromState, toState, data) {
            const { ctx, order } = data;
            const { stockAllocationStrategy, orderPlacedStrategy } = configService.orderOptions;
            if (order.active) {
                const shouldSetAsPlaced = orderPlacedStrategy.shouldSetAsPlaced(
                    ctx,
                    fromState,
                    toState,
                    order,
                );
                if (shouldSetAsPlaced) {
                    order.active = false;
                    order.orderPlacedAt = new Date();
                    await Promise.all(
                        order.lines.map(line => {
                            line.orderPlacedQuantity = line.quantity;
                            return connection
                                .getRepository(ctx, OrderLine)
                                .update(line.id, { orderPlacedQuantity: line.quantity });
                        }),
                    );
                    await eventBus.publish(new OrderPlacedEvent(fromState, toState, ctx, order));
                    if (ctx.impersonatingAdministratorId != null) {
                        await createPlacedOnBehalfEntry(ctx, order, ctx.impersonatingAdministratorId);
                    }
                    await orderSplitter.createSellerOrders(ctx, order);
                }
            }
            const shouldAllocateStock = await stockAllocationStrategy.shouldAllocateStock(
                ctx,
                fromState,
                toState,
                order,
            );
            if (shouldAllocateStock) {
                await stockMovementService.createAllocationsForOrderLines(
                    ctx,
                    await getLinesToAllocate(ctx, order),
                );
            }
            if (toState === 'Cancelled') {
                order.active = false;
                if (options.cancelSellerOrders !== false && order.type === OrderType.Aggregate) {
                    await orderService.cancelSellerOrders(ctx, order);
                }
            }
            if (fromState === 'ArrangingPayment' && toState === 'AddingItems') {
                // The price was frozen in ArrangingPayment. Back in the cart, it is priced again.
                await orderService.repriceOrder(ctx, order, { reason: 'cart', changedLines: order.lines });
            }
            if (fromState === 'Draft' && toState === 'ArrangingPayment') {
                // Once we exit the Draft state, we can consider the order active,
                // which will allow us to run the OrderPlacedStrategy at the correct point.
                order.active = true;
            }
            await historyService.createHistoryEntryForOrder({
                orderId: order.id,
                type: HistoryEntryType.ORDER_STATE_TRANSITION,
                ctx,
                data: {
                    from: fromState,
                    to: toState,
                },
            });
            if (
                options.syncAggregateOrder !== false &&
                order.type === OrderType.Seller &&
                (toState === 'Cancelled' || FULFILLED_ORDER_STATES.includes(toState))
            ) {
                await orderService.followSellerOrders(ctx, order);
            }
        },
    };

    /**
     * Returns the lines whose stock this transition allocates, each only once. The stock of a
     * Seller's item is allocated for the line of the seller Order, which the Seller ships. That Order
     * does it in its own transition, or has none when the OrderSellerStrategy created it as paid, as
     * the default one does. Then the aggregate Order does it.
     */
    async function getLinesToAllocate(ctx: RequestContext, order: Order): Promise<OrderLineInput[]> {
        const sellerOrders = await findSellerOrdersOfLines(ctx, connection, order, order.lines);
        const ownLines = order.lines.filter(line => !sellerOrders.has(String(line.id)));
        const linesOfPaidSellerOrders =
            order.type === OrderType.Seller
                ? ownLines
                : [...new Set(sellerOrders.values())]
                      .filter(({ state }) => state !== 'ArrangingPayment' && state !== 'Cancelled')
                      .flatMap(sellerOrder => sellerOrder.lines);
        const allocations = linesOfPaidSellerOrders.length
            ? await connection.getRepository(ctx, Allocation).find({
                  where: { orderLine: { id: In(linesOfPaidSellerOrders.map(line => line.id)) } },
                  relations: { orderLine: true },
              })
            : [];
        const isAllocated = (line: OrderLine) =>
            allocations.some(allocation => idsAreEqual(allocation.orderLine.id, line.id));
        return unique([...ownLines, ...linesOfPaidSellerOrders], 'id')
            .filter(line => !isAllocated(line))
            .map(line => ({ orderLineId: line.id, quantity: line.quantity }));
    }

    /**
     * Records that an Administrator placed the Order in a session in which they were logged in as
     * the Customer. The entry is not public, so the Customer does not see the Administrator's name.
     */
    async function createPlacedOnBehalfEntry(ctx: RequestContext, order: Order, administratorId: ID) {
        const administrator = await connection
            .getRepository(ctx, Administrator)
            .findOne({ where: { id: administratorId } });
        const customer =
            order.customerId != null
                ? await connection.getRepository(ctx, Customer).findOne({ where: { id: order.customerId } })
                : null;
        await historyService.createHistoryEntryForOrder(
            {
                orderId: order.id,
                type: HistoryEntryType.ORDER_PLACED_ON_BEHALF,
                ctx,
                data: {
                    administratorId,
                    administratorName: administrator
                        ? `${administrator.firstName} ${administrator.lastName}`.trim()
                        : '',
                    customerId: customer?.id ?? null,
                    customerName: customer ? `${customer.firstName} ${customer.lastName}`.trim() : '',
                },
            },
            false,
        );
    }

    async function findOrderWithFulfillments(ctx: RequestContext, id: ID): Promise<Order> {
        return await connection.getEntityOrThrow(ctx, Order, id, {
            relations: ['lines', 'fulfillments', 'fulfillments.lines', 'fulfillments.lines.fulfillment'],
        });
    }

    return orderProcess;
}

/**
 * @description
 * This is the built-in {@link OrderProcess} that ships with Vendure. A customized version of this process
 * can be created using the {@link configureDefaultOrderProcess} function, which allows you to pass in an object
 * to enable/disable certain checks.
 *
 * @docsCategory Orders
 * @docsPage OrderProcess
 * @since 2.0.0
 */
export const defaultOrderProcess = configureDefaultOrderProcess({});
