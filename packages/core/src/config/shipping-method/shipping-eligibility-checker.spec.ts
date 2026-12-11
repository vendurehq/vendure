import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { CacheService } from '../../cache/index';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { Store } from '../../entity/store/store.entity';

import { ShippingEligibilityChecker } from './shipping-eligibility-checker';

describe('ShippingEligibilityChecker', () => {
    let cache: Map<string, unknown>;
    let cacheService: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        cache = new Map();
        cacheService = {
            get: vi.fn(async (key: string) => cache.get(key)),
            set: vi.fn(async (key: string, value: unknown) => {
                cache.set(key, value);
            }),
        };
    });

    async function createChecker(
        checkFn: (
            ctx: RequestContext,
            order: Order,
            args: Record<string, any>,
            method: ShippingMethod,
        ) => boolean,
        shouldRunCheckFn: (
            ctx: RequestContext,
            order: Order,
            args: Record<string, any>,
            method: ShippingMethod,
        ) => any = (_ctx, order) => order.shippingAddress ?? {},
    ) {
        const checker = new ShippingEligibilityChecker({
            code: 'shared-checker',
            description: [],
            args: { minimum: { type: 'int' } },
            check: checkFn,
            shouldRunCheck: shouldRunCheckFn,
        });
        await checker.init({
            get: (token: unknown) => (token === CacheService ? cacheService : undefined),
        } as any);
        return checker;
    }

    // The ShippingMethod constructor reads the global config, which a unit test does not set.
    function shippingMethod(input: Partial<ShippingMethod>): ShippingMethod {
        return input as ShippingMethod;
    }

    function createCtx(options: { sessionId?: string; storeId?: number; marketId?: number } = {}) {
        const store = options.storeId != null ? new Store({ id: options.storeId }) : undefined;
        const market =
            options.marketId != null
                ? new Market({ id: options.marketId, storeId: options.storeId })
                : undefined;
        return new RequestContext({
            apiType: 'shop',
            channel: new Channel({ id: options.storeId ?? 1 }),
            store,
            market,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
            session: options.sessionId != null ? ({ id: options.sessionId } as any) : undefined,
        });
    }

    it('skips checkFn on repeat calls with the same session, method, order, store, and market', async () => {
        const checkSpy = vi.fn(() => true);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 5 });

        expect(await checker.check(ctx, order, [], method)).toBe(true);
        expect(await checker.check(ctx, order, [], method)).toBe(true);
        expect(checkSpy).toHaveBeenCalledTimes(1);
    });

    it('reuses an ineligible result when the shouldRunCheck value is unchanged', async () => {
        const checkSpy = vi.fn(() => false);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 5 });

        expect(await checker.check(ctx, order, [], method)).toBe(false);
        expect(await checker.check(ctx, order, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(1);
    });

    it('re-runs checkFn when the shouldRunCheck value changes', async () => {
        const checkSpy = vi.fn((_ctx, checked: Order) => checked.shippingAddress?.countryCode === 'GB');
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 5 });

        expect(await checker.check(ctx, order, [], method)).toBe(true);
        order.shippingAddress = { countryCode: 'DE' };
        expect(await checker.check(ctx, order, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it('re-runs checkFn when the checker args change', async () => {
        const checkSpy = vi.fn((_ctx, _order, args: Record<string, any>) => args.minimum <= 50);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 5 });

        expect(await checker.check(ctx, order, [{ name: 'minimum', value: '100' }], method)).toBe(false);
        expect(await checker.check(ctx, order, [{ name: 'minimum', value: '50' }], method)).toBe(true);
        expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it('does not collide across different ShippingMethod ids sharing the same checker code', async () => {
        const checkSpy = vi.fn((_ctx, _order, _args, method: ShippingMethod) => method.id === 1);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const methodA = shippingMethod({ id: 1 });
        const methodB = shippingMethod({ id: 2 });

        expect(await checker.check(ctx, order, [], methodA)).toBe(true);
        expect(await checker.check(ctx, order, [], methodB)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it('does not collide across different Order ids in the same session', async () => {
        const checkSpy = vi.fn((_ctx, order: Order) => order.id === 100);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const method = shippingMethod({ id: 1 });
        const orderA = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const orderB = new Order({ id: 200, shippingAddress: { countryCode: 'GB' } });

        expect(await checker.check(ctx, orderA, [], method)).toBe(true);
        expect(await checker.check(ctx, orderB, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it('does not collide across different Store or Market ids', async () => {
        const checkSpy = vi.fn((ctx: RequestContext) => ctx.store?.id === 1 && ctx.market?.id === 10);
        const checker = await createChecker(checkSpy);
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 1 });

        const store1Market10 = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const store1Market20 = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 20 });
        const store2Market10 = createCtx({ sessionId: 'sess-1', storeId: 2, marketId: 10 });

        expect(await checker.check(store1Market10, order, [], method)).toBe(true);
        expect(await checker.check(store1Market20, order, [], method)).toBe(false);
        expect(await checker.check(store2Market10, order, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(3);
    });

    it('falls back to order.storeId and order.marketId when ctx has no store or market', async () => {
        const checkSpy = vi.fn((_ctx, order: Order) => order.marketId === 10);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1' });
        const method = shippingMethod({ id: 1 });
        const orderMarket10 = new Order({
            id: 100,
            storeId: 1,
            marketId: 10,
            shippingAddress: { countryCode: 'GB' },
        });
        const orderMarket20 = new Order({
            id: 100,
            storeId: 1,
            marketId: 20,
            shippingAddress: { countryCode: 'GB' },
        });

        expect(await checker.check(ctx, orderMarket10, [], method)).toBe(true);
        expect(await checker.check(ctx, orderMarket20, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it('bypasses the cache for a request without a session', async () => {
        const checkSpy = vi.fn(() => false);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ storeId: 1, marketId: 10 });
        const order = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const method = shippingMethod({ id: 1 });

        expect(await checker.check(ctx, order, [], method)).toBe(false);
        expect(await checker.check(ctx, order, [], method)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(2);
        expect(cacheService.set).not.toHaveBeenCalled();
    });

    it('bypasses the cache for unsaved mock orders or shipping methods without an id', async () => {
        const checkSpy = vi.fn(() => false);
        const checker = await createChecker(checkSpy);
        const ctx = createCtx({ sessionId: 'sess-1', storeId: 1, marketId: 10 });
        const unsavedOrder = new Order({ shippingAddress: { countryCode: 'GB' } });
        const savedOrder = new Order({ id: 100, shippingAddress: { countryCode: 'GB' } });
        const unsavedMethod = shippingMethod({});
        const savedMethod = shippingMethod({ id: 1 });

        expect(await checker.check(ctx, unsavedOrder, [], savedMethod)).toBe(false);
        expect(await checker.check(ctx, unsavedOrder, [], savedMethod)).toBe(false);
        expect(await checker.check(ctx, savedOrder, [], unsavedMethod)).toBe(false);
        expect(await checker.check(ctx, savedOrder, [], unsavedMethod)).toBe(false);
        expect(checkSpy).toHaveBeenCalledTimes(4);
        expect(cacheService.set).not.toHaveBeenCalled();
    });
});
