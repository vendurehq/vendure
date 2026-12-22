import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { OfferEntityResolver } from '../../api/resolvers/entity/offer-entity.resolver';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { getStoreIdsOf } from '../../connection/scope/store-catalog-membership';
import { Market } from '../../entity/market/market.entity';
import { PriceListEntry } from '../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { SellerTaxOrigin } from '../../entity/seller/seller-tax-origin.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { EntityLoaderService } from '../helpers/entity-loader/entity-loader.service';
import { BasePriceService } from '../helpers/price-list/base-price.service';

import { BuyerVisibilityService } from './buyer-visibility.service';
import { SellerService } from './seller.service';
import { StockLocationService } from './stock-location.service';

describe('Finding #14 — DataLoader batching, caching & IN chunking', () => {
    it('batches OfferEntityResolver.seller via request-scoped DataLoader', async () => {
        const find = vi.fn().mockResolvedValue([new Seller({ id: 1 }), new Seller({ id: 2 })]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === Seller) return { find };
                throw new Error('unexpected entity');
            },
        };
        const resolver = new OfferEntityResolver(
            {} as any,
            {} as any,
            {} as any,
            new EntityLoaderService(connection as any, new RequestContextCacheService()),
        );
        const ctx = {} as RequestContext;

        const [s1, s2, s3] = await Promise.all([
            resolver.seller(ctx, { sellerId: 1 } as any),
            resolver.seller(ctx, { sellerId: 2 } as any),
            resolver.seller(ctx, { sellerId: null } as any),
        ]);

        expect(s1?.id).toBe(1);
        expect(s2?.id).toBe(2);
        expect(s3).toBeUndefined();
        expect(find).toHaveBeenCalledTimes(1);
    });

    it('batches SellerService.getTaxOriginCountryCode across multiple Sellers', async () => {
        const taxOriginFind = vi.fn().mockResolvedValue([{ sellerId: 1, countryCode: 'DE' }]);
        const sellerFind = vi.fn().mockResolvedValue([{ id: 2, countryCode: 'FR' }]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === SellerTaxOrigin) return { find: taxOriginFind };
                if (entity === Seller) return { find: sellerFind };
                throw new Error('unexpected entity');
            },
        };
        const service = new SellerService(
            connection as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            new RequestContextCacheService(),
            {} as any,
            {} as any,
            {} as any,
        );
        const ctx = { market: { id: 10 } } as unknown as RequestContext;

        const [c1, c2, c3] = await Promise.all([
            service.getTaxOriginCountryCode(ctx, 1),
            service.getTaxOriginCountryCode(ctx, 2),
            service.getTaxOriginCountryCode(ctx, 3),
        ]);

        expect(c1).toBe('DE');
        expect(c2).toBe('FR');
        expect(c3).toBeUndefined();
        expect(taxOriginFind).toHaveBeenCalledTimes(1);
        expect(sellerFind).toHaveBeenCalledTimes(1);
    });

    it('caches Market & SalesChannel stock locations independently of sellerId and batches seller locations', async () => {
        const marketLoadMany = vi.fn().mockResolvedValue([{ id: 100 }, { id: 101 }]);
        const salesChannelLoadMany = vi.fn().mockResolvedValue([]);
        const sellerLocFind = vi.fn().mockResolvedValue([
            { id: 100, ownerSellerId: 1 },
            { id: 101, ownerSellerId: 2 },
        ]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === Market) {
                    return {
                        createQueryBuilder: () => ({
                            relation: () => ({ of: () => ({ loadMany: marketLoadMany }) }),
                        }),
                    };
                }
                if (entity === SalesChannel) {
                    return {
                        createQueryBuilder: () => ({
                            relation: () => ({ of: () => ({ loadMany: salesChannelLoadMany }) }),
                        }),
                    };
                }
                if (entity === StockLocation) {
                    return { find: sellerLocFind };
                }
                throw new Error(`unexpected entity ${String(entity)}`);
            },
        };
        const service = new StockLocationService(
            {} as any,
            connection as any,
            {} as any,
            {} as any,
            {} as any,
            new RequestContextCacheService(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        const ctx = {} as RequestContext;

        const [loc1, loc2] = await Promise.all([
            service.getOfferStockLocationIds(ctx, {
                storeId: 1,
                marketId: 10,
                salesChannelId: 20,
                sellerId: 1,
            }),
            service.getOfferStockLocationIds(ctx, {
                storeId: 1,
                marketId: 10,
                salesChannelId: 20,
                sellerId: 2,
            }),
        ]);

        expect(loc1).toEqual([100]);
        expect(loc2).toEqual([101]);
        expect(marketLoadMany).toHaveBeenCalledTimes(1);
        expect(salesChannelLoadMany).toHaveBeenCalledTimes(1);
        expect(sellerLocFind).toHaveBeenCalledTimes(1);
    });

    it('chunks BasePriceService.getPrices() and deleteStorePrices() to <= 500 variant IDs', async () => {
        const queryChunks: number[] = [];
        const qb = {
            innerJoinAndSelect: vi.fn().mockReturnThis(),
            where: vi.fn((_sql: string, params: { productVariantIds: ID[] }) => {
                queryChunks.push(params.productVariantIds.length);
                return qb;
            }),
            andWhere: vi.fn().mockReturnThis(),
            orderBy: vi.fn().mockReturnThis(),
            getMany: vi.fn().mockResolvedValue([]),
        };
        const findEntryChunks: number[] = [];
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === PriceListEntry) {
                    return {
                        createQueryBuilder: () => qb,
                        find: vi.fn((opts: any) => {
                            findEntryChunks.push(opts.where.productVariantId._value.length);
                            return Promise.resolve([]);
                        }),
                    };
                }
                if (entity === PriceList) {
                    return {
                        find: vi
                            .fn()
                            .mockResolvedValue([new PriceList({ id: 9, currencyCode: CurrencyCode.USD })]),
                    };
                }
                throw new Error('unexpected entity');
            },
        };
        const service = new BasePriceService(connection as any, {} as any, {} as any);
        const ctx = {
            isGlobal: false,
            isSellerContext: false,
            storeId: 1,
        } as unknown as RequestContext;

        const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
        await service.getPrices(ctx, ids);
        expect(queryChunks).toEqual([500, 500, 200]);

        await service.deleteStorePrices(ctx, ids, 1);
        expect(findEntryChunks).toEqual([500, 500, 200]);
    });

    it('chunks BuyerVisibilityService.findVisibleInSet() for both variantIds and keys to <= 500', async () => {
        const seenVariantChunks: number[] = [];
        const seenKeyChunks: number[] = [];
        const qb = {
            select: vi.fn().mockReturnThis(),
            distinct: vi.fn().mockReturnThis(),
            where: vi.fn((_sql: string, params: { variantIds: string[] }) => {
                seenVariantChunks.push(params.variantIds.length);
                return qb;
            }),
            andWhere: vi.fn((_sql: string, params: { keys: string[] }) => {
                seenKeyChunks.push(params.keys.length);
                return qb;
            }),
            getRawMany: vi.fn().mockResolvedValue([{ variantId: '1' }]),
        };
        const connection = {
            getRepository: () => ({ createQueryBuilder: () => qb }),
        };
        const service = new BuyerVisibilityService(
            { catalogOptions: { buyerVisibilityStrategies: [] } } as any,
            connection as any,
            {} as any,
            new RequestContextCacheService(),
            {} as any,
            {} as any,
            {} as any,
        );
        // The service keeps this lookup private
        const internals = service as unknown as { getMembershipMetadata(): unknown };
        vi.spyOn(internals, 'getMembershipMetadata').mockReturnValue({
            entity: class {},
            keyColumn: { propertyPath: 'key' },
            variantIdColumn: { propertyPath: 'productVariantId' },
        });

        const variantIds = Array.from({ length: 650 }, (_, i) => String(i + 1));
        const keys = Array.from({ length: 600 }, (_, i) => `k${i}`);
        const visible = await (service as any).findVisibleInSet(
            {},
            { strategyCode: 'test', keys, versions: [] },
            variantIds,
        );

        expect(visible.has('1')).toBe(true);
        // 2 variant chunks (500, 150) x 2 key chunks (500, 100) = 4 queries
        expect(seenVariantChunks).toEqual([500, 500, 150, 150]);
        expect(seenKeyChunks).toEqual([500, 100, 500, 100]);
    });

    it('chunks getStoreIdsOf() in store-catalog-membership to <= 500 entityIds', async () => {
        const listingChunks: number[] = [];
        const ownerChunks: number[] = [];
        const qb = {
            select: vi.fn().mockReturnThis(),
            addSelect: vi.fn().mockReturnThis(),
            innerJoin: vi.fn().mockReturnThis(),
            where: vi.fn((_sql: string, params?: { entityIds?: ID[] }) => {
                if (params?.entityIds) {
                    ownerChunks.push(params.entityIds.length);
                }
                return qb;
            }),
            andWhere: vi.fn((_sql: string, params?: { entityIds?: ID[] }) => {
                if (params?.entityIds) {
                    listingChunks.push(params.entityIds.length);
                }
                return qb;
            }),
            expressionMap: { parameters: {} },
            setParameter: vi.fn().mockReturnThis(),
            getRawMany: vi.fn().mockResolvedValue([]),
            subQuery: vi.fn(() => {
                const sub: Record<string, unknown> = { getQuery: () => '(SELECT 1)' };
                for (const method of ['select', 'from', 'where', 'andWhere']) {
                    sub[method] = () => sub;
                }
                return sub;
            }),
        };
        const findChunks: number[] = [];
        const manager = {
            getRepository: (entity: unknown) => {
                if (entity === Store) {
                    return { find: vi.fn().mockResolvedValue([]) };
                }
                return {
                    find: vi.fn((opts: any) => {
                        if (opts.where?.productVariantId?._value) {
                            findChunks.push(opts.where.productVariantId._value.length);
                        }
                        return Promise.resolve([]);
                    }),
                    createQueryBuilder: () => qb,
                };
            },
        };

        const ids = Array.from({ length: 1100 }, (_, i) => i + 1);
        await getStoreIdsOf(manager as any, ProductVariant, ids, 'member');

        expect(findChunks).toEqual([500, 500, 100]);
        expect(listingChunks).toEqual([500, 500, 100]);
        expect(ownerChunks).toEqual([500, 500, 100]);
    });
});
