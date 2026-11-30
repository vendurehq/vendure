import { LanguageCode } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { OrderPricingStrategy } from '../../../config/order/order-pricing-strategy';
import { Channel } from '../../../entity/channel/channel.entity';
import { Order } from '../../../entity/order/order.entity';

import { OrderPricingRunner } from './order-pricing-runner';

describe('OrderPricingRunner request cache (RFC OSS-1571, 6.2)', () => {
    let calls = 0;
    const strategy: OrderPricingStrategy = {
        priceOrder: () => {
            calls++;
            return Promise.resolve({
                lines: [],
                shippingLines: [],
                surcharges: [],
                promotions: [],
                status: 'final',
            });
        },
    };
    const runner = new OrderPricingRunner({
        orderOptions: { orderPricingStrategy: strategy },
    } as unknown as ConfigService);
    const run = {
        changedLineIds: [],
        reason: 'cart-change' as const,
        options: {},
        promotions: [],
    };

    function createContext(req?: object) {
        return new RequestContext({
            req: req as any,
            apiType: 'shop',
            channel: new Channel({ id: 1, pricesIncludeTax: false }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    function createOrder(couponCodes: string[] = []) {
        return new Order({ id: 1, lines: [], shippingLines: [], surcharges: [], couponCodes });
    }

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it('prices an order once per fingerprint per request, across copies of the context', async () => {
        calls = 0;
        const ctx = createContext({});
        await runner.priceOrder(ctx, createOrder(), run);
        await runner.priceOrder(ctx.copy(), createOrder(), run);
        expect(calls).toBe(1);
        const repriced = createOrder();
        await runner.priceOrder(ctx.copy(), repriced, run);
        expect(repriced.pricingStatus).toBe('final');
        expect(repriced.totalWithTax).toBe(0);
    });

    it('prices again when the intent changes', async () => {
        calls = 0;
        const ctx = createContext({});
        await runner.priceOrder(ctx, createOrder(), run);
        await runner.priceOrder(ctx, createOrder(['SUMMER']), run);
        expect(calls).toBe(2);
    });

    it("doesn't cache across requests, or without a request", async () => {
        calls = 0;
        await runner.priceOrder(createContext({}), createOrder(), run);
        await runner.priceOrder(createContext({}), createOrder(), run);
        const noRequest = createContext();
        await runner.priceOrder(noRequest, createOrder(), run);
        await runner.priceOrder(noRequest, createOrder(), run);
        expect(calls).toBe(4);
    });
});
