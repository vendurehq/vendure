import { EntityNotFoundError } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { DeletePaymentMethodTool } from './delete-payment-method.tool';

function build(found: unknown) {
    const paymentMethodService = {
        findOne: vi.fn(() => Promise.resolve(found)),
        delete: vi.fn(() => Promise.resolve({ result: 'DELETED' })),
    };
    return {
        tool: new DeletePaymentMethodTool(paymentMethodService as any),
        paymentMethodService,
    };
}

describe('delete_payment_method', () => {
    it('describes and deletes a payment method of the active store', async () => {
        const { tool, paymentMethodService } = build({ id: 4, code: 'card', name: 'Card' });
        const ctx = { store: { id: 1, code: 'default' } } as any;

        expect(await tool.describe(ctx, { id: 4 })).toBe(
            'Delete payment method "Card" (code card, id 4).',
        );
        expect(await tool.execute(ctx, { id: 4 })).toEqual({ result: 'DELETED', message: null });
        expect(paymentMethodService.findOne).toHaveBeenCalledWith(ctx, 4);
        expect(paymentMethodService.delete).toHaveBeenCalledWith(ctx, 4);
    });

    it('throws EntityNotFoundError when the payment method is not in the active store', async () => {
        const { tool, paymentMethodService } = build(undefined);
        const ctx = { store: { id: 2, code: 'eu' } } as any;

        await expect(tool.describe(ctx, { id: 4 })).rejects.toThrow(EntityNotFoundError);
        await expect(tool.execute(ctx, { id: 4 })).rejects.toThrow(EntityNotFoundError);
        expect(paymentMethodService.delete).not.toHaveBeenCalled();
    });
});
