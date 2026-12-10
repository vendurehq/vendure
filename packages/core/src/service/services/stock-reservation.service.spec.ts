import { CurrencyCode, LanguageCode, OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Channel } from '../../entity/channel/channel.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Store } from '../../entity/store/store.entity';

import { StockReservationService } from './stock-reservation.service';

describe('StockReservationService DataLoader batching', () => {
    function createCtx() {
        return new RequestContext({
            apiType: 'shop',
            channel: new Channel({
                id: 1,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                outOfStockThreshold: 0,
            }),
            store: new Store({ id: 1, outOfStockThreshold: 0 }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    function createService() {
        const availableBatchFn = vi.fn(async (ids: readonly ID[]) =>
            ids.map(() => ({ stockOnHand: 20, stockAllocated: 0 })),
        );
        const availableLoader = new DataLoader<ID, { stockOnHand: number; stockAllocated: number }>(
            availableBatchFn,
            { cache: false },
        );

        const reservedBatchFn = vi.fn(async (ids: readonly ID[]) => ids.map(() => 2));
        const reservedLoader = new DataLoader<ID, number>(reservedBatchFn, { cache: false });

        const variants = [
            new ProductVariant({ id: 1, trackInventory: 'TRUE' as any, outOfStockThreshold: 0 }),
            new ProductVariant({ id: 2, trackInventory: 'TRUE' as any, outOfStockThreshold: 0 }),
            new ProductVariant({ id: 3, trackInventory: 'TRUE' as any, outOfStockThreshold: 0 }),
        ];

        const savedReservations: any[] = [];
        const service = Object.create(StockReservationService.prototype) as StockReservationService;
        Object.assign(service, {
            requestCache: new RequestContextCacheService(),
            configService: {
                orderOptions: {
                    stockReservationStrategy: {
                        getReservationExpiry: async () => new Date(Date.now() + 60_000),
                        getQuantityToReserve: async (_ctx: RequestContext, _order: Order, line: OrderLine) =>
                            line.quantity,
                    },
                },
            },
            connection: {
                getRepository: (_ctx: RequestContext, entity: unknown) => {
                    if (entity === ProductVariant) {
                        return { find: vi.fn(async () => variants) };
                    }
                    return {
                        find: vi.fn(async () => []),
                        insert: vi.fn(async (rows: any[]) => {
                            savedReservations.push(...rows);
                            return rows;
                        }),
                        delete: vi.fn(async () => undefined),
                        update: vi.fn(async () => undefined),
                    };
                },
            },
            stockLevelService: {
                getTrackedVariantIds: vi.fn(async (_ctx: RequestContext, ids: ID[]) => ids),
                lockStockLevelsForVariants: vi.fn(async () => undefined),
                getAvailableStock: (_ctx: RequestContext, variantId: ID) => availableLoader.load(variantId),
                hasUntrackedStock: async () => false,
                isKit: async () => true,
                getVariantComponents: async () => [
                    { productVariantId: 1, quantity: 2 },
                    { productVariantId: 2, quantity: 3 },
                ],
            },
            getReservedQuantity: (_ctx: RequestContext, variantId: ID) => reservedLoader.load(variantId),
        });

        return { service, availableBatchFn, reservedBatchFn, savedReservations };
    }

    it('batches getRemainingStock lookups under FOR UPDATE lock in updateOrderReservations', async () => {
        const { service, availableBatchFn, reservedBatchFn, savedReservations } = createService();
        const order = new Order({
            id: 10,
            type: OrderType.Regular,
            active: true,
            lines: [
                new OrderLine({ id: 101, productVariantId: 1, quantity: 5, sellerId: null }),
                new OrderLine({ id: 102, productVariantId: 2, quantity: 4, sellerId: null }),
                new OrderLine({ id: 103, productVariantId: 3, quantity: 3, sellerId: null }),
            ],
        });

        await service.updateOrderReservations(createCtx(), order);

        // All 3 variants batched in a single tick for both available stock and reserved quantity
        expect(availableBatchFn).toHaveBeenCalledTimes(1);
        expect(availableBatchFn.mock.calls[0][0]).toEqual([1, 2, 3]);
        expect(reservedBatchFn).toHaveBeenCalledTimes(1);
        expect(reservedBatchFn.mock.calls[0][0]).toEqual([1, 2, 3]);
        expect(savedReservations).toHaveLength(3);
    });

    it('batches kit component stock lookups in getSaleableStock', async () => {
        const { service, availableBatchFn, reservedBatchFn } = createService();
        const kitVariant = new ProductVariant({ id: 99 });

        const saleable = await service.getSaleableStock(createCtx(), kitVariant);

        // Each component has 20 - 0 - 0 - 2 = 18 saleable: min(floor(18/2), floor(18/3)) = min(9, 6) = 6
        expect(saleable).toBe(6);
        expect(availableBatchFn).toHaveBeenCalledTimes(1);
        expect(availableBatchFn.mock.calls[0][0]).toEqual([1, 2]);
        expect(reservedBatchFn).toHaveBeenCalledTimes(1);
        expect(reservedBatchFn.mock.calls[0][0]).toEqual([1, 2]);
    });
});
