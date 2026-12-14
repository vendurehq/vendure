import { Injectable } from '@nestjs/common';
import { OrderService, Permission, RequestContext } from '@vendure/core';
import { McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpActiveOrderService, NO_CART_MESSAGE } from '../active-order.service';
import { McpToolSerializerService } from '../serializer.service';

const getEligibleShippingMethodsInput = z.strictObject({});

@McpTool({
    name: 'get_eligible_shipping_methods',
    toolset: 'shop',
    description:
        'List shipping methods eligible for the active cart. Each lists its options, cheapest first; ' +
        'a method with more than one option (e.g. several carrier services) needs the chosen ' +
        "option's code passed to set_shipping_method, otherwise the cheapest is used.",
    keywords: [
        'delivery options',
        'how will my order ship',
        'available shipping choices',
        'postage options for my basket',
        'ways to get my order delivered',
        'which couriers can I use',
    ],
    permissions: [Permission.Public],
    behavior: 'readonly',
    usesActiveOrder: true,
    inputSchema: getEligibleShippingMethodsInput,
})
@Injectable()
export class GetEligibleShippingMethodsTool implements McpToolHandler<Record<string, never>> {
    constructor(
        private readonly activeOrder: McpActiveOrderService,
        private readonly orderService: OrderService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext) {
        const order = await this.activeOrder.find(ctx);
        if (!order) return { methods: [], message: NO_CART_MESSAGE };
        const quotes = await this.orderService.getEligibleShippingMethods(ctx, order.id);
        // The currency comes from the order because a quote does not carry one.
        return {
            methods: quotes.map(quote => this.serializer.shippingQuote(ctx, quote, order.currencyCode)),
        };
    }
}
