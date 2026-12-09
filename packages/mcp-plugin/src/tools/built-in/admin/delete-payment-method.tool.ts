import { Injectable } from '@nestjs/common';
import { EntityNotFoundError, PaymentMethodService, Permission, RequestContext } from '@vendure/core';
import { idSchema, McpTool, McpToolHandler } from '@vendure/mcp-sdk';
import { z } from 'zod';

import { deletionResult } from './deletion-result';

const deletePaymentMethodInput = z.strictObject({
    id: idSchema.describe('Payment method ID.'),
});

type DeletePaymentMethodToolInput = z.infer<typeof deletePaymentMethodInput>;

@McpTool({
    name: 'delete_payment_method',
    toolset: 'admin',
    description: 'Delete a payment method of the active store.',
    keywords: [
        'delete a payment method',
        'remove a payment provider for good',
        'delete a payment option',
        'drop cash on delivery',
        'permanently remove a payment method',
        'delete a payment gateway setup',
    ],
    permissions: [Permission.DeleteSettings, Permission.DeletePaymentMethod],
    behavior: 'destructive',
    inputSchema: deletePaymentMethodInput,
})
@Injectable()
export class DeletePaymentMethodTool implements McpToolHandler<DeletePaymentMethodToolInput> {
    constructor(private readonly paymentMethodService: PaymentMethodService) {}

    async describe(ctx: RequestContext, input: DeletePaymentMethodToolInput) {
        const method = await this.findMethod(ctx, input.id);
        return `Delete payment method "${method.name}" (code ${method.code}, id ${method.id}).`;
    }

    async execute(ctx: RequestContext, input: DeletePaymentMethodToolInput) {
        await this.findMethod(ctx, input.id);
        return deletionResult(
            await this.paymentMethodService.delete(ctx, input.id),
            `Payment method ${input.id}`,
        );
    }

    private async findMethod(ctx: RequestContext, id: DeletePaymentMethodToolInput['id']) {
        const method = await this.paymentMethodService.findOne(ctx, id);
        if (!method) {
            throw new EntityNotFoundError('PaymentMethod', id);
        }
        return method;
    }
}
