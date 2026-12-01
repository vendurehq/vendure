import { LanguageCode } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { OrderPriceResult, OrderPricingStrategy } from '../../../config/order/order-pricing-strategy';
import { Channel } from '../../../entity/channel/channel.entity';
import { Order } from '../../../entity/order/order.entity';

import { OrderPricingValidationError } from './order-price-snapshot';
import { OrderPricingRunner } from './order-pricing-runner';

describe('OrderPricingRunner', () => {
    let calls = 0;
    let fingerprints: string[] = [];
    let nextResult: Partial<OrderPriceResult> = {};
    const strategy: OrderPricingStrategy = {
        priceOrder: (ctx, input) => {
            calls++;
            fingerprints.push(input.fingerprint);
            return Promise.resolve({
                lines: [],
                shippingLines: [],
                surcharges: [],
                promotions: [],
                status: 'final',
                ...nextResult,
            });
        },
    };
    const runner = new OrderPricingRunner({
        orderOptions: { orderPricingStrategy: strategy },
    } as unknown as ConfigService);
    const run = {
        changedLineIds: [],
        reason: 'cart' as const,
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

    function createOrder(couponCodes: string[] = [], id = 1) {
        return new Order({ id, lines: [], shippingLines: [], surcharges: [], couponCodes });
    }

    function reset() {
        calls = 0;
        fingerprints = [];
        nextResult = {};
    }

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    describe('request cache (RFC OSS-1571, 6.2)', () => {
        it('hits: prices an order once per fingerprint per request, across copies of the context', async () => {
            reset();
            const ctx = createContext({});
            const first = await runner.priceOrder(ctx, createOrder(), run);
            const second = await runner.priceOrder(ctx.copy(), createOrder(), run);
            expect(calls).toBe(1);
            expect(second).toBe(first);
            expect(first.snapshot.totalWithTax).toBe(0);
        });

        it('misses when the intent changes', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, createOrder(), run);
            await runner.priceOrder(ctx, createOrder(['SUMMER']), run);
            await runner.priceOrder(ctx, createOrder(), { ...run, reason: 'checkout' });
            expect(calls).toBe(3);
            expect(new Set(fingerprints).size).toBe(3);
        });

        it('misses for another order with the same intent', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, createOrder([], 1), run);
            await runner.priceOrder(ctx, createOrder([], 2), run);
            expect(calls).toBe(2);
        });

        it("misses across requests, and doesn't cache without a request", async () => {
            reset();
            await runner.priceOrder(createContext({}), createOrder(), run);
            await runner.priceOrder(createContext({}), createOrder(), run);
            const noRequest = createContext();
            await runner.priceOrder(noRequest, createOrder(), run);
            await runner.priceOrder(noRequest, createOrder(), run);
            expect(calls).toBe(4);
        });

        it("doesn't cache a run with a strategy other than the configured one", async () => {
            reset();
            const ctx = createContext({});
            const other: OrderPricingStrategy = { priceOrder: (c, input) => strategy.priceOrder(c, input) };
            await runner.priceOrder(ctx, createOrder(), run, other);
            await runner.priceOrder(ctx, createOrder(), run, other);
            expect(calls).toBe(2);
        });
    });

    it('throws OrderPricingValidationError and caches nothing when the result breaks an invariant', async () => {
        reset();
        const ctx = createContext({});
        nextResult = {
            surcharges: [
                {
                    surchargeId: 1,
                    type: 'surcharge',
                    description: 'fee',
                    sku: 'FEE',
                    price: 100.5,
                    priceWithTax: 120,
                    taxLines: [],
                },
            ],
        };
        await expect(runner.priceOrder(ctx, createOrder(), run)).rejects.toBeInstanceOf(
            OrderPricingValidationError,
        );
        await expect(runner.priceOrder(ctx, createOrder(), run)).rejects.toBeInstanceOf(
            OrderPricingValidationError,
        );
        expect(calls).toBe(2);
    });
});
