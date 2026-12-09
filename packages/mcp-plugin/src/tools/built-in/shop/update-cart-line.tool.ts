import { Injectable } from '@nestjs/common';
import { ID, OrderService, Permission, RequestContext } from '@vendure/core';
import { idSchema, int32Schema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpActiveOrderService } from '../active-order.service';
import { McpToolSerializerService } from '../serializer.service';

const updateCartLineInput = z
    .strictObject({
        orderLineId: idSchema.describe('Order line ID. Pass this or orderLineGroupId, not both.').optional(),
        orderLineGroupId: idSchema
            .describe(
                'Kit ID: the `group.id` of a line, or an id from the `lineGroups` of the cart. ' +
                    'The lines of a kit change only with the kit.',
            )
            .optional(),
        quantity: int32Schema
            .min(0)
            .describe('New quantity for the line or the kit, a whole number. 0 removes it.'),
    })
    .refine(input => (input.orderLineId != null) !== (input.orderLineGroupId != null), {
        message: 'Pass exactly one of orderLineId or orderLineGroupId.',
    });

type UpdateCartLineInput = z.infer<typeof updateCartLineInput>;

@McpTool({
    name: 'update_cart_line',
    toolset: 'shop',
    description:
        'Update the quantity of a cart line, or of a kit in the cart. A line of a kit (a line with a `group`) ' +
        'cannot change on its own: pass the orderLineGroupId of its kit.',
    keywords: [
        'change the quantity',
        'buy more of this one',
        'increase how many I want',
        'reduce the amount in my basket',
        'adjust item count',
        'update the number of this item',
    ],
    permissions: [Permission.Public],
    behavior: 'mutating',
    usesActiveOrder: true,
    inputSchema: updateCartLineInput,
})
@Injectable()
export class UpdateCartLineTool implements McpToolHandler<UpdateCartLineInput> {
    constructor(
        private readonly activeOrder: McpActiveOrderService,
        private readonly orderService: OrderService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: UpdateCartLineInput) {
        const order = await this.activeOrder.findOrThrow(ctx);
        const result =
            input.orderLineGroupId != null
                ? await this.orderService.adjustOrderLineGroup(
                      ctx,
                      order.id,
                      input.orderLineGroupId,
                      input.quantity,
                  )
                : await this.orderService.adjustOrderLine(
                      ctx,
                      order.id,
                      input.orderLineId as ID,
                      input.quantity,
                  );
        return await this.serializer.orderOrError(ctx, result);
    }
}
