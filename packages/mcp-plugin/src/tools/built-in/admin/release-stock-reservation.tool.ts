import { Injectable } from '@nestjs/common';
import { EntityNotFoundError, Permission, RequestContext, StockReservationService } from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { deletionResult } from './deletion-result';

const releaseStockReservationInput = z.strictObject({
    id: idSchema.describe('Stock reservation ID, from list_stock_reservations.'),
});

type ReleaseStockReservationInput = z.infer<typeof releaseStockReservationInput>;

@McpTool({
    name: 'release_stock_reservation',
    toolset: 'admin',
    description:
        'Release a stock reservation, so that its units can be sold again. The reservation of an active cart comes back when the cart changes next, if there is stock.',
    keywords: [
        'free reserved stock',
        'release a cart hold',
        'remove a stock hold',
        'unreserve stock',
        'make held stock available',
        'cancel a reservation',
    ],
    permissions: [Permission.UpdateProduct],
    behavior: 'destructive',
    inputSchema: releaseStockReservationInput,
})
@Injectable()
export class ReleaseStockReservationTool implements McpToolHandler<ReleaseStockReservationInput> {
    constructor(private readonly stockReservationService: StockReservationService) {}

    async describe(ctx: RequestContext, input: ReleaseStockReservationInput) {
        const reservation = await this.stockReservationService.findOne(ctx, input.id);
        if (!reservation) {
            throw new EntityNotFoundError('StockReservation', input.id);
        }
        const owner = reservation.orderId
            ? `order ${String(reservation.orderId)}`
            : `hold "${reservation.holder ?? ''}"`;
        return (
            `Release the reservation ${String(reservation.id)} of ${reservation.quantity} unit(s) of variant ` +
            `${String(reservation.productVariantId)}, held by ${owner} until ${reservation.expiresAt.toISOString()}.`
        );
    }

    async execute(ctx: RequestContext, input: ReleaseStockReservationInput) {
        return deletionResult(
            await this.stockReservationService.release(ctx, input.id),
            `Stock reservation ${input.id}`,
        );
    }
}
