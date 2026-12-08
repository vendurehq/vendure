import { LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { Store } from '../../entity/store/store.entity';
import { OrderPricingRun } from '../helpers/order-pricing/order-pricing-runner';

import { OrderService, RepriceOrderInput } from './order.service';

// The reason each OrderService pricing path gives the OrderPricingStrategy
describe('OrderService pricing reasons', () => {
    function createContext() {
        return new RequestContext({
            apiType: 'admin',
            store: new Store({ id: 1 }),
            market: new Market({ id: 1, storeId: 1, pricesIncludeTax: false }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    function createOrder(type = OrderType.Regular) {
        return new Order({
            id: 1,
            type,
            active: true,
            state: 'AddingItems',
            lines: [],
            shippingLines: [],
            surcharges: [],
        });
    }

    /** An OrderService with stubs for everything `repriceOrder` reaches, recording each run. */
    function createService() {
        const runs: OrderPricingRun[] = [];
        const repository = {
            find: async () => [],
            findOne: async () => createOrder(),
            save: async (entity: unknown) => entity,
            update: async () => undefined,
        };
        const service = Object.create(OrderService.prototype) as OrderService;
        Object.assign(service, {
            connection: {
                getRepository: () => repository,
                withTransaction: (ctx: RequestContext, work: (txCtx: RequestContext) => unknown) => work(ctx),
                lockRow: async () => undefined,
            },
            configService: {
                orderOptions: {
                    orderRecalculationStrategy: { shouldRecalculate: async () => true },
                    orderPricingStrategy: {},
                },
            },
            promotionService: {
                getActivePromotionsForOrder: async () => [],
                getActivePromotionsOnOrder: async () => [],
                runPromotionSideEffects: async () => undefined,
            },
            requestCache: { get: async () => new Set() },
            orderPricingRunner: {
                priceAndStore: async (_ctx: RequestContext, _order: Order, run: OrderPricingRun) => {
                    runs.push(run);
                },
            },
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            stockReservationService: { updateOrderReservations: async () => undefined },
            applyChangesToShippingLines: async () => undefined,
            getOrderOrThrow: async () => createOrder(),
            findOne: async () => createOrder(),
            findOneWithPricedLines: async () => createOrder(),
        });
        return { service, runs };
    }

    it('repriceOrder passes the given reason', async () => {
        const { service, runs } = createService();
        await service.repriceOrder(createContext(), createOrder(), { reason: 'checkout' });
        expect(runs.map(r => r.reason)).toEqual(['checkout']);
    });

    it('the deprecated applyPriceAdjustments prices as a cart change', async () => {
        const { service, runs } = createService();
        const spy = vi.spyOn(service, 'repriceOrder');
        const order = createOrder();
        await service.applyPriceAdjustments(createContext(), order, order.lines, undefined, {
            recalculateShipping: false,
        });
        expect(spy.mock.calls[0][2]).toEqual<RepriceOrderInput>({
            reason: 'cart',
            changedLines: order.lines,
            relations: undefined,
            options: { recalculateShipping: false },
        });
        expect(runs.map(r => r.reason)).toEqual(['cart']);
    });

    it('applyPriceAdjustmentsIfStale prices a stale cart as a recalculation, keeping its shipping', async () => {
        const { service, runs } = createService();
        await service.applyPriceAdjustmentsIfStale(createContext(), createOrder());
        expect(runs).toHaveLength(1);
        expect(runs[0].reason).toBe('recalculation');
        expect(runs[0].options).toEqual({ recalculateShipping: false, recalculateShippingPromotions: true });
    });

    it('prices a seller Order as a split run that keeps its prices and discounts', async () => {
        const { service, runs } = createService();
        await service.repriceOrder(createContext(), createOrder(OrderType.Seller), { reason: 'cart' });
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({
            reason: 'split',
            priceLines: false,
            promotions: [],
            options: {
                recalculateShipping: false,
                recalculateShippingPromotions: false,
                freezePromotions: true,
            },
        });
    });

    it('ignores options that would recalculate the shipping or the discounts of a seller Order', async () => {
        const { service, runs } = createService();
        await service.repriceOrder(createContext(), createOrder(OrderType.Seller), {
            reason: 'split',
            options: {
                recalculateShipping: true,
                recalculateShippingPromotions: true,
                freezePromotions: false,
            },
        });
        expect(runs[0].options).toEqual({
            recalculateShipping: false,
            recalculateShippingPromotions: false,
            freezePromotions: true,
        });
    });

    it('passes the previous values to the run', async () => {
        const { service, runs } = createService();
        const previous = { lines: [] };
        await service.repriceOrder(createContext(), createOrder(OrderType.Seller), {
            reason: 'split',
            previous,
        });
        expect(runs[0].previous).toBe(previous);
    });
});
