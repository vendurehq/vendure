import { Injectable } from '@nestjs/common';
import {
    Permission,
    ProductVariantService,
    RequestContext,
    StockReservationService,
    UserInputError,
} from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { McpToolSerializerService } from '../serializer.service';

const listStockReservationsInput = z.strictObject({
    variantId: idSchema.describe('Product variant ID.'),
});

type ListStockReservationsInput = z.infer<typeof listStockReservationsInput>;

@McpTool({
    name: 'list_stock_reservations',
    toolset: 'admin',
    description:
        'List the active stock reservations of a product variant: the units which carts and other holds keep until they expire, soonest to expire first.',
    keywords: [
        'which carts hold this item',
        'reserved stock',
        'why is this out of stock',
        'stock held in carts',
        'stock holds',
        'reserved quantity',
    ],
    permissions: [Permission.ReadProduct],
    behavior: 'readonly',
    inputSchema: listStockReservationsInput,
})
@Injectable()
export class ListStockReservationsTool implements McpToolHandler<ListStockReservationsInput> {
    constructor(
        private readonly productVariantService: ProductVariantService,
        private readonly stockReservationService: StockReservationService,
        private readonly serializer: McpToolSerializerService,
    ) {}

    async execute(ctx: RequestContext, input: ListStockReservationsInput) {
        // Reservations are kept per variant across all channels, so the variant's channel is checked here.
        const variant = await this.productVariantService.findOne(ctx, input.variantId, []);
        if (!variant) {
            throw new UserInputError(
                `Product variant ${input.variantId} is not available in the active channel.`,
            );
        }
        const reservations = await this.stockReservationService.getActiveReservationsForVariant(
            ctx,
            input.variantId,
        );
        return {
            stockReservations: reservations.map(reservation => this.serializer.stockReservation(reservation)),
        };
    }
}
