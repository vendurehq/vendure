import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { Listing } from '../../entity/listing/listing.entity';
import { Store } from '../../entity/store/store.entity';

import { CustomerGroupBuyerTargetStrategy } from './default-buyer-target-strategies';

function setUp(data: {
    stores: Array<{ id: ID; poolId: ID }>;
    groups: Array<{ id: ID; poolId: ID }>;
    sellerStores?: Record<string, ID[]>;
}) {
    const cache = new RequestContextCacheService();
    const getRepository = vi.fn((_ctx: unknown, entity: unknown) => {
        if (entity === Store) {
            return {
                find: vi.fn(({ where }: { where: { id: { value: ID[] } } }) => {
                    const ids = where.id.value.map(String);
                    return Promise.resolve(data.stores.filter(s => ids.includes(String(s.id))));
                }),
            };
        }
        if (entity === CustomerGroup) {
            return {
                exists: vi.fn(({ where }: { where: { id: ID; poolId?: { value: ID[] } } }) => {
                    const poolIds = where.poolId?.value.map(String);
                    return Promise.resolve(
                        data.groups.some(
                            g =>
                                String(g.id) === String(where.id) &&
                                (!poolIds || poolIds.includes(String(g.poolId))),
                        ),
                    );
                }),
            };
        }
        if (entity === Listing) {
            let sellerId: ID | undefined;
            const qb = {
                select: vi.fn().mockReturnThis(),
                where: vi.fn((_sql: string, params: { sellerId: ID }) => {
                    sellerId = params.sellerId;
                    return qb;
                }),
                andWhere: vi.fn().mockReturnThis(),
                getRawMany: vi.fn(() => {
                    const storeIds = sellerId != null ? (data.sellerStores?.[String(sellerId)] ?? []) : [];
                    return Promise.resolve(storeIds.map(storeId => ({ storeId })));
                }),
            };
            return { createQueryBuilder: vi.fn(() => qb) };
        }
        throw new Error(`Unexpected entity: ${String(entity)}`);
    });
    const connection = { getRepository } as unknown as TransactionalConnection;
    const strategy = new CustomerGroupBuyerTargetStrategy();
    strategy.init({
        get: (token: unknown) => {
            if (token === TransactionalConnection) return connection;
            if (token === RequestContextCacheService) return cache;
            throw new Error(`Unexpected token: ${String(token)}`);
        },
    } as any);
    return { strategy };
}

describe('CustomerGroupBuyerTargetStrategy.hasTarget()', () => {
    const fixture = {
        stores: [
            { id: 1, poolId: 10 },
            { id: 2, poolId: 10 },
            { id: 3, poolId: 20 },
        ],
        groups: [
            { id: 100, poolId: 10 },
            { id: 200, poolId: 20 },
        ],
        sellerStores: {
            '50': [1],
            '51': [],
        },
    };

    it('accepts any existing CustomerGroup for a global scope', async () => {
        const { strategy } = setUp(fixture);
        const ctx = RequestContext.empty();
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 200, { storeId: null, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 999, { storeId: null, sellerId: null })).toBe(false);
    });

    it("scopes a Store's targets to its CustomerPool", async () => {
        const { strategy } = setUp(fixture);
        const ctx = RequestContext.empty();
        // Store 1 and Store 2 share pool 10
        expect(await strategy.hasTarget(ctx, 100, { storeId: 1, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 100, { storeId: 2, sellerId: null })).toBe(true);
        // Group 200 belongs to pool 20, not Store 1's pool
        expect(await strategy.hasTarget(ctx, 200, { storeId: 1, sellerId: null })).toBe(false);
        // Store 3 is on pool 20
        expect(await strategy.hasTarget(ctx, 200, { storeId: 3, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 100, { storeId: 3, sellerId: null })).toBe(false);
    });

    it("scopes a Seller's targets to the CustomerPools of the Stores it sells in", async () => {
        const { strategy } = setUp(fixture);
        const ctx = RequestContext.empty();
        // Seller 50 sells in Store 1 (pool 10)
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: 50 })).toBe(true);
        expect(await strategy.hasTarget(ctx, 200, { storeId: null, sellerId: 50 })).toBe(false);
        // Seller 51 has no approved Listings in any Store
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: 51 })).toBe(false);
    });
});
