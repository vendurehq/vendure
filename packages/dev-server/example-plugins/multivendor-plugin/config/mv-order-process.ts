import { OrderProcess } from '@vendure/core';

/**
 * Checks that every line has shipping before the customer pays. The default OrderProcess already
 * keeps the aggregate Order and its seller Orders in step.
 */
export const multivendorOrderProcess: OrderProcess<any> = {
    onTransitionStart(fromState, toState, data) {
        if (fromState === 'AddingItems' && toState === 'ArrangingPayment') {
            for (const line of data.order.lines) {
                if (!line.shippingLineId) {
                    return 'not all lines have shipping';
                }
            }
        }
    },
};
