import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PriceListEntry } from '../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { EntityLoaderService } from '../helpers/entity-loader/entity-loader.service';

import { PriceListService } from './price-list.service';

describe('PriceListService DataLoader batching', () => {
    it('batches getMarketIds, getTargets, getEntryVariant, and getEntryPriceList via DataLoader', async () => {
        const priceListFind = vi
            .fn()
            .mockResolvedValue([
                new PriceList({ id: 10, ownerStoreId: 1, markets: [{ id: 100 }] }),
                new PriceList({ id: 11, ownerStoreId: 1, markets: [{ id: 101 }, { id: 102 }] }),
            ]);
        const targetFind = vi
            .fn()
            .mockResolvedValue([
                new PriceListTarget({ priceListId: 10, type: 'public', targetId: '' }),
                new PriceListTarget({ priceListId: 11, type: 'customer', targetId: '5' }),
            ]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === PriceList) return { find: priceListFind };
                if (entity === PriceListTarget) return { find: targetFind };
                throw new Error('unexpected entity');
            },
        };
        const productVariantService = {
            findByIds: vi.fn((_ctx: RequestContext, ids: ID[]) =>
                Promise.resolve(
                    ids.map(
                        id =>
                            new ProductVariant({
                                id,
                                deletedAt: String(id) === '203' ? new Date() : null,
                            }),
                    ),
                ),
            ),
        };
        const requestContextCache = new RequestContextCacheService();
        const service = new PriceListService(
            {} as any,
            connection as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            productVariantService as any,
            {} as any,
            requestContextCache,
            new EntityLoaderService(connection as any, requestContextCache),
            {} as any,
        );
        const ctx = {
            apiType: 'admin',
            storeId: 1,
            store: { id: 1 },
            isGlobal: false,
            isSellerContext: false,
        } as unknown as RequestContext;

        const [m1, m2, t1, t2, v1, v2, vDeleted, pl1, pl2] = await Promise.all([
            service.getMarketIds(ctx, new PriceList({ id: 10 })),
            service.getMarketIds(ctx, new PriceList({ id: 11 })),
            service.getTargets(ctx, new PriceList({ id: 10 })),
            service.getTargets(ctx, new PriceList({ id: 11 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 201 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 202 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 203 })),
            service.getEntryPriceList(ctx, new PriceListEntry({ priceListId: 10 })),
            service.getEntryPriceList(ctx, new PriceListEntry({ priceListId: 11 })),
        ]);

        expect(m1).toEqual([100]);
        expect(m2).toEqual([101, 102]);
        expect(t1.map(t => t.type)).toEqual(['public']);
        expect(t2.map(t => t.type)).toEqual(['customer']);
        expect(v1?.id).toBe(201);
        expect(v2?.id).toBe(202);
        expect(vDeleted).toBeUndefined();
        expect(pl1?.id).toBe(10);
        expect(pl2?.id).toBe(11);
        expect(priceListFind).toHaveBeenCalledTimes(2); // 1 for marketIds, 1 for entryPriceList
        expect(targetFind).toHaveBeenCalledTimes(1);
        expect(productVariantService.findByIds).toHaveBeenCalledTimes(1);
    });
});
