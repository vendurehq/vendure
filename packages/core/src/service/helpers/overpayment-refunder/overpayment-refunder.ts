import { Injectable, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { filter } from 'rxjs/operators';

import { RequestContext } from '../../../api/common/request-context';
import { isGraphQlErrorResult } from '../../../common/error/error-result';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { getMoneyPrecision } from '../../../config/entity/money-strategy';
import { Logger } from '../../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderHistoryEntry } from '../../../entity/history-entry/order-history-entry.entity';
import { Order } from '../../../entity/order/order.entity';
import { Payment } from '../../../entity/payment/payment.entity';
import { Refund } from '../../../entity/refund/refund.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { OrderStateTransitionEvent } from '../../../event-bus/events/order-state-transition-event';
import { RefundEvent } from '../../../event-bus/events/refund-event';
import { RefundStateTransitionEvent } from '../../../event-bus/events/refund-state-transition-event';
import { JobQueue } from '../../../job-queue/job-queue';
import { JobQueueService } from '../../../job-queue/job-queue.service';
import { HistoryService } from '../../services/history.service';
import { PaymentService } from '../../services/payment.service';
import { OrderState } from '../order-state-machine/order-state';
import { RequestContextService } from '../request-context/request-context.service';
import {
    getOverpaymentToRefund,
    getRecordedOverpayment,
    getRefundableAmount,
    getRefundedOverpayment,
    getSettledExcess,
    hasFailedOverpaymentRefund,
    isOverpaymentRefund,
    isUncapturedPayment,
    OVERPAID_AMOUNT_KEY,
    OVERPAYMENT_REFUND_METADATA,
    OVERPAYMENT_REFUND_REASON,
} from '../utils/order-overpayment';
import { compareIdsForLockOrder } from '../utils/stock-lock-order';

interface StartedRefund {
    order: Order;
    payment: Payment;
    refund: Refund;
    /**
     * The note about a refund with an unknown result, which is removed when the provider answered.
     * Undefined if the payment provider cannot be asked to make the refund.
     */
    noteId?: ID;
}

/**
 * @description
 * Refunds the excess of an Order which was completed with Payments of more than its total.
 * `OrderService.transitionToState()` records the excess. The refund runs in a job after the Order
 * reached `PaymentSettled`, so that a payment provider which is slow or down does not stop the
 * customer from placing the Order. As with a refund by hand, the Order is locked while the provider
 * is called.
 *
 * @internal
 */
@Injectable()
export class OverpaymentRefunder implements OnModuleInit, OnApplicationBootstrap {
    private jobQueue: JobQueue<{ orderId: ID }>;

    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private eventBus: EventBus,
        private historyService: HistoryService,
        private jobQueueService: JobQueueService,
        private paymentService: PaymentService,
        private requestContextService: RequestContextService,
    ) {}

    async onModuleInit() {
        this.jobQueue = await this.jobQueueService.createQueue({
            name: 'refund-overpaid-orders',
            process: job => this.refundOverpayment(job.data.orderId),
        });
    }

    onApplicationBootstrap() {
        // Delivered after the commit
        this.eventBus
            .ofType(OrderStateTransitionEvent)
            .pipe(
                filter(
                    event =>
                        // The job skips an Order which staff are changing, so it runs again after that
                        (event.toState === 'PaymentSettled' || isBeingChanged(event.fromState)) &&
                        getRefundedOverpayment(event.order) < getRecordedOverpayment(event.order),
                ),
            )
            .subscribe(event => this.addJob(event.ctx, event.order));
        // A provider can accept a refund and report later that it failed
        this.eventBus
            .ofType(RefundStateTransitionEvent)
            .pipe(filter(event => event.toState === 'Failed' && isOverpaymentRefund(event.refund)))
            .subscribe(event => this.addJob(event.ctx, event.order));
    }

    private addJob(ctx: RequestContext, order: Order): void {
        void this.jobQueue
            // A retry is safe, because each run counts the refunds of the runs before it
            .add({ orderId: order.id }, { retries: 3 })
            .catch((e: unknown) => this.handleJobNotAdded(ctx, order, e))
            .catch((e: unknown) => this.logError('Could not save the note', e));
    }

    private async handleJobNotAdded(ctx: RequestContext, order: Order, e: unknown): Promise<void> {
        this.logError(`Could not add the refund job of Order ${order.code}`, e);
        await this.addNote(
            ctx,
            order,
            'The customer paid more than the total of this order, and the refund could not be started. ' +
                'Refund the difference by hand.',
        );
    }

    /**
     * Cancels the authorized Payments which are not needed, and refunds the recorded excess: the
     * newest Payment first, each up to what is left of it.
     */
    async refundOverpayment(orderId: ID): Promise<void> {
        const globalCtx = await this.requestContextService.create({ apiType: 'admin', isGlobal: true });
        const ctx = await this.requestContextService.forOrder(globalCtx, orderId);
        await this.cancelUnneededAuthorizations(ctx, orderId);
        let started = await this.startNextRefund(ctx, orderId);
        while (started) {
            if (started.noteId != null) {
                await this.sendRefund(ctx, started, started.noteId);
            }
            started = await this.startNextRefund(ctx, orderId);
        }
    }

    /**
     * Works out what is left to refund and saves the Refund of the next Payment as `Pending`, in a
     * transaction which locks the Order. The payment provider is called after the commit: another
     * run counts the pending Refund, and a run which stops halfway never refunds twice. The note for
     * staff is saved with the Refund, so it is there when a run stops before the provider answered.
     */
    private startNextRefund(ctx: RequestContext, orderId: ID): Promise<StartedRefund | undefined> {
        return this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.getLockedOrder(txCtx, orderId);
            if (!order) {
                return;
            }
            const overpayment = getOverpaymentToRefund(order);
            if (overpayment <= 0) {
                if (getSettledExcess(order) < 0 && order.payments.some(isUncapturedPayment)) {
                    // The excess can still come with the capture
                    return;
                }
                await this.closeRecordedOverpayment(txCtx, order);
                return;
            }
            const payments = order.payments
                .filter(p => p.state === 'Settled' && 0 < getRefundableAmount(p))
                .sort(newestFirst);
            let automaticPayment: Payment | undefined;
            for (const candidate of payments) {
                if (
                    // The provider refused this Payment before, so it is not asked again
                    !hasFailedOverpaymentRefund(candidate) &&
                    (await this.paymentService.canRefundWithHandler(txCtx, order, candidate))
                ) {
                    automaticPayment = candidate;
                    break;
                }
            }
            const payment = automaticPayment ?? payments[0];
            const refund = await this.paymentService.createPendingRefund(
                txCtx,
                payment,
                Math.min(overpayment, getRefundableAmount(payment)),
                OVERPAYMENT_REFUND_REASON,
                OVERPAYMENT_REFUND_METADATA,
            );
            await this.eventBus.publish(new RefundEvent(txCtx, order, refund, 'created'));
            const amount = this.formatAmount(order, refund.total);
            if (!automaticPayment) {
                await this.addNote(txCtx, order, this.getRefundByHandNote(amount, payment.method));
                return { order, payment, refund };
            }
            const note = await this.addNote(txCtx, order, this.getUnknownResultNote(amount, payment.method));
            return { order, payment, refund, noteId: note.id };
        });
    }

    /**
     * Asks the payment provider to make the pending Refund. If the provider refuses, the Refund is
     * `Failed`, and the next one uses another Payment. After an exception it is not known whether the money
     * was returned. The Refund then stays `Pending`, and the note asks staff to check it.
     */
    private async sendRefund(
        ctx: RequestContext,
        { order, payment, refund }: StartedRefund,
        noteId: ID,
    ): Promise<void> {
        const amount = this.formatAmount(order, refund.total);
        let problem: string;
        try {
            const result = await this.connection.withTransaction(ctx, async txCtx => {
                await this.connection.lockRow(txCtx, Order, order.id);
                const sent = await this.paymentService.sendPendingRefund(txCtx, order, payment, refund.id);
                // Saved together with the result, so that the note is never wrong
                if (!sent) {
                    await this.updateNote(txCtx, noteId, this.getRefundByHandNote(amount, payment.method));
                } else if (!isGraphQlErrorResult(sent)) {
                    await this.updateNote(txCtx, noteId);
                }
                return sent;
            });
            if (!isGraphQlErrorResult(result)) {
                return;
            }
            problem = result.transitionError;
        } catch (e: unknown) {
            this.logError(`The refund of an overpayment of Order ${order.code} failed`, e);
            problem = e instanceof Error ? e.message : String(e);
        }
        const note = this.getUnknownResultNote(amount, payment.method);
        await this.updateNote(ctx, noteId, `${note} The error was: "${problem}".`);
    }

    private getRefundByHandNote(amount: string, method: string): string {
        return (
            `The customer paid ${amount} more than the total of this order, and it could not be ` +
            'refunded automatically. Refund this amount by hand, and then settle the pending ' +
            `refund of the payment "${method}".`
        );
    }

    private getUnknownResultNote(amount: string, method: string): string {
        return (
            `The refund of ${amount}, which the customer paid more than the total of this order, was started, ` +
            `and its result is not known. Check with the payment provider of "${method}" whether the money ` +
            'was returned, and then settle the pending refund.'
        );
    }

    /**
     * Sets the record to what was refunded, when nothing is left to refund. Otherwise a later
     * excess, for example of cancelled items, could be refunded with what is left of it. Refunds
     * that are still pending count, so that their amount is open again if they fail.
     */
    private async closeRecordedOverpayment(ctx: RequestContext, order: Order): Promise<void> {
        const refunded = getRefundedOverpayment(order);
        for (const payment of order.payments) {
            const recorded = payment.metadata?.[OVERPAID_AMOUNT_KEY];
            if (recorded !== undefined && recorded !== refunded) {
                payment.metadata = { ...payment.metadata, [OVERPAID_AMOUNT_KEY]: refunded };
                await this.connection.getRepository(ctx, Payment).save(payment, { reload: false });
            }
        }
    }

    /** Changes the note, or deletes it without a text. Does nothing if staff deleted it before. */
    private async updateNote(ctx: RequestContext, entryId: ID, note?: string): Promise<void> {
        const type = HistoryEntryType.ORDER_NOTE;
        if (!(await this.connection.getRepository(ctx, OrderHistoryEntry).existsBy({ id: entryId }))) {
            return;
        }
        if (note) {
            await this.historyService.updateOrderHistoryEntry(ctx, { ctx, entryId, type, data: { note } });
        } else {
            await this.historyService.deleteOrderHistoryEntry(ctx, entryId, { type });
        }
    }

    /** Releases the hold of the authorized Payments when the Settled ones cover the total. */
    private async cancelUnneededAuthorizations(ctx: RequestContext, orderId: ID): Promise<void> {
        const authorized = await this.connection
            .getRepository(ctx, Payment)
            .find({ where: { order: { id: orderId }, state: 'Authorized' } });
        for (const { id, method } of authorized) {
            let isUnneeded = false;
            try {
                await this.connection.withTransaction(ctx, async txCtx => {
                    const order = await this.getLockedOrder(txCtx, orderId);
                    // Read again under the lock: a captured Payment must not be cancelled
                    const payment = order?.payments.find(p => idsAreEqual(p.id, id));
                    if (!order || payment?.state !== 'Authorized' || getSettledExcess(order) < 0) {
                        return;
                    }
                    isUnneeded = true;
                    // Without that function, the Payment would be `Cancelled` while the hold stays
                    if (!(await this.paymentService.canCancelWithHandler(txCtx, order, payment))) {
                        await this.addCancelFailedNote(txCtx, orderId, method);
                        return;
                    }
                    const result = await this.paymentService.cancelPayment(txCtx, id);
                    if (isGraphQlErrorResult(result) || result.state !== 'Cancelled') {
                        const reason = isGraphQlErrorResult(result)
                            ? result.transitionError
                            : result.errorMessage;
                        await this.addCancelFailedNote(txCtx, orderId, method, reason);
                    }
                });
            } catch (e: unknown) {
                this.logError(`Could not cancel the Payment ${id} of the Order ${orderId}`, e);
                if (!isUnneeded) {
                    // The Order could not be read, so the job tries again
                    throw e;
                }
                const reason = e instanceof Error ? e.message : String(e);
                await this.addCancelFailedNote(ctx, orderId, method, reason);
            }
        }
    }

    private async addCancelFailedNote(ctx: RequestContext, orderId: ID, method: string, reason?: string) {
        const note =
            `The authorized payment "${method}" is not needed, because the other payments cover the total ` +
            `of this order, but it could not be cancelled${reason ? `: "${reason}"` : ''}. Cancel it by hand at the payment provider, and then cancel the payment of this order.`;
        // The job can run more than once, for example after an error or when a refund fails later
        const notes = await this.connection
            .getRepository(ctx, OrderHistoryEntry)
            .find({ where: { order: { id: orderId }, type: HistoryEntryType.ORDER_NOTE } });
        if (!notes.some(entry => entry.data.note === note)) {
            await this.addNote(ctx, { id: orderId }, note);
        }
    }

    /**
     * Locks the Order and reads it with its Payments. Returns undefined if its state allows no
     * refund, for example because its Payments are not captured yet. While staff change the
     * Order, the total and the Payments are not final, and a cancelled Payment would move the Order
     * out of `Modifying`.
     */
    private async getLockedOrder(txCtx: RequestContext, orderId: ID): Promise<Order | undefined> {
        // The first statement of the transaction, so that the reads which follow see what the
        // previous holder of the lock committed, also at REPEATABLE READ.
        await this.connection.lockRow(txCtx, Order, orderId);
        const order = await this.connection.getRepository(txCtx, Order).findOne({
            where: { id: orderId },
            relations: { payments: { refunds: true } },
        });
        const isRefundable =
            order &&
            !['AddingItems', 'ArrangingPayment', 'PaymentAuthorized'].includes(order.state) &&
            !isBeingChanged(order.state);
        return isRefundable ? order : undefined;
    }

    private addNote(ctx: RequestContext, order: Pick<Order, 'id'>, note: string): Promise<OrderHistoryEntry> {
        return this.historyService.createHistoryEntryForOrder(
            { ctx, orderId: order.id, type: HistoryEntryType.ORDER_NOTE, data: { note } },
            false,
        );
    }

    private formatAmount(order: Order, amount: number): string {
        const precision = getMoneyPrecision(this.configService.entityOptions.moneyStrategy);
        return `${(amount / 10 ** precision).toFixed(precision)} ${order.currencyCode}`;
    }

    private logError(message: string, e: unknown) {
        Logger.error(
            `${message}: ${e instanceof Error ? e.message : String(e)}`,
            undefined,
            e instanceof Error ? e.stack : undefined,
        );
    }
}

function isBeingChanged(state: OrderState): boolean {
    return state === 'Modifying' || state === 'ArrangingAdditionalPayment';
}

function newestFirst(a: Payment, b: Payment): number {
    return b.createdAt.getTime() - a.createdAt.getTime() || compareIdsForLockOrder(b.id, a.id);
}
