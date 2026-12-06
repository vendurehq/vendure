import { Injectable } from '@nestjs/common';

import { RequestContext } from '../../../api/common/request-context';
import { IllegalOperationError, UnpurchasableOrderLinesError } from '../../../common/error/errors';
import { FSM } from '../../../common/finite-state-machine/finite-state-machine';
import { mergeTransitionDefinitions } from '../../../common/finite-state-machine/merge-transition-definitions';
import { StateMachineConfig, Transitions } from '../../../common/finite-state-machine/types';
import { validateTransitionDefinition } from '../../../common/finite-state-machine/validate-transition-definition';
import { awaitPromiseOrObservable } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { Order } from '../../../entity/order/order.entity';
import { StockReservationService } from '../../services/stock-reservation.service';

import { OrderState, OrderTransitionData } from './order-state';

@Injectable()
export class OrderStateMachine {
    readonly config: StateMachineConfig<OrderState, OrderTransitionData>;
    private readonly initialState: OrderState = 'Created';

    constructor(
        private configService: ConfigService,
        private stockReservationService: StockReservationService,
    ) {
        this.config = this.initConfig();
    }

    getInitialState(): OrderState {
        return this.initialState;
    }

    canTransition(currentState: OrderState, newState: OrderState): boolean {
        return new FSM(this.config, currentState).canTransitionTo(newState);
    }

    getNextStates(order: Order): readonly OrderState[] {
        const fsm = new FSM(this.config, order.state);
        return fsm.getNextStates();
    }

    async transition(ctx: RequestContext, order: Order, state: OrderState) {
        const fsm = new FSM(this.config, order.state);
        const result = await fsm.transitionTo(state, { ctx, order });
        order.state = fsm.currentState;
        return result;
    }

    private initConfig(): StateMachineConfig<OrderState, OrderTransitionData> {
        const orderProcesses = this.configService.orderOptions.process ?? [];

        const allTransitions = orderProcesses.reduce(
            (transitions, process) =>
                mergeTransitionDefinitions(transitions, process.transitions as Transitions<any>),
            {} as Transitions<OrderState>,
        );

        const validationResult = validateTransitionDefinition(allTransitions, this.initialState);
        if (!validationResult.valid && validationResult.error) {
            Logger.error(`The order process has an invalid configuration:`);
            throw new Error(validationResult.error);
        }
        if (validationResult.valid && validationResult.error) {
            Logger.warn(`Order process: ${validationResult.error}`);
        }
        const notifyTransitionError = async (
            fromState: OrderState,
            toState: OrderState,
            message?: string,
        ) => {
            for (const process of orderProcesses) {
                if (typeof process.onTransitionError === 'function') {
                    await awaitPromiseOrObservable(process.onTransitionError(fromState, toState, message));
                }
            }
        };
        return {
            transitions: allTransitions,
            onTransitionStart: async (fromState, toState, data) => {
                try {
                    for (const process of orderProcesses) {
                        if (typeof process.onTransitionStart === 'function') {
                            const result = await awaitPromiseOrObservable(
                                process.onTransitionStart(fromState, toState, data),
                            );
                            if (result === false || typeof result === 'string') {
                                return result;
                            }
                        }
                    }
                } catch (e: unknown) {
                    // A refusal with lines that can't be bought carries them to OrderService, so it is
                    // thrown rather than returned. The processes still hear of it, as of any refusal.
                    if (e instanceof UnpurchasableOrderLinesError) {
                        await notifyTransitionError(fromState, toState, e.message);
                    }
                    throw e;
                }
            },
            onTransitionEnd: async (fromState, toState, data) => {
                for (const process of orderProcesses) {
                    if (typeof process.onTransitionEnd === 'function') {
                        await awaitPromiseOrObservable(process.onTransitionEnd(fromState, toState, data));
                    }
                }
                // After the processes, which decide whether the Order is placed. A placed or
                // cancelled Order releases its stock reservations. Moving to checkout restarts their
                // hold, and gives a Draft Order its first reservations.
                const { ctx, order } = data;
                if (!order.active || toState === 'Cancelled') {
                    await this.stockReservationService.releaseOrderReservations(ctx, order.id);
                } else if (toState === 'ArrangingPayment') {
                    await this.stockReservationService.updateOrderReservations(ctx, order);
                }
            },
            onError: async (fromState, toState, message) => {
                await notifyTransitionError(fromState, toState, message);
                throw new IllegalOperationError(message || 'message.cannot-transition-order-from-to', {
                    fromState,
                    toState,
                });
            },
        };
    }
}
