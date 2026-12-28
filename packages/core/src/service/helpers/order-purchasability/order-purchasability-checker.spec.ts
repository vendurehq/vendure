import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, UnpurchasableVariantError } from '../../../common/error/errors';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Store } from '../../../entity/store/store.entity';

import { OrderPurchasabilityChecker } from './order-purchasability-checker';

describe('OrderPurchasabilityChecker DataLoader batching', () => {
    function createContext() {
        return new RequestContext({
            apiType: 'shop',
            store: new Store({ id: 1 }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    it('checkLines fans out getPurchasableStatus in a single tick so DataLoaders batch', async () => {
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

        const service = Object.create(OrderPurchasabilityChecker.prototype) as OrderPurchasabilityChecker;
        Object.assign(service, {
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            buyerIdentityService: { forCustomer: () => ({}) },
            buyerVisibilityService: { isVisible: vi.fn(async () => [1, 2, 3]) },
            connection: {
                findByIdsInStore: vi.fn(async () => variants),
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

        const unpurchasable = await service.checkLines(createContext(), order, order.lines);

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

        const service = Object.create(OrderPurchasabilityChecker.prototype) as OrderPurchasabilityChecker;
        Object.assign(service, {
            requestContextService: { forOrderMarket: async (ctx: RequestContext) => ctx },
            productVariantService: {
                applyOfferPriceAndTax: (variant: ProductVariant) => offerLoader.load(variant),
                calculateBuyerPriceForOrder: async (_ctx: RequestContext, variant: ProductVariant) => {
                    await buyerPriceLoader.load(variant.id);
                    if (variant.id === 2) {
                        await new Promise(resolve => setTimeout(resolve, 15));
                        throw new UnpurchasableVariantError(2, 'PRICE_ON_REQUEST');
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

        const error = await service.findUnpurchasableLine(createContext(), order, lines);

        // Both applyOfferPriceAndTax and calculateBuyerPriceForOrder batched into 1 call each
        expect(offerBatchFn).toHaveBeenCalledTimes(1);
        expect(offerBatchFn.mock.calls[0][0].map(v => v.id)).toEqual([1, 2, 3]);
        expect(buyerPriceBatchFn).toHaveBeenCalledTimes(1);
        expect(buyerPriceBatchFn.mock.calls[0][0]).toEqual([1, 2, 3]);
        // Exact error ordering preserved: variant 2 wins over faster-failing variant 3
        expect(error).toBeInstanceOf(UnpurchasableVariantError);
        expect(error?.productVariantId).toBe(2);
        expect(error?.reason).toBe('PRICE_ON_REQUEST');
    });

    it('findUnpurchasableLine returns an earlier line UnpurchasableVariantError even if a later line rejects in applyOfferPriceAndTax', async () => {
        const service = Object.create(OrderPurchasabilityChecker.prototype) as OrderPurchasabilityChecker;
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
                        throw new UnpurchasableVariantError(1, 'PRICE_ON_REQUEST');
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

        const error = await service.findUnpurchasableLine(createContext(), order, lines);

        expect(error).toBeInstanceOf(UnpurchasableVariantError);
        expect(error?.productVariantId).toBe(1);
        expect(error?.reason).toBe('PRICE_ON_REQUEST');
    });
});

describe('OrderPurchasabilityChecker.findVariantToAdd()', () => {
    // Variant 5 is in Store 2 only. The fake reads the Store as getEntityOrThrow() does.
    function createChecker() {
        const getEntityOrThrow = vi.fn(async (_ctx: RequestContext, _type: unknown, id: ID, options: any) => {
            if (options.storeId != null && options.storeId !== 2) {
                throw new EntityNotFoundError('ProductVariant', id);
            }
            return new ProductVariant({ id });
        });
        const checker = Object.create(OrderPurchasabilityChecker.prototype) as OrderPurchasabilityChecker;
        Object.assign(checker, { connection: { getEntityOrThrow } });
        return { checker, getEntityOrThrow };
    }

    // A request in Store 1, which would find the variant in its own Store or in none
    const ctx = new RequestContext({
        apiType: 'admin',
        store: new Store({ id: 1 }),
        authorizedAsOwnerOnly: false,
        languageCode: LanguageCode.en,
        isAuthorized: true,
    });

    it("finds the shop's own offer in the Store of the Order, whatever the Store of the request", async () => {
        const { checker } = createChecker();

        await expect(checker.findVariantToAdd(ctx, { storeId: 2 }, 5)).resolves.toEqual(
            new ProductVariant({ id: 5 }),
        );
        await expect(checker.findVariantToAdd(ctx, { storeId: 3 }, 5)).resolves.toBeUndefined();
    });

    it("does not limit a Seller's offer to the Store, as its Listing does", async () => {
        const { checker, getEntityOrThrow } = createChecker();

        await expect(checker.findVariantToAdd(ctx, { storeId: 3 }, 5, 7)).resolves.toBeDefined();
        expect(getEntityOrThrow.mock.calls[0][3]).not.toHaveProperty('storeId');
    });
});
