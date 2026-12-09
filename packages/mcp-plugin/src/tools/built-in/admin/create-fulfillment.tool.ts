import { Injectable } from '@nestjs/common';
import { OrderLineInput } from '@vendure/common/lib/generated-types';
import {
    Fulfillment,
    FulfillmentState,
    FulfillmentStateTransitionError,
    ID,
    idsAreEqual,
    isGraphQlErrorResult,
    manualFulfillmentHandler,
    Order,
    OrderService,
    Permission,
    RequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { idSchema, int32Schema, McpTool, McpToolHandler, shortText } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { describeOrder, findOrderOrThrow, ORDER_DETAIL_RELATIONS } from '../order-list-helpers';
import { McpToolSerializerService } from '../serializer.service';

const createFulfillmentInput = z.strictObject({
    id: idSchema.describe('Order ID.'),
    method: shortText.describe('Shipping method or carrier name to record on the fulfillment.'),
    trackingCode: shortText.describe("The carrier's tracking code for this shipment.").optional(),
    lines: z
        .array(
            z.strictObject({
                orderLineId: idSchema.describe('Order line ID, as returned by get_order.'),
                quantity: int32Schema
                    .min(1)
                    .describe('How many of that line to fulfill, a whole number of at least 1.'),
            }),
        )
        .describe('Lines to fulfill. Omit to fulfill every line in the quantity still unfulfilled.')
        .optional(),
    state: z
        .enum(['Shipped', 'Delivered'])
        .describe(
            'Move the new fulfillment straight to this state. Shipped makes the order Shipped or ' +
                'PartiallyShipped; Delivered makes it Delivered or PartiallyDelivered.',
        )
        .optional(),
});

type CreateFulfillmentInput = z.infer<typeof createFulfillmentInput>;

class RefusedTransition extends Error {
    constructor(readonly result: FulfillmentStateTransitionError) {
        super(result.message);
    }
}

@McpTool({
    name: 'create_fulfillment',
    toolset: 'admin',
    description:
        "Create a fulfillment for some or all of an order's lines. Without state, the fulfillment " +
        'is Pending and the order state does not change.',
    keywords: [
        'fulfil an order',
        'fulfill the items in an order',
        'mark an order as shipped',
        'dispatch an order to the customer',
        'add a tracking code to an order',
        'record a shipment for an order',
    ],
    permissions: [Permission.UpdateOrder],
    // Marked destructive because nothing undoes a fulfillment or the stock movement it writes.
    behavior: 'destructive',
    inputSchema: createFulfillmentInput,
})
@Injectable()
export class CreateFulfillmentTool implements McpToolHandler<CreateFulfillmentInput> {
    constructor(
        private readonly orderService: OrderService,
        private readonly serializer: McpToolSerializerService,
        private readonly connection: TransactionalConnection,
    ) {}

    async describe(ctx: RequestContext, input: CreateFulfillmentInput) {
        const order = await findOrderOrThrow(this.orderService, ctx, input.id, ORDER_DETAIL_RELATIONS);
        const lines = input.lines ? this.linesOfOrder(order, input.lines) : unfulfilledLines(order);
        const quantities = lines
            .map(line => `${line.quantity} of line ${String(line.orderLineId)}`)
            .join(', ');
        const tracking = input.trackingCode ? ` with tracking code ${input.trackingCode}` : '';
        const state = input.state ? ` and mark it ${input.state}` : ', left Pending';
        return (
            `Fulfill ${quantities || 'no lines'} of ` +
            `${describeOrder(order, value => this.serializer.decimal(value))} by ${input.method}` +
            `${tracking}${state}. A fulfillment and its stock movement cannot be undone.`
        );
    }

    async execute(ctx: RequestContext, input: CreateFulfillmentInput) {
        const order = await findOrderOrThrow(this.orderService, ctx, input.id, ORDER_DETAIL_RELATIONS);
        const lines = input.lines ? this.linesOfOrder(order, input.lines) : unfulfilledLines(order);
        try {
            // Creating the fulfillment, moving it on and reading the result back are one unit of
            // work, so a refused transition leaves no fulfillment behind.
            return await this.connection.withTransaction(ctx, async txCtx => {
                const created = await this.orderService.createFulfillment(txCtx, {
                    lines,
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: input.method },
                            { name: 'trackingCode', value: input.trackingCode ?? '' },
                        ],
                    },
                });
                if (isGraphQlErrorResult(created)) {
                    return created;
                }
                const fulfillment = input.state
                    ? await this.transitionOrThrow(txCtx, created.id, input.state)
                    : created;
                const updated = await this.orderService.findOne(txCtx, input.id, ORDER_DETAIL_RELATIONS);
                return {
                    fulfillment: this.serializer.fulfillment(
                        fulfillment,
                        updated?.fulfillments?.find(item => idsAreEqual(item.id, fulfillment.id))?.lines ??
                            [],
                    ),
                    order: await this.serializer.order(txCtx, updated),
                };
            });
        } catch (e) {
            if (e instanceof RefusedTransition) {
                return e.result;
            }
            throw e;
        }
    }

    private async transitionOrThrow(
        ctx: RequestContext,
        fulfillmentId: ID,
        state: FulfillmentState,
    ): Promise<Fulfillment> {
        const result = await this.orderService.transitionFulfillmentToState(ctx, fulfillmentId, state);
        if (isGraphQlErrorResult(result)) {
            throw new RefusedTransition(result);
        }
        return result;
    }

    // Core works out which order to fulfill from the line ids alone, so without this check a line
    // id from a different order would silently fulfill that order instead of the one named here.
    private linesOfOrder(order: Order, lines: OrderLineInput[]): OrderLineInput[] {
        for (const line of lines) {
            if (!order.lines.some(orderLine => idsAreEqual(orderLine.id, line.orderLineId))) {
                throw new UserInputError(
                    `Order line ${String(line.orderLineId)} is not on order ${String(order.id)}.`,
                );
            }
        }
        return lines;
    }
}

// A cancelled fulfillment doesn't count, so cancelling one frees its quantity to be fulfilled again.
function unfulfilledLines(order: Order): OrderLineInput[] {
    const fulfilled = new Map<string, number>();
    for (const fulfillment of order.fulfillments ?? []) {
        if (fulfillment.state === 'Cancelled') {
            continue;
        }
        for (const line of fulfillment.lines ?? []) {
            const key = String(line.orderLineId);
            fulfilled.set(key, (fulfilled.get(key) ?? 0) + line.quantity);
        }
    }
    const lines: OrderLineInput[] = [];
    for (const line of order.lines) {
        const quantity = line.quantity - (fulfilled.get(String(line.id)) ?? 0);
        if (0 < quantity) {
            lines.push({ orderLineId: line.id, quantity });
        }
    }
    return lines;
}
