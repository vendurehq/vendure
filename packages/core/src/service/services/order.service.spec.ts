import { LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { UnpurchasableVariantError } from '../../common/error/errors';
import { Channel } from '../../entity/channel/channel.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Store } from '../../entity/store/store.entity';
import { OrderPricingRun } from '../helpers/order-pricing/order-pricing-runner';

import { OrderService, RepriceOrderInput } from './order.service';

// The reason each OrderService pricing path gives the OrderPricingStrategy
describe('OrderService pricing reasons', () => {
    function createContext() {
        return new RequestContext({
            apiType: 'admin',
            channel: new Channel({ id: 1, pricesIncludeTax: false }),
            store: new Store({ id: 1 }),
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

describe('OrderService DataLoader batching', () => {
    function createContext() {
        return new RequestContext({
            apiType: 'shop',
            channel: new Channel({ id: 1, pricesIncludeTax: false }),
            store: new Store({ id: 1 }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    it('checkOrderLines fans out getPurchasableStatus in a single tick so DataLoaders batch', async () => {
        const statusBatchFn = vi.fn(async (ids: readonly ID[]) =>
            ids.map(id =>
                id === 2
                    ? { isPurchasable: false, reason: 'OUT_OF_STOCK' as const }
                    : { isPurchasable: true },
            ),
        );
        const statusLoader = new DataLoader<ID, { isPurchasable: boolean; reason?: 'OUT_OF_STOCK' }>(
            statusBatchFn,
            { cache: false },
        );

        const variants = [
            new ProductVariant({ id: 1 }),
            new ProductVariant({ id: 2 }),
            new ProductVariant({ id: 3 }),
        ];
        const updateSpy = vi.fn(async () => undefined);

        const service = Object.create(OrderService.prototype) as OrderService;
        Object.assign(service, {
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            buyerIdentityService: { forCustomer: () => ({}) },
            buyerVisibilityService: { isVisible: vi.fn(async () => [1, 2, 3]) },
            connection: {
                findByIdsInChannel: vi.fn(async () => variants),
                getRepository: () => ({
                    find: vi.fn(async () => []),
                    update: updateSpy,
                }),
            },
            productVariantService: {
                getPurchasableStatus: (_ctx: RequestContext, variant: ProductVariant) =>
                    statusLoader.load(variant.id),
            },
        });

        const order = new Order({
            id: 1,
            lines: [
                new OrderLine({ id: 10, productVariantId: 1, quantity: 1, sellerId: null }),
                new OrderLine({ id: 11, productVariantId: 2, quantity: 1, sellerId: null }),
                new OrderLine({ id: 12, productVariantId: 3, quantity: 1, sellerId: null }),
            ],
        });

        const unpurchasable = await service.checkOrderLines(createContext(), order);

        expect(statusBatchFn).toHaveBeenCalledTimes(1);
        expect(statusBatchFn.mock.calls[0][0]).toEqual([1, 2, 3]);
        expect(unpurchasable.map(l => l.id)).toEqual([11]);
        expect(order.lines[1].notPurchasableReason).toBe('OUT_OF_STOCK');
        expect(updateSpy).toHaveBeenCalledTimes(1);
    });

    it('findUnpurchasableLine batches offer pricing & buyer pricing and returns the first failing line', async () => {
        const offerBatchFn = vi.fn(async (variants: readonly ProductVariant[]) => [...variants]);
        const offerLoader = new DataLoader<ProductVariant, ProductVariant>(offerBatchFn, { cache: false });

        const buyerPriceBatchFn = vi.fn(async (ids: readonly ID[]) => ids.map(id => id));
        const buyerPriceLoader = new DataLoader<ID, ID>(buyerPriceBatchFn, { cache: false });

        const service = Object.create(OrderService.prototype) as OrderService;
        Object.assign(service, {
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            productVariantService: {
                applyOfferPriceAndTax: (variant: ProductVariant) => offerLoader.load(variant),
                calculateBuyerPriceForOrder: async (_ctx: RequestContext, variant: ProductVariant) => {
                    await buyerPriceLoader.load(variant.id);
                    if (variant.id === 2) {
                        await new Promise(resolve => setTimeout(resolve, 15));
                        throw new UnpurchasableVariantError(2, 'NO_BUYER_PRICE');
                    }
                    if (variant.id === 3) {
                        // Fails faster than variant 2, but variant 2 is earlier in the list
                        throw new UnpurchasableVariantError(3, 'PRICE_MISSING');
                    }
                    return { price: 100, priceIncludesTax: false };
                },
            },
        });

        const order = new Order({ id: 1, storeId: 1, marketId: 1 });
        const lines = [
            { variant: new ProductVariant({ id: 1 }), quantity: 1 },
            { variant: new ProductVariant({ id: 2 }), quantity: 1 },
            { variant: new ProductVariant({ id: 3 }), quantity: 1 },
        ];

        const error = await (service as any).findUnpurchasableLine(createContext(), order, lines);

        // Both applyOfferPriceAndTax and calculateBuyerPriceForOrder batched into 1 call each
        expect(offerBatchFn).toHaveBeenCalledTimes(1);
        expect(offerBatchFn.mock.calls[0][0].map(v => v.id)).toEqual([1, 2, 3]);
        expect(buyerPriceBatchFn).toHaveBeenCalledTimes(1);
        expect(buyerPriceBatchFn.mock.calls[0][0]).toEqual([1, 2, 3]);
        // Exact error ordering preserved: variant 2 wins over faster-failing variant 3
        expect(error).toBeInstanceOf(UnpurchasableVariantError);
        expect(error?.productVariantId).toBe(2);
        expect(error?.reason).toBe('NO_BUYER_PRICE');
    });

    it('findUnpurchasableLine returns an earlier line UnpurchasableVariantError even if a later line rejects in applyOfferPriceAndTax', async () => {
        const service = Object.create(OrderService.prototype) as OrderService;
        Object.assign(service, {
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            productVariantService: {
                applyOfferPriceAndTax: async (variant: ProductVariant) => {
                    if (variant.id === 2) {
                        throw new Error('later offer failure');
                    }
                    return variant;
                },
                calculateBuyerPriceForOrder: async (_ctx: RequestContext, variant: ProductVariant) => {
                    if (variant.id === 1) {
                        throw new UnpurchasableVariantError(1, 'NO_BUYER_PRICE');
                    }
                    return { price: 100, priceIncludesTax: false };
                },
            },
        });

        const order = new Order({ id: 1, storeId: 1, marketId: 1 });
        const lines = [
            { variant: new ProductVariant({ id: 1 }), quantity: 1 },
            { variant: new ProductVariant({ id: 2 }), quantity: 1 },
        ];

        const error = await (service as any).findUnpurchasableLine(createContext(), order, lines);

        expect(error).toBeInstanceOf(UnpurchasableVariantError);
        expect(error?.productVariantId).toBe(1);
        expect(error?.reason).toBe('NO_BUYER_PRICE');
    });
});
