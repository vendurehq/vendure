import { Injectable } from '@nestjs/common';
import {
    ManualPaymentInput,
    OrderLineInput,
    OrderType,
    RefundOrderInput,
} from '@vendure/common/lib/generated-types';
import { DEFAULT_REFUND_DESTINATION_CODE } from '@vendure/common/lib/shared-constants';
import { DeepPartial, ID, JsonCompatible } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { In, Not } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError, UserInputError } from '../../common/error/errors';
import {
    PaymentStateTransitionError,
    RefundAmountError,
    RefundDestinationError,
    RefundIncompleteError,
    RefundStateTransitionError,
} from '../../common/error/generated-graphql-admin-errors';
import { IneligiblePaymentMethodError } from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { PaymentMetadata } from '../../common/types/common-types';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { CreateRefundResult, PaymentMethodHandler } from '../../config/payment/payment-method-handler';
import { RefundDestinationStrategy } from '../../config/payment/refund-destination-strategy';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { RefundLine } from '../../entity/order-line-reference/refund-line.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { Refund } from '../../entity/refund/refund.entity';
import { EventBus } from '../../event-bus/event-bus';
import { PaymentStateTransitionEvent } from '../../event-bus/events/payment-state-transition-event';
import { RefundStateTransitionEvent } from '../../event-bus/events/refund-state-transition-event';
import { PaymentState } from '../helpers/payment-state-machine/payment-state';
import { PaymentStateMachine } from '../helpers/payment-state-machine/payment-state-machine';
import { RefundState } from '../helpers/refund-state-machine/refund-state';
import { RefundStateMachine } from '../helpers/refund-state-machine/refund-state-machine';
import { getLineRefundAmount } from '../helpers/utils/get-line-refund-amount';
import { toPaymentMetadata, withoutCoreAmounts } from '../helpers/utils/order-overpayment';
import { assertOrderIsVisible } from '../helpers/utils/order-utils';
import { REFUND_ORDER_RELATIONS } from '../helpers/utils/refund-order-relations';
import { findAggregateLineIds } from '../helpers/utils/seller-order-parts';

import { PaymentMethodService } from './payment-method.service';

/** Metadata of a Refund on an aggregate Order: the ID of the seller Order's Refund it records. */
const SELLER_REFUND_KEY = 'vendureSellerRefundId';

/**
 * A single portion of a refund, once the requested input has been resolved against the Order's
 * Payments and the configured RefundDestinationStrategies.
 */
interface ResolvedRefundTarget {
    /** The Payment whose refundable balance this portion is drawn from. */
    payment: Payment;
    amount: number;
    /** The destination receiving the funds, or undefined to refund to the original payment method. */
    strategy?: RefundDestinationStrategy;
    args?: JsonCompatible<any>;
}

/**
 * @description
 * Contains methods relating to {@link Payment} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class PaymentService {
    constructor(
        private connection: TransactionalConnection,
        private paymentStateMachine: PaymentStateMachine,
        private refundStateMachine: RefundStateMachine,
        private paymentMethodService: PaymentMethodService,
        private configService: ConfigService,
        private eventBus: EventBus,
    ) {}

    async create(ctx: RequestContext, input: DeepPartial<Payment>): Promise<Payment> {
        const newPayment = new Payment({
            ...input,
            state: this.paymentStateMachine.getInitialState(),
        });
        return this.connection.getRepository(ctx, Payment).save(newPayment);
    }

    /**
     * @description
     * Loads a Payment by id with no Store check. Payment is not Store-scoped, so callers must first
     * load the parent Order in the current Store (or use a path which does, such as the private
     * `getPaymentInChannelOrThrow` used by the payment mutations). The only core caller is the
     * `Refund.lines` field resolver, which is reached from an Order already loaded in the current
     * Store.
     */
    async findOneOrThrow(ctx: RequestContext, id: ID, relations: string[] = ['order']): Promise<Payment> {
        return await this.connection.getEntityOrThrow(ctx, Payment, id, {
            relations,
        });
    }

    /**
     * @description
     * Transitions a Payment to the given state.
     *
     * When updating a Payment in the context of an Order, it is
     * preferable to use the {@link OrderService} `transitionPaymentToState()` method, which will also handle
     * updating the Order state too.
     */
    async transitionToState(
        ctx: RequestContext,
        paymentId: ID,
        state: PaymentState,
    ): Promise<Payment | PaymentStateTransitionError> {
        if (state === 'Settled') {
            return this.settlePayment(ctx, paymentId);
        }
        if (state === 'Cancelled') {
            return this.cancelPayment(ctx, paymentId);
        }
        const payment = await this.getPaymentInChannelOrThrow(ctx, paymentId);
        const fromState = payment.state;
        return this.transitionStateAndSave(ctx, payment, fromState, state);
    }

    getNextStates(payment: Payment): readonly PaymentState[] {
        return this.paymentStateMachine.getNextStates(payment);
    }

    /**
     * @description
     * Creates a new Payment.
     *
     * When creating a Payment in the context of an Order, it is
     * preferable to use the {@link OrderService} `addPaymentToOrder()` method, which will also handle
     * updating the Order state too.
     */
    async createPayment(
        ctx: RequestContext,
        order: Order,
        amount: number,
        method: string,
        metadata: any,
    ): Promise<Payment | IneligiblePaymentMethodError> {
        const { paymentMethod, handler, checker } = await this.paymentMethodService.getMethodAndOperations(
            ctx,
            method,
            order,
        );
        if (!this.paymentMethodService.isAvailableFor(ctx, paymentMethod, order)) {
            return new IneligiblePaymentMethodError({ eligibilityCheckerMessage: undefined });
        }
        if (paymentMethod.checker && checker) {
            const eligible = await checker.check(ctx, order, paymentMethod.checker.args, paymentMethod);
            if (eligible === false || typeof eligible === 'string') {
                return new IneligiblePaymentMethodError({
                    eligibilityCheckerMessage: typeof eligible === 'string' ? eligible : undefined,
                });
            }
        }
        this.connection.preventTransactionRetry(ctx);
        const result = await handler.createPayment(
            ctx,
            order,
            amount,
            paymentMethod.handler.args,
            metadata || {},
            paymentMethod,
        );
        const initialState = 'Created';
        // The DB-write sequence below (payment create, state transition, save,
        // onTransitionEnd hooks) is wrapped in withTransaction so it commits or
        // rolls back atomically — this is what fixes #4686 for this method. Note that
        // handler.createPayment above is outside this wrap (it is a network call to a
        // third-party gateway), although it does run inside the caller's transaction when
        // there is one, as in the addPaymentToOrder mutations. If the gateway succeeds and a
        // subsequent DB write fails, the resulting orphaned charge must be reconciled at a
        // higher level, and the transaction is not retried, so that the gateway is not
        // charged twice. Likewise, the `order` entity was loaded by the caller.
        return this.connection.withTransaction(ctx, async txCtx => {
            const payment = await this.connection.getRepository(txCtx, Payment).save(
                new Payment({
                    ...result,
                    metadata: toPaymentMetadata(result.metadata, amount, result.amount),
                    method,
                    state: initialState,
                    order,
                }),
            );
            const { finalize, cancelled } = await this.paymentStateMachine.transition(
                txCtx,
                order,
                payment,
                result.state,
            );
            await this.connection.getRepository(txCtx, Payment).save(payment, { reload: false });
            // A PaymentProcess or PaymentMethodHandler cancels the transition by returning `false`.
            if (!cancelled) {
                await this.eventBus.publish(
                    new PaymentStateTransitionEvent(initialState, result.state, txCtx, payment, order),
                );
                await finalize();
            }
            return payment;
        });
    }

    /**
     * @description
     * Settles a Payment.
     *
     * When settling a Payment in the context of an Order, it is
     * preferable to use the {@link OrderService} `settlePayment()` method, which will also handle
     * updating the Order state too.
     */
    async settlePayment(ctx: RequestContext, paymentId: ID): Promise<PaymentStateTransitionError | Payment> {
        const payment = await this.getPaymentInChannelOrThrow(ctx, paymentId);
        const { paymentMethod, handler } = await this.paymentMethodService.getMethodAndOperations(
            ctx,
            payment.method,
            payment.order,
        );
        this.connection.preventTransactionRetry(ctx);
        const settlePaymentResult = await handler.settlePayment(
            ctx,
            payment.order,
            payment,
            paymentMethod.handler.args,
            paymentMethod,
        );
        const fromState = payment.state;
        let toState: PaymentState;
        payment.metadata = this.mergePaymentMetadata(payment.metadata, settlePaymentResult.metadata);
        if (settlePaymentResult.success) {
            toState = 'Settled';
        } else {
            toState = settlePaymentResult.state || 'Error';
            payment.errorMessage = settlePaymentResult.errorMessage;
        }
        return this.transitionStateAndSave(ctx, payment, fromState, toState);
    }

    async cancelPayment(ctx: RequestContext, paymentId: ID): Promise<PaymentStateTransitionError | Payment> {
        const payment = await this.getPaymentInChannelOrThrow(ctx, paymentId);
        const { paymentMethod, handler } = await this.paymentMethodService.getMethodAndOperations(
            ctx,
            payment.method,
            payment.order,
        );
        this.connection.preventTransactionRetry(ctx);
        const cancelPaymentResult = await handler.cancelPayment(
            ctx,
            payment.order,
            payment,
            paymentMethod.handler.args,
            paymentMethod,
        );
        const fromState = payment.state;
        let toState: PaymentState;
        payment.metadata = this.mergePaymentMetadata(payment.metadata, cancelPaymentResult?.metadata);
        if (cancelPaymentResult == null || cancelPaymentResult.success) {
            toState = 'Cancelled';
        } else {
            toState = cancelPaymentResult.state || 'Error';
            payment.errorMessage = cancelPaymentResult.errorMessage;
        }
        return this.transitionStateAndSave(ctx, payment, fromState, toState);
    }

    /**
     * Loads a Payment by id and checks that its Order is visible in the active Store. Payment is
     * not Store-scoped, so without this check a Store-scoped administrator can settle, cancel or
     * refund the payments of any other Store's Orders. The check must happen before the
     * PaymentMethodHandler is invoked, because a gateway side-effect cannot be rolled back.
     */
    private async getPaymentInChannelOrThrow(ctx: RequestContext, paymentId: ID): Promise<Payment> {
        const payment = await this.connection.getEntityOrThrow(ctx, Payment, paymentId, {
            relations: ['order'],
        });
        await assertOrderIsVisible(ctx, this.connection, payment.order.id, 'Payment', paymentId);
        return payment;
    }

    private async transitionStateAndSave(
        ctx: RequestContext,
        payment: Payment,
        fromState: PaymentState,
        toState: PaymentState,
    ) {
        if (fromState === toState) {
            // in case metadata was changed
            await this.connection.getRepository(ctx, Payment).save(payment, { reload: false });
            return payment;
        }
        // Wrapped in withTransaction so the state save and onTransitionEnd hooks
        // are atomic — see the equivalent comment on OrderService.transitionToState.
        // #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            let finalize: () => Promise<any>;
            let cancelled: true | undefined;
            try {
                const result = await this.paymentStateMachine.transition(
                    txCtx,
                    payment.order,
                    payment,
                    toState,
                );
                finalize = result.finalize;
                cancelled = result.cancelled;
            } catch (e: any) {
                const transitionError = txCtx.translate(e.message, { fromState, toState });
                return new PaymentStateTransitionError({ transitionError, fromState, toState });
            }
            await this.connection.getRepository(txCtx, Payment).save(payment, { reload: false });
            if (cancelled) {
                // A PaymentProcess or PaymentMethodHandler cancelled the transition by returning `false`.
                return payment;
            }
            await this.eventBus.publish(
                new PaymentStateTransitionEvent(fromState, toState, txCtx, payment, payment.order),
            );
            await finalize();
            return payment;
        });
    }

    /**
     * @description
     * Creates a Payment from the manual payment mutation in the Admin API
     *
     * When creating a manual Payment in the context of an Order, it is
     * preferable to use the {@link OrderService} `addManualPaymentToOrder()` method, which will also handle
     * updating the Order state too.
     */
    async createManualPayment(ctx: RequestContext, order: Order, amount: number, input: ManualPaymentInput) {
        const initialState = 'Created';
        const endState = 'Settled';
        // Wrapped in withTransaction so the payment create, state transition, save
        // and onTransitionEnd hooks all commit or roll back together.
        // #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            const payment = await this.connection.getRepository(txCtx, Payment).save(
                new Payment({
                    amount,
                    order,
                    transactionId: input.transactionId,
                    metadata: withoutCoreAmounts(input.metadata) ?? {},
                    method: input.method,
                    state: initialState,
                }),
            );
            const { finalize, cancelled } = await this.paymentStateMachine.transition(
                txCtx,
                order,
                payment,
                endState,
            );
            await this.connection.getRepository(txCtx, Payment).save(payment, { reload: false });
            // A PaymentProcess or PaymentMethodHandler cancels the transition by returning `false`.
            if (!cancelled) {
                await this.eventBus.publish(
                    new PaymentStateTransitionEvent(initialState, endState, txCtx, payment, order),
                );
                await finalize();
            }
            return payment;
        });
    }
    /**
     * @description
     * Creates one or more Refunds against the Payments of the given Order.
     *
     * By default `input.amount` is drawn from the specified Payment, and must not exceed that
     * Payment's remaining refundable balance.
     *
     * Alternatively, `input.targets` may be used to split the refund explicitly over several
     * Payments and/or {@link RefundDestinationStrategy} destinations. Every target is resolved and
     * validated before any Refund is created, so an invalid target rejects the whole operation
     * without any funds having been moved.
     *
     * Without `input.amount` or `input.targets`, `options.total` is refunded instead: it is drawn
     * from the specified Payment, and whatever exceeds that Payment's remaining refundable balance
     * (in the case of multiple payments on a single Order) is refunded against the next available
     * Payment. Order modification uses this to refund the difference in the order total.
     *
     * When creating a Refund in the context of an Order, it is
     * preferable to use the {@link OrderService} `refundOrder()` method, which performs additional
     * validation.
     */
    async createRefund(
        ctx: RequestContext,
        input: RefundOrderInput,
        order: Order,
        selectedPayment: Payment,
        options?: { total?: number },
    ): Promise<
        | Refund
        | RefundStateTransitionError
        | RefundAmountError
        | RefundDestinationError
        | RefundIncompleteError
    > {
        const orderWithRefunds = await this.connection.getEntityOrThrow(ctx, Order, order.id, {
            relations: REFUND_ORDER_RELATIONS,
        });
        const useTargets = 0 < (input.targets?.length ?? 0);
        const total = useTargets
            ? summate(input.targets ?? [], 'amount')
            : (input.amount ?? options?.total ?? 0);

        const targets = await this.resolveRefundTargets(ctx, input, orderWithRefunds, selectedPayment, total);
        if (targets instanceof RefundAmountError || targets instanceof RefundDestinationError) {
            return targets;
        }

        const aggregatePayments = await this.getAggregatePayments(ctx, order);
        if (aggregatePayments.length) {
            // The money of a seller Order comes from what the customer paid for the aggregate Order
            const refundable = aggregatePayments.reduce(
                (sum, payment) => sum + payment.amount - this.getPaymentRefundTotal(payment),
                0,
            );
            if (refundable < summate(targets, 'amount')) {
                return new RefundAmountError({ maximumRefundable: refundable });
            }
        }

        const createdRefunds: Refund[] = [];
        for (let i = 0; i < targets.length; i++) {
            let result: { refund: Refund; transitionError?: RefundStateTransitionError };
            try {
                result = await this.executeRefundTarget(ctx, input, order, orderWithRefunds, targets[i], i);
            } catch (e: any) {
                if (!useTargets || createdRefunds.length === 0) {
                    throw e;
                }
                // Throwing would roll back the Refunds created for the earlier targets, even though
                // their funds have already been moved. They are kept, and the caller is told which
                // target failed.
                Logger.error(
                    `Refund target ${i} of Order ${order.code} failed after ${createdRefunds.length} ` +
                        `Refund(s) had been created: ${String(e?.message ?? e)}`,
                    undefined,
                    e?.stack,
                );
                return new RefundIncompleteError({
                    refunds: createdRefunds,
                    failedTargetIndex: i,
                    failureReason: String(e?.message ?? e),
                });
            }
            createdRefunds.push(result.refund);
            await this.recordOnAggregateOrder(ctx, order, result.refund, aggregatePayments);
            if (result.transitionError) {
                // Refunds created by earlier targets are deliberately left in place. A
                // PaymentMethodHandler or RefundDestinationStrategy may already have moved real
                // funds, and discarding the Refund would lose the record of it. See #4686.
                if (!useTargets || i === 0) {
                    return result.transitionError;
                }
                return new RefundIncompleteError({
                    refunds: createdRefunds,
                    failedTargetIndex: i,
                    failureReason: result.transitionError.transitionError,
                });
            }
        }
        return createdRefunds[0];
    }

    /**
     * Moves the funds for a single resolved target and records the resulting Refund.
     *
     * A RefundDestinationStrategy receives `orderWithRefunds`, the same Order it was given by
     * `isAvailable()`. The PaymentMethodHandler receives `order`, as it always has.
     */
    private async executeRefundTarget(
        ctx: RequestContext,
        input: RefundOrderInput,
        order: Order,
        orderWithRefunds: Order,
        target: ResolvedRefundTarget,
        index: number,
    ): Promise<{ refund: Refund; transitionError?: RefundStateTransitionError }> {
        let refund = new Refund({
            payment: target.payment,
            total: target.amount,
            reason: input.reason,
            method: target.payment.method,
            destination: target.strategy ? target.strategy.code : null,
            state: 'Pending',
            metadata: {},
            // The amount of a Refund is always its `total`. These columns only hold a breakdown for
            // Refunds created before v4.0.
            items: 0,
            adjustment: 0,
            shipping: 0,
        });
        const createRefundResult = target.strategy
            ? await target.strategy.createRefund(
                  ctx,
                  input,
                  target.amount,
                  orderWithRefunds,
                  target.payment,
                  target.args ?? undefined,
              )
            : await this.createRefundViaPaymentMethodHandler(
                  ctx,
                  input,
                  target.amount,
                  order,
                  target.payment,
              );
        if (createRefundResult) {
            refund.transactionId = createRefundResult.transactionId || '';
            refund.metadata = createRefundResult.metadata || {};
        }
        refund = await this.connection.getRepository(ctx, Refund).save(refund);
        if (index === 0) {
            // The RefundLines record which OrderLines a refund relates to. A refund split over
            // several Payments or destinations still relates to the same OrderLines, so the
            // lines are attached once, to the first Refund. Attaching them to every Refund
            // would record each OrderLine as having been refunded multiple times.
            await this.createRefundLines(ctx, refund, input);
        }
        // The Refund is created in the Pending state, so a Pending result requires no transition.
        if (createRefundResult && createRefundResult.state !== refund.state) {
            const transitionError = await this.transitionRefundState(
                ctx,
                order,
                refund,
                createRefundResult.state,
            );
            return { refund, transitionError };
        }
        return { refund };
    }

    /**
     * Works out which Payment each portion of the refund is drawn from, how much is drawn, and
     * which RefundDestinationStrategy (if any) receives it. Performs all validation which can be
     * done before any funds move: destination codes are resolved, destination availability is
     * checked against the Payment it will actually draw on, and the amounts allocated to each
     * Payment are checked against that Payment's remaining refundable balance.
     *
     * No database writes are performed here.
     */
    private async resolveRefundTargets(
        ctx: RequestContext,
        input: RefundOrderInput,
        orderWithRefunds: Order,
        selectedPayment: Payment,
        total: number,
    ): Promise<ResolvedRefundTarget[] | RefundAmountError | RefundDestinationError> {
        // Tracks how much this operation has already allocated to each Payment, so that several
        // targets drawing on the same Payment cannot together exceed its refundable balance.
        const allocated = new Map<ID, number>();
        const remainingCapacityOf = (payment: Payment) =>
            payment.amount - this.getPaymentRefundTotal(payment) - (allocated.get(payment.id) ?? 0);

        if (0 < (input.targets?.length ?? 0)) {
            const explicitTargets: ResolvedRefundTarget[] = [];
            for (const targetInput of input.targets ?? []) {
                if (targetInput.amount <= 0) {
                    throw new UserInputError('error.refund-target-amount-must-be-positive');
                }
                const paymentId = targetInput.paymentId ?? input.paymentId;
                const payment = orderWithRefunds.payments.find(p => idsAreEqual(p.id, paymentId));
                if (!payment) {
                    throw new UserInputError('error.refund-payment-not-on-order', {
                        paymentId: String(paymentId),
                    });
                }
                this.assertPaymentIsSettled(payment);
                const targetStrategy = this.resolveRefundDestinationStrategy(targetInput.destination);
                if (targetStrategy instanceof RefundDestinationError) {
                    return targetStrategy;
                }
                if (targetStrategy && !(await targetStrategy.isAvailable(ctx, orderWithRefunds, payment))) {
                    return new RefundDestinationError({ destinationCode: targetStrategy.code });
                }
                const capacity = remainingCapacityOf(payment);
                if (capacity < targetInput.amount) {
                    return new RefundAmountError({ maximumRefundable: capacity });
                }
                allocated.set(payment.id, (allocated.get(payment.id) ?? 0) + targetInput.amount);
                explicitTargets.push({
                    payment,
                    amount: targetInput.amount,
                    strategy: targetStrategy,
                    args: targetInput.arguments,
                });
            }
            return explicitTargets;
        }

        const strategy = this.resolveRefundDestinationStrategy(input.destination);
        if (strategy instanceof RefundDestinationError) {
            return strategy;
        }
        if (input.amount) {
            const paymentToRefund = orderWithRefunds.payments.find(p =>
                idsAreEqual(p.id, selectedPayment.id),
            );
            if (!paymentToRefund) {
                throw new InternalServerError('Could not find a Payment to refund');
            }
            const refundableAmount = remainingCapacityOf(paymentToRefund);
            if (refundableAmount < input.amount) {
                return new RefundAmountError({ maximumRefundable: refundableAmount });
            }
        }
        if (strategy) {
            // Use the Payment as loaded on `orderWithRefunds`, so the strategy sees the same
            // hydration as in the `refundDestinations` query.
            const payment = orderWithRefunds.payments.find(p => idsAreEqual(p.id, selectedPayment.id));
            if (!payment) {
                throw new InternalServerError('Could not find a Payment to refund');
            }
            this.assertPaymentIsSettled(payment);
            if (!(await strategy.isAvailable(ctx, orderWithRefunds, payment))) {
                return new RefundDestinationError({ destinationCode: strategy.code });
            }
        }

        // No explicit targets: allocate the total across the Order's refundable Payments, starting
        // with the selected one and spilling over into the others as each is exhausted.
        const refundablePayments: Payment[] = [];
        for (const payment of orderWithRefunds.payments) {
            if (this.getPaymentRefundTotal(payment) >= payment.amount) {
                continue;
            }
            // When refunding to a destination, the overflow may only spill onto Payments which the
            // destination could have been chosen for directly.
            if (
                strategy &&
                (payment.state !== 'Settled' || !(await strategy.isAvailable(ctx, orderWithRefunds, payment)))
            ) {
                continue;
            }
            refundablePayments.push(payment);
        }
        const refundMax = refundablePayments.reduce((sum, p) => sum + remainingCapacityOf(p), 0);
        if (strategy && refundMax < total) {
            return new RefundAmountError({ maximumRefundable: refundMax });
        }
        const targets: ResolvedRefundTarget[] = [];
        const usedPaymentIds: ID[] = [];
        let refundOutstanding = Math.min(total, refundMax);
        do {
            const paymentToRefund =
                (usedPaymentIds.length === 0 &&
                    refundablePayments.find(p => idsAreEqual(p.id, selectedPayment.id))) ||
                refundablePayments.find(p => !usedPaymentIds.includes(p.id));
            if (!paymentToRefund) {
                throw new InternalServerError('Could not find a Payment to refund');
            }
            const constrainedTotal = Math.min(remainingCapacityOf(paymentToRefund), refundOutstanding);
            targets.push({ payment: paymentToRefund, amount: constrainedTotal, strategy });
            usedPaymentIds.push(paymentToRefund.id);
            refundOutstanding = total - summate(targets, 'amount');
        } while (0 < refundOutstanding);
        return targets;
    }

    /**
     * Refunds to the original payment method by delegating to the PaymentMethodHandler of the
     * Payment being refunded. Returns `false` if no corresponding handler can be found, which
     * leaves the Refund in the `Pending` state.
     */
    private async createRefundViaPaymentMethodHandler(
        ctx: RequestContext,
        input: RefundOrderInput,
        amount: number,
        order: Order,
        payment: Payment,
    ): Promise<CreateRefundResult | false> {
        let paymentMethod: PaymentMethod | undefined;
        let handler: PaymentMethodHandler | undefined;
        try {
            const methodAndHandler = await this.paymentMethodService.getMethodAndOperations(
                ctx,
                payment.method,
                order,
            );
            paymentMethod = methodAndHandler.paymentMethod;
            handler = methodAndHandler.handler;
        } catch (e) {
            Logger.warn(
                'Could not find a corresponding PaymentMethodHandler ' +
                    `when creating a refund for the Payment with method "${payment.method}"`,
            );
        }
        if (!paymentMethod || !handler) {
            return false;
        }
        this.connection.preventTransactionRetry(ctx);
        return handler.createRefund(
            ctx,
            input,
            amount,
            order,
            payment,
            paymentMethod.handler.args,
            paymentMethod,
        );
    }

    /**
     * Whether the PaymentMethodHandler of the Payment can create a refund at the payment provider.
     *
     * @internal
     */
    async canRefundWithHandler(ctx: RequestContext, order: Order, payment: Payment): Promise<boolean> {
        return !!(await this.findHandler(ctx, order, payment))?.hasCreateRefund;
    }

    /**
     * Whether the PaymentMethodHandler of the Payment can cancel it at the payment provider.
     *
     * @internal
     */
    async canCancelWithHandler(ctx: RequestContext, order: Order, payment: Payment): Promise<boolean> {
        return !!(await this.findHandler(ctx, order, payment))?.hasCancelPayment;
    }

    private async findHandler(
        ctx: RequestContext,
        order: Order,
        payment: Payment,
    ): Promise<PaymentMethodHandler | undefined> {
        try {
            const result = await this.paymentMethodService.getMethodAndOperations(ctx, payment.method, order);
            return result.handler;
        } catch (e) {
            // The PaymentMethod or its handler does not exist any more, or it is a manual payment
            return undefined;
        }
    }

    /**
     * Saves a Refund in the `Pending` state, without calling the payment provider.
     *
     * @internal
     */
    async createPendingRefund(
        ctx: RequestContext,
        payment: Payment,
        amount: number,
        reason: string,
        metadata: PaymentMetadata,
    ): Promise<Refund> {
        return this.connection.getRepository(ctx, Refund).save(
            new Refund({
                payment,
                total: amount,
                reason,
                method: payment.method,
                destination: null,
                state: 'Pending',
                metadata,
                items: 0,
                adjustment: 0,
                shipping: 0,
            }),
        );
    }

    /**
     * Calls the payment provider for a Refund of `createPendingRefund()` and saves the result. Does
     * nothing if the Refund is no longer `Pending`, for example because staff settled it. Returns
     * undefined if the PaymentMethod or its handler does not exist any more, so nothing was sent.
     *
     * @internal
     */
    async sendPendingRefund(
        ctx: RequestContext,
        order: Order,
        payment: Payment,
        refundId: ID,
    ): Promise<Refund | RefundStateTransitionError | undefined> {
        const refund = await this.connection.getEntityOrThrow(ctx, Refund, refundId);
        if (refund.state !== 'Pending') {
            return refund;
        }
        const input: RefundOrderInput = {
            paymentId: payment.id,
            amount: refund.total,
            reason: refund.reason,
            lines: [],
        };
        const result = await this.createRefundViaPaymentMethodHandler(
            ctx,
            input,
            refund.total,
            order,
            payment,
        );
        if (!result) {
            return;
        }
        refund.transactionId = result.transactionId || '';
        refund.metadata = { ...result.metadata, ...refund.metadata };
        await this.connection.getRepository(ctx, Refund).save(refund, { reload: false });
        if (result.state === 'Pending') {
            return refund;
        }
        return (await this.transitionRefundState(ctx, order, refund, result.state)) ?? refund;
    }

    /** The settled Payments of the aggregate Order of a seller Order. Empty for any other Order. */
    private async getAggregatePayments(ctx: RequestContext, order: Order): Promise<Payment[]> {
        return order.type === OrderType.Seller && order.aggregateOrderId != null
            ? this.connection.getRepository(ctx, Payment).find({
                  where: { order: { id: order.aggregateOrderId }, state: 'Settled' },
                  relations: { refunds: true, order: true },
                  order: { id: 'ASC' },
              })
            : [];
    }

    /**
     * Records the Refund of a seller Order on the Payments of the aggregate Order too, so that the
     * customer sees it on their Order, and the same money is not refunded a second time. The
     * PaymentMethodHandler is not called again: the Refund of the seller Order moved the money.
     */
    private async recordOnAggregateOrder(
        ctx: RequestContext,
        sellerOrder: Order,
        sellerRefund: Refund,
        aggregatePayments: Payment[],
    ): Promise<void> {
        if (sellerRefund.state === 'Failed') {
            return;
        }
        let outstanding = sellerRefund.total;
        let isFirst = true;
        for (const payment of aggregatePayments) {
            const total = Math.min(outstanding, payment.amount - this.getPaymentRefundTotal(payment));
            if (total <= 0) {
                continue;
            }
            outstanding -= total;
            const refund = await this.connection.getRepository(ctx, Refund).save(
                new Refund({
                    payment,
                    total,
                    reason: sellerRefund.reason,
                    method: payment.method,
                    destination: sellerRefund.destination,
                    transactionId: sellerRefund.transactionId,
                    state: 'Pending',
                    metadata: {
                        [SELLER_REFUND_KEY]: String(sellerRefund.id),
                        sellerOrderCode: sellerOrder.code,
                    } as PaymentMetadata,
                    items: 0,
                    adjustment: 0,
                    shipping: 0,
                }),
            );
            payment.refunds = [...(payment.refunds ?? []), refund];
            if (isFirst) {
                await this.copyRefundLines(ctx, sellerOrder, sellerRefund, refund);
                isFirst = false;
            }
            if (sellerRefund.state !== 'Pending') {
                await this.transitionRefundState(ctx, payment.order, refund, sellerRefund.state);
            }
        }
    }

    /** Gives the Refund on the aggregate Order the lines which the refunded lines are copies of. */
    private async copyRefundLines(
        ctx: RequestContext,
        sellerOrder: Order,
        from: Refund,
        to: Refund,
    ): Promise<void> {
        const refundLines = await this.connection.getRepository(ctx, RefundLine).find({
            where: { refund: { id: from.id } },
        });
        const aggregateLineIds = await findAggregateLineIds(ctx, this.connection, sellerOrder);
        for (const { orderLineId, quantity } of refundLines) {
            const aggregateLineId = aggregateLineIds.get(String(orderLineId));
            if (aggregateLineId != null) {
                await this.connection
                    .getRepository(ctx, RefundLine)
                    .save(new RefundLine({ refund: to, orderLineId: aggregateLineId, quantity }));
            }
        }
    }

    /**
     * Moves the records of a seller Order's Refund on the aggregate Order to the state of the Refund.
     *
     * @internal
     */
    async followSellerRefund(ctx: RequestContext, sellerRefund: Refund, sellerOrder: Order): Promise<void> {
        for (const payment of await this.getAggregatePayments(ctx, sellerOrder)) {
            for (const refund of payment.refunds) {
                if (
                    refund.metadata?.[SELLER_REFUND_KEY] === String(sellerRefund.id) &&
                    refund.state !== sellerRefund.state
                ) {
                    refund.transactionId = sellerRefund.transactionId;
                    await this.transitionRefundState(ctx, payment.order, refund, sellerRefund.state);
                }
            }
        }
    }

    private async createRefundLines(ctx: RequestContext, refund: Refund, input: RefundOrderInput) {
        for (const { orderLineId, quantity } of input.lines || []) {
            await this.connection.getRepository(ctx, RefundLine).save(
                new RefundLine({
                    refund,
                    orderLineId,
                    quantity,
                }),
            );
        }
    }

    private async transitionRefundState(
        ctx: RequestContext,
        order: Order,
        refund: Refund,
        toState: RefundState,
    ): Promise<RefundStateTransitionError | undefined> {
        const fromState = refund.state;
        // The state transition is wrapped in withTransaction so the save, onTransitionEnd hooks and
        // event publish commit or roll back together — the same atomicity guarantee as the
        // dedicated transition methods. #4686.
        return this.connection.withTransaction(ctx, async txCtx => {
            let finalize: () => Promise<any>;
            let cancelled: true | undefined;
            try {
                const result = await this.refundStateMachine.transition(txCtx, order, refund, toState);
                finalize = result.finalize;
                cancelled = result.cancelled;
            } catch (e: any) {
                return new RefundStateTransitionError({
                    transitionError: e.message,
                    fromState,
                    toState,
                });
            }
            await this.connection.getRepository(txCtx, Refund).save(refund, { reload: false });
            if (cancelled) {
                // A RefundProcess returned `false` from onTransitionStart.
                return undefined;
            }
            await finalize();
            await this.eventBus.publish(
                new RefundStateTransitionEvent(fromState, toState, txCtx, refund, order),
            );
            return undefined;
        });
    }

    /**
     * @description
     * Returns the total amount of all Refunds against the given Payment.
     */
    private getPaymentRefundTotal(payment: Payment): number {
        const nonFailedRefunds = payment.refunds?.filter(refund => refund.state !== 'Failed') ?? [];
        return summate(nonFailedRefunds, 'total');
    }

    /** @internal */
    async getRefundLineTotal(
        ctx: RequestContext,
        inputs: OrderLineInput[],
        includeUnplacedLines = false,
    ): Promise<number> {
        const quantities = new Map<string, number>();
        for (const input of inputs) {
            const id = String(input.orderLineId);
            quantities.set(id, (quantities.get(id) ?? 0) + input.quantity);
        }
        const lines = await this.connection.getRepository(ctx, OrderLine).find({
            where: { id: In(inputs.map(input => input.orderLineId)) },
            relations: { cancellationLines: true },
        });
        // Lines are refunded from their stored prices, less what earlier refunds already returned.
        const refundableIds = lines
            .filter(line => line.getRefundPriceParts().length > 0)
            .map(line => line.id);
        const previousRefunds = refundableIds.length
            ? await this.connection.getRepository(ctx, RefundLine).find({
                  where: { orderLineId: In(refundableIds), refund: { state: Not('Failed') } },
              })
            : [];
        let total = 0;
        for (const line of lines) {
            if (includeUnplacedLines || line.orderPlacedQuantity > 0) {
                const refunded = previousRefunds.filter(refund => idsAreEqual(refund.orderLineId, line.id));
                total += getLineRefundAmount(
                    line,
                    quantities.get(String(line.id)) ?? 0,
                    summate(refunded, 'quantity'),
                );
            }
        }
        return total;
    }

    /**
     * Returns the matching RefundDestinationStrategy if a non-default destination code is
     * specified, or undefined to refund to the original payment method. An unrecognised code is
     * reported as a RefundDestinationError rather than throwing, since it is caused by the input
     * rather than by a fault in the server.
     */
    private resolveRefundDestinationStrategy(
        destination: string | undefined | null,
    ): RefundDestinationStrategy | undefined | RefundDestinationError {
        if (!destination || destination === DEFAULT_REFUND_DESTINATION_CODE) {
            return undefined;
        }
        const strategies = this.configService.paymentOptions.refundDestinations ?? [];
        return (
            strategies.find(s => s.code === destination) ??
            new RefundDestinationError({ destinationCode: destination })
        );
    }

    /**
     * Explicit refund targets and refund destinations may only draw on a Payment whose funds have
     * been captured. A destination such as store credit issues value itself rather than asking the
     * payment provider to return the funds, so drawing on a Declined or merely Authorized Payment
     * would issue value that was never received.
     */
    private assertPaymentIsSettled(payment: Payment) {
        if (payment.state !== 'Settled') {
            throw new UserInputError('error.refund-payment-not-settled', {
                paymentId: String(payment.id),
                state: payment.state,
            });
        }
    }

    private mergePaymentMetadata(m1: PaymentMetadata, m2?: PaymentMetadata): PaymentMetadata {
        if (!m2) {
            return m1;
        }
        const merged = { ...m1, ...withoutCoreAmounts(m2) };
        if (m1.public && m1.public) {
            merged.public = { ...m1.public, ...m2.public };
        }
        return merged;
    }
}
