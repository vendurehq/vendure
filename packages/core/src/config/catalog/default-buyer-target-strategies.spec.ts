import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { Listing } from '../../entity/listing/listing.entity';
import { Store } from '../../entity/store/store.entity';

import { BuyerTargetStrategy } from './buyer-target-strategy';
import {
    CustomerBuyerTargetStrategy,
    CustomerGroupBuyerTargetStrategy,
} from './default-buyer-target-strategies';

function setUp(
    data: {
        stores: Array<{ id: ID; poolId: ID }>;
        groups?: Array<{ id: ID; poolId: ID }>;
        customers?: Array<{ id: ID; poolId: ID; deleted?: boolean }>;
        sellerStores?: Record<string, ID[]>;
    },
    strategy: BuyerTargetStrategy = new CustomerGroupBuyerTargetStrategy(),
) {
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
                        (data.groups ?? []).some(
                            g =>
                                String(g.id) === String(where.id) &&
                                (!poolIds || poolIds.includes(String(g.poolId))),
                        ),
                    );
                }),
            };
        }
        if (entity === Customer) {
            return {
                exists: vi.fn(
                    ({ where }: { where: { id: ID; deletedAt?: unknown; poolId?: { value: ID[] } } }) => {
                        const poolIds = where.poolId?.value.map(String);
                        return Promise.resolve(
                            (data.customers ?? []).some(
                                c =>
                                    (where.deletedAt === undefined || !c.deleted) &&
                                    String(c.id) === String(where.id) &&
                                    (!poolIds || poolIds.includes(String(c.poolId))),
                            ),
                        );
                    },
                ),
            };
        }
        if (entity === Listing) {
            let sellerId: ID | undefined;
            const qb = {
                select: vi.fn().mockReturnThis(),
                expressionMap: { parameters: {} },
                setParameter: vi.fn().mockReturnThis(),
                andWhere: vi.fn((_sql: string, params?: { sellerSells0Seller?: ID }) => {
                    if (params?.sellerSells0Seller != null) {
                        sellerId = params.sellerSells0Seller;
                    }
                    return qb;
                }),
                subQuery: vi.fn(() => {
                    const sub: Record<string, unknown> = { getQuery: () => '(SELECT 1)' };
                    for (const method of ['select', 'from', 'where', 'andWhere']) {
                        sub[method] = () => sub;
                    }
                    return sub;
                }),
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
    void strategy.init?.({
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
        // Seller 51 has no LISTED Listings in any Store
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: 51 })).toBe(false);
    });
});

describe('CustomerBuyerTargetStrategy.hasTarget()', () => {
    const fixture = {
        stores: [
            { id: 1, poolId: 10 },
            { id: 2, poolId: 10 },
            { id: 3, poolId: 20 },
        ],
        customers: [
            { id: 100, poolId: 10 },
            { id: 200, poolId: 20 },
            { id: 300, poolId: 10, deleted: true },
        ],
        sellerStores: {
            '50': [1],
            '51': [],
        },
    };

    it('accepts any existing Customer for a global scope', async () => {
        const { strategy } = setUp(fixture, new CustomerBuyerTargetStrategy());
        const ctx = RequestContext.empty();
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 200, { storeId: null, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 300, { storeId: null, sellerId: null })).toBe(false);
        expect(await strategy.hasTarget(ctx, 999, { storeId: null, sellerId: null })).toBe(false);
    });

    it('accepts a Customer in every Store that shares its CustomerPool', async () => {
        const { strategy } = setUp(fixture, new CustomerBuyerTargetStrategy());
        const ctx = RequestContext.empty();
        // Store 1 and Store 2 share pool 10, so Customer 100 is in reach of both
        expect(await strategy.hasTarget(ctx, 100, { storeId: 1, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 100, { storeId: 2, sellerId: null })).toBe(true);
        expect(await strategy.hasTarget(ctx, 100, { storeId: 3, sellerId: null })).toBe(false);
        expect(await strategy.hasTarget(ctx, 200, { storeId: 1, sellerId: null })).toBe(false);
        expect(await strategy.hasTarget(ctx, 200, { storeId: 3, sellerId: null })).toBe(true);
        // A deleted Customer is in reach of no Store
        expect(await strategy.hasTarget(ctx, 300, { storeId: 1, sellerId: null })).toBe(false);
    });

    it('accepts a Customer in the CustomerPools of the Stores a Seller sells in', async () => {
        const { strategy } = setUp(fixture, new CustomerBuyerTargetStrategy());
        const ctx = RequestContext.empty();
        // Seller 50 sells in Store 1 (pool 10)
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: 50 })).toBe(true);
        expect(await strategy.hasTarget(ctx, 200, { storeId: null, sellerId: 50 })).toBe(false);
        // Seller 51 has no LISTED Listings in any Store
        expect(await strategy.hasTarget(ctx, 100, { storeId: null, sellerId: 51 })).toBe(false);
    });
});
