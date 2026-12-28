import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Customer } from '../../entity/customer/customer.entity';

import { DefaultCustomerImpersonationStrategy } from './default-customer-impersonation-strategy';

describe('DefaultCustomerImpersonationStrategy', () => {
    const ctx = RequestContext.empty();
    const input = { code: 'abc123', customer: new Customer({ id: 1 }), expiresAt: new Date(0) };

    it('returns no storefront URL without the getStorefrontUrl option', async () => {
        const strategy = new DefaultCustomerImpersonationStrategy();

        expect(await strategy.getStorefrontUrl(ctx, input)).toBeUndefined();
    });

    it('returns the URL of the getStorefrontUrl option, called with the context and the input', async () => {
        const getStorefrontUrl = vi.fn(
            (_ctx: RequestContext, { code }: { code: string }) =>
                `https://shop.example.com/impersonate#code=${code}`,
        );
        const strategy = new DefaultCustomerImpersonationStrategy({ getStorefrontUrl });

        expect(await strategy.getStorefrontUrl(ctx, input)).toBe(
            'https://shop.example.com/impersonate#code=abc123',
        );
        expect(getStorefrontUrl).toHaveBeenCalledWith(ctx, input);
    });
});
