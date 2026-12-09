import { Injectable } from '@nestjs/common';
import { PaymentInput } from '@vendure/common/lib/generated-shop-types';
import { summate } from '@vendure/common/lib/shared-utils';
import {
    CustomerService,
    EntityNotFoundError,
    ForbiddenError,
    ID,
    idsAreEqual,
    isGraphQlErrorResult,
    Logger,
    Order,
    OrderService,
    Permission,
    RequestContext,
    SessionService,
    TransactionalConnection,
    UnauthorizedError,
    UserInputError,
} from '@vendure/core';
import { McpTool, McpToolHandler, shortText } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { loggerCtx } from '../../../constants';
import { McpActiveOrderService } from '../active-order.service';
import { McpToolSerializerService } from '../serializer.service';

const placeOrderInput = z.strictObject({
    paymentMethodCode: shortText.describe('Payment method code.'),
    paymentMetadata: z.looseObject({}).describe('Metadata passed to the payment handler.').optional(),
});

type PlaceOrderInput = z.infer<typeof placeOrderInput>;

// These carry a message the caller can act on (e.g. a bad payment method or an expired cart),
// so they're passed on unchanged instead of being replaced with a generic error.
// IllegalOperationError is left out because `addPaymentToOrder` only throws it from a state
// change that runs after the payment provider was called.
const CALLER_SAFE_ERRORS = [UserInputError, EntityNotFoundError, ForbiddenError, UnauthorizedError] as const;

@McpTool({
    name: 'place_order',
    toolset: 'shop',
    description:
        'Add payment to the active cart and place the order. The store order process decides which ' +
        'checkout details are required. Returns "placed" or "awaiting_payment" with payment details.',
    keywords: [
        'check out',
        'complete my purchase',
        'pay now',
        'finalize and submit my order',
        'buy everything in my basket',
        'confirm and pay',
    ],
    permissions: [Permission.Public],
    behavior: 'destructive',
    usesActiveOrder: true,
    inputSchema: placeOrderInput,
})
@Injectable()
export class PlaceOrderTool implements McpToolHandler<PlaceOrderInput> {
    constructor(
        private readonly activeOrder: McpActiveOrderService,
        private readonly orderService: OrderService,
        private readonly serializer: McpToolSerializerService,
        private readonly connection: TransactionalConnection,
        private readonly customerService: CustomerService,
        private readonly sessionService: SessionService,
    ) {}

    async describe(ctx: RequestContext, input: PlaceOrderInput) {
        const order = await this.activeOrder.findOrderWithLines(ctx);
        if (!order) {
            throw new UserInputError('There is no active cart. Add an item with add_to_cart first.');
        }
        const items = summate(order.lines, 'quantity');
        return (
            `Place order ${order.code} for ${items} item(s), total ` +
            `${this.serializer.decimal(order.totalWithTax)} ${order.currencyCode}, and pay with ` +
            `${input.paymentMethodCode}.`
        );
    }

    async execute(ctx: RequestContext, input: PlaceOrderInput) {
        const order = await this.activeOrder.findOrThrow(ctx);
        // Taking a payment has to run inside a database transaction: `addPaymentToOrder` refuses to
        // run without one.
        return this.connection.withTransaction(ctx, async txCtx => {
            const current = await this.orderService.findOne(txCtx, order.id);
            if (!current) {
                // The cart was there a moment ago, so only a concurrent deletion gets here.
                throw new EntityNotFoundError('Order', order.id);
            }

            const arranging = await this.startArrangingPayment(txCtx, current);
            if (arranging.kind === 'error') {
                return arranging.result;
            }
            if (arranging.kind === 'price-changed') {
                // The move priced the Order higher than the cart the shopper agreed to, for example
                // because a usage-limited coupon was claimed by another Order. Nothing is charged:
                // the Order goes back to the cart, where the agent can show the new total.
                const back = await this.orderService.transitionToState(txCtx, order.id, 'AddingItems');
                if (isGraphQlErrorResult(back)) {
                    // Rolls the transaction back, so the Order is not left in ArrangingPayment
                    throw new Error(`The order could not be moved back to the cart: ${back.message}`);
                }
                return arranging.result;
            }

            const result = await this.takePayment(txCtx, current, input);
            if (isGraphQlErrorResult(result)) {
                if (arranging.movedOutOfCart) {
                    await this.orderService.transitionToState(txCtx, order.id, 'AddingItems');
                }
                return await this.serializer.orderOrError(txCtx, result);
            }

            result.payments = await this.orderService.getOrderPayments(txCtx, result.id);
            return this.describeOutcome(txCtx, order.id, result);
        });
    }

    private async startArrangingPayment(
        txCtx: RequestContext,
        current: Order,
    ): Promise<
        | { kind: 'error'; result: Awaited<ReturnType<McpToolSerializerService['orderOrError']>> }
        | { kind: 'price-changed'; result: Record<string, unknown> }
        | { kind: 'ok'; movedOutOfCart: boolean }
    > {
        if (current.state !== 'AddingItems') {
            return { kind: 'ok', movedOutOfCart: false };
        }
        const transition = await this.orderService.transitionToState(txCtx, current.id, 'ArrangingPayment');
        if (isGraphQlErrorResult(transition)) {
            if (
                transition.__typename === 'OrderStateTransitionError' &&
                transition.transitionError ===
                    txCtx.translate('message.cannot-transition-to-payment-without-customer', {
                        fromState: current.state,
                        toState: 'ArrangingPayment',
                    })
            ) {
                throw new UserInputError(
                    'This cart has no customer yet. For a guest checkout call ' +
                        'set_checkout_details with customer { emailAddress, firstName, ' +
                        'lastName } first, or sign in as a customer.',
                );
            }
            return { kind: 'error', result: await this.serializer.orderOrError(txCtx, transition) };
        }
        // The customer pays the price of the move. The coupons are checked on the move, so it can
        // remove one and raise the total above the one the shopper confirmed.
        const keptCouponCodes = transition.couponCodes ?? [];
        const removedCouponCodes = (current.couponCodes ?? []).filter(
            code => !keptCouponCodes.includes(code),
        );
        if (removedCouponCodes.length || transition.totalWithTax > current.totalWithTax) {
            const previous = this.serializer.decimal(current.totalWithTax);
            const next = `${this.serializer.decimal(transition.totalWithTax)} ${transition.currencyCode}`;
            const removed = removedCouponCodes.length
                ? `the coupon code(s) ${removedCouponCodes.join(', ')} can no longer be used`
                : '';
            const change =
                transition.totalWithTax > current.totalWithTax
                    ? `Checkout raised the total from ${previous} to ${next}` +
                      (removed ? `, because ${removed}` : '')
                    : `At checkout, ${removed}. The total is ${next}`;
            const message =
                change +
                '. Nothing was charged. Show the user the new total and call place_order again if they agree.';
            return {
                kind: 'price-changed',
                result: {
                    __typename: 'PriceChangedAtCheckoutError',
                    errorCode: 'PRICE_CHANGED_AT_CHECKOUT_ERROR',
                    message,
                    removedCouponCodes,
                    previousTotalWithTax: current.totalWithTax,
                    previousTotalWithTaxDecimal: this.serializer.decimal(current.totalWithTax),
                    newTotalWithTax: transition.totalWithTax,
                    newTotalWithTaxDecimal: this.serializer.decimal(transition.totalWithTax),
                    currencyCode: transition.currencyCode,
                },
            };
        }
        return { kind: 'ok', movedOutOfCart: true };
    }

    private async takePayment(
        txCtx: RequestContext,
        order: Order,
        input: PlaceOrderInput,
    ): Promise<Awaited<ReturnType<OrderService['addPaymentToOrder']>>> {
        const payment: PaymentInput = {
            method: input.paymentMethodCode,
            metadata: input.paymentMetadata ?? {},
        };
        try {
            return await this.orderService.addPaymentToOrder(txCtx, order.id, payment);
        } catch (e) {
            if (CALLER_SAFE_ERRORS.some(errorType => e instanceof errorType)) {
                throw e;
            }
            // The rollback removes the Payment row but cannot undo a charge the payment provider
            // already made, so the order code is logged for the store to match against the provider.
            Logger.error(
                `place_order payment failed for order ${order.code}: ${
                    e instanceof Error ? e.message : String(e)
                }`,
                loggerCtx,
                e instanceof Error ? e.stack : undefined,
            );
            throw new UserInputError(
                'Taking the payment failed and nothing was saved on the order, but the payment ' +
                    'provider may already have charged the customer. Do not retry. Tell the user to ' +
                    `contact the store about order ${order.code}.`,
            );
        }
    }

    private async describeOutcome(txCtx: RequestContext, orderId: ID, result: Order) {
        if (result.orderPlacedAt) {
            await this.customerService.createAddressesForNewCustomer(txCtx, result);
            if (txCtx.session && idsAreEqual(txCtx.session.activeOrderId, orderId)) {
                await this.sessionService.unsetActiveOrder(txCtx, txCtx.session);
            }
            return { status: 'placed' as const, order: await this.serializer.order(txCtx, result) };
        }

        let message =
            'Payment was created, but the order is not placed yet. Look at order.payments for ' +
            "each payment's state and any publicMetadata with the shopper's next step.";
        if (result.state === 'ArrangingPayment') {
            message += ' The cart cannot be edited while the order is in ArrangingPayment.';
        }
        return {
            status: 'awaiting_payment' as const,
            order: await this.serializer.order(txCtx, result),
            message,
        };
    }
}
