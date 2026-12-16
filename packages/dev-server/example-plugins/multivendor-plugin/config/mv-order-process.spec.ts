import { ErrorCode, OrderType } from '@vendure/common/lib/generated-types';
import {
    Injector,
    Logger,
    Order,
    OrderService,
    OrderState,
    OrderStateTransitionError,
    RequestContext,
    RequestContextService,
} from '@vendure/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { multivendorOrderProcess } from './mv-order-process';

describe('multivendorOrderProcess.onTransitionEnd', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function runOnTransitionEnd(options: {
        toState: OrderState;
        aggregateState: OrderState;
        otherSellerStates: OrderState[];
        transitionResult?: Order | OrderStateTransitionError;
    }) {
        const aggregateOrder = new Order({
            id: 100,
            type: OrderType.Aggregate,
            state: options.aggregateState,
            storeId: 1,
            marketId: 2,
        });
        const sellerOrder = new Order({
            id: 101,
            type: OrderType.Seller,
            state: options.toState,
            aggregateOrderId: aggregateOrder.id,
            storeId: 1,
            marketId: 2,
        });
        const otherSellerOrders = options.otherSellerStates.map(
            (state, index) =>
                new Order({
                    id: 102 + index,
                    type: OrderType.Seller,
                    state,
                    aggregateOrderId: aggregateOrder.id,
                    storeId: 1,
                }),
        );

        const storeCtx = RequestContext.empty();
        const aggregateCtx = RequestContext.empty();
        const transitionToState = vi.fn(() => Promise.resolve(options.transitionResult ?? aggregateOrder));
        const requestContextService = {
            create: vi.fn(() => Promise.resolve(storeCtx)),
            forOrderMarket: vi.fn(() => Promise.resolve(aggregateCtx)),
        };
        const orderService = {
            getAggregateOrder: vi.fn(() => Promise.resolve(aggregateOrder)),
            getSellerOrders: vi.fn(() => Promise.resolve([sellerOrder, ...otherSellerOrders])),
            transitionToState,
        };
        const injector = {
            get: (token: unknown) => {
                if (token === OrderService) {
                    return orderService;
                }
                if (token === RequestContextService) {
                    return requestContextService;
                }
                return {};
            },
        } as unknown as Injector;

        await multivendorOrderProcess.init?.(injector);
        await multivendorOrderProcess.onTransitionEnd?.('PaymentSettled', options.toState, {
            ctx: RequestContext.empty(),
            order: sellerOrder,
        });

        return { aggregateOrder, aggregateCtx, transitionToState };
    }

    it.each<{
        label: string;
        toState: OrderState;
        otherSellerStates: OrderState[];
        aggregateState: OrderState;
        expectedTarget: OrderState;
    }>([
        {
            label: 'PartiallyShipped + PaymentSettled -> PartiallyShipped',
            toState: 'PartiallyShipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PaymentSettled',
            expectedTarget: 'PartiallyShipped',
        },
        {
            label: 'Shipped + PaymentSettled -> PartiallyShipped',
            toState: 'Shipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PaymentSettled',
            expectedTarget: 'PartiallyShipped',
        },
        {
            label: 'Shipped + Shipped -> Shipped',
            toState: 'Shipped',
            otherSellerStates: ['Shipped'],
            aggregateState: 'PartiallyShipped',
            expectedTarget: 'Shipped',
        },
        {
            label: 'PartiallyDelivered + Shipped -> PartiallyDelivered',
            toState: 'PartiallyDelivered',
            otherSellerStates: ['Shipped'],
            aggregateState: 'Shipped',
            expectedTarget: 'PartiallyDelivered',
        },
        {
            label: 'Delivered + Shipped -> PartiallyDelivered',
            toState: 'Delivered',
            otherSellerStates: ['Shipped'],
            aggregateState: 'Shipped',
            expectedTarget: 'PartiallyDelivered',
        },
        {
            label: 'Delivered + Delivered -> Delivered',
            toState: 'Delivered',
            otherSellerStates: ['Delivered'],
            aggregateState: 'PartiallyDelivered',
            expectedTarget: 'Delivered',
        },
    ])(
        'computes aggregate state for $label',
        async ({ toState, otherSellerStates, aggregateState, expectedTarget }) => {
            const { aggregateOrder, aggregateCtx, transitionToState } = await runOnTransitionEnd({
                toState,
                otherSellerStates,
                aggregateState,
            });

            expect(transitionToState).toHaveBeenCalledTimes(1);
            expect(transitionToState).toHaveBeenCalledWith(aggregateCtx, aggregateOrder.id, expectedTarget);
        },
    );

    it('skips transitionToState when targetState equals aggregateOrder.state', async () => {
        const { transitionToState } = await runOnTransitionEnd({
            toState: 'Shipped',
            otherSellerStates: ['PaymentSettled'],
            aggregateState: 'PartiallyShipped',
        });

        expect(transitionToState).not.toHaveBeenCalled();
    });

    it('logs via Logger.error and does not throw when transitionToState returns an ErrorResult', async () => {
        const errorSpy = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
        const transitionError = new OrderStateTransitionError({
            transitionError: 'Cannot transition from Cancelled to Shipped',
            fromState: 'Cancelled',
            toState: 'Shipped',
        });
        expect(transitionError.errorCode).toBe(ErrorCode.ORDER_STATE_TRANSITION_ERROR);

        await expect(
            runOnTransitionEnd({
                toState: 'Shipped',
                otherSellerStates: ['Shipped'],
                aggregateState: 'Cancelled',
                transitionResult: transitionError,
            }),
        ).resolves.toBeDefined();

        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Failed to transition aggregate Order 100 from "Cancelled" to "Shipped"'),
            'MultivendorOrderProcess',
        );
    });
});
