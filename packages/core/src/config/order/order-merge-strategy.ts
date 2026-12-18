import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';

/**
 * @description
 * The result of the {@link OrderMergeStrategy} `merge` method.
 *
 * @docsCategory orders
 * @docsPage OrderMergeStrategy
 */
export interface MergedOrderLine {
    orderLineId: ID;
    quantity: number;
    customFields?: any;
}

export function toMergedOrderLine(line: OrderLine): MergedOrderLine {
    return {
        orderLineId: line.id,
        quantity: line.quantity,
        customFields: line.customFields,
    };
}

/**
 * @description
 * An OrderMergeStrategy defines what happens when a Customer with an existing Order
 * signs in with a guest Order, where both Orders may contain differing OrderLines.
 *
 * Somehow these differing OrderLines need to be reconciled into a single collection
 * of OrderLines. The OrderMergeStrategy defines the rules governing this reconciliation.
 *
 * :::info
 *
 * This is configured via the `orderOptions.mergeStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * Vendure gives the strategy only the customer's own lines. The lines that the
 * {@link OrderPricingStrategy} owns (those with a `pricingKey`, such as a free gift) are left out:
 * the guest Order's are dropped, the existing Order's are kept, and the next pricing run reconciles
 * them through `afterPricing`. A strategy that looks up lines itself must not merge into them.
 *
 * @docsCategory orders
 * @docsPage OrderMergeStrategy
 * @docsWeight 0
 */
export interface OrderMergeStrategy extends InjectableStrategy {
    /**
     * @description
     * Merges the lines of the guest Order with those of the existing Order which is associated
     * with the active customer.
     */
    merge(
        ctx: RequestContext,
        guestOrder: Order,
        existingOrder: Order,
    ): MergedOrderLine[] | Promise<MergedOrderLine[]>;
}
