import { ID } from '@vendure/common/lib/shared-types';
import { getMetadataArgsStorage } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { SearchItemCollection } from '../entities/search-item-collection.entity';
import { SearchItemFacet } from '../entities/search-item-facet.entity';

import { IndexerController } from './indexer.controller';
import { emptySearchIndexScope, SearchIndexScope } from './search-index-scope';

describe('Finding #13 — search entity indexes & batching', () => {
    it('defines a productVariantId index on SearchItemFacet and SearchItemCollection', () => {
        const indices = getMetadataArgsStorage().indices;
        const hasIndex = (target: unknown, col: string) =>
            indices.some(
                idx =>
                    idx.target === target &&
                    Array.isArray(idx.columns) &&
                    idx.columns.length === 1 &&
                    idx.columns[0] === col,
            );

        expect(hasIndex(SearchItemFacet, 'productVariantId')).toBe(true);
        expect(hasIndex(SearchItemCollection, 'productVariantId')).toBe(true);
    });

    it('loads each variant batch once before fanning out across Markets sharing a selection', async () => {
        const priceListEntryRows = [{ id: 101 }, { id: 102 }];
        const priceListQb = {
            select: vi.fn().mockReturnThis(),
            distinct: vi.fn().mockReturnThis(),
            where: vi.fn().mockReturnThis(),
            getRawMany: vi.fn().mockResolvedValue(priceListEntryRows),
        };
        const connection = {
            getRepository: (_ctx: unknown, entity: unknown) => {
                if (entity === PriceListEntry) {
                    return { createQueryBuilder: () => priceListQb };
                }
                throw new Error(`Unexpected repository: ${String(entity)}`);
            },
        };
        const requestContextService = {
            deserialize: vi.fn().mockResolvedValue({}),
        };

        const controller = new IndexerController(
            connection as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            requestContextService as any,
            {} as any,
            {},
        );

        // The controller keeps these two steps private
        const internals = controller as unknown as {
            getVariants(...args: unknown[]): Promise<ProductVariant[]>;
            saveVariants(...args: unknown[]): Promise<void>;
        };
        const getVariantsSpy = vi
            .spyOn(internals, 'getVariants')
            .mockResolvedValue([new ProductVariant({ id: 101 }), new ProductVariant({ id: 102 })]);
        const saveVariantsSpy = vi.spyOn(internals, 'saveVariants').mockResolvedValue(undefined);

        const scope: SearchIndexScope = {
            ...emptySearchIndexScope(),
            selections: [{ productIds: [], variantIds: [], priceListIds: [50] }],
            markets: [
                { marketId: 11, storeId: 1, variants: 0 },
                { marketId: 12, storeId: 1, variants: 0 },
                { marketId: 21, storeId: 2, variants: 0 },
            ],
        };

        await controller.updateScope({ ctx: {} as any, scope });

        // priceListIds resolved once, variants loaded once, and fanned out across all 3 Markets
        expect(priceListQb.getRawMany).toHaveBeenCalledTimes(1);
        expect(getVariantsSpy).toHaveBeenCalledTimes(1);
        expect(getVariantsSpy).toHaveBeenCalledWith(expect.anything(), {
            productVariantIds: ['101', '102'],
        });
        expect(saveVariantsSpy).toHaveBeenCalledTimes(1);
        expect(saveVariantsSpy).toHaveBeenCalledWith(expect.anything(), expect.any(Array), {
            prices: { storeIds: ['1', '2'], marketIds: [11, 12, 21] as ID[] },
        });
    });
});
