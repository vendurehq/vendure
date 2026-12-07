import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { BuyerVisibilityStrategy } from '../../config/catalog/buyer-visibility-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { BuyerVisibilityChangeEvent } from '../../event-bus/events/buyer-visibility-change-event';

import { BuyerVisibilityService } from './buyer-visibility.service';

const buyer = (customerId?: number): Buyer => ({
    getCustomerId: () => Promise.resolve(customerId),
    getCustomer: () => Promise.resolve(undefined),
    getCompany: () => Promise.resolve(undefined),
});

class CatalogMembership {}
class RegionMembership {}

/** A CacheService in memory, with tags */
class FakeCache {
    entries = new Map<string, { value: any; tags: string[] }>();
    get = vi.fn(async (key: string) => this.entries.get(key)?.value);
    set = vi.fn(async (key: string, value: any, options?: { tags?: string[] }) => {
        this.entries.set(key, { value: JSON.parse(JSON.stringify(value)), tags: options?.tags ?? [] });
    });
    invalidateTags = vi.fn(async (tags: string[]) => {
        for (const [key, entry] of this.entries) {
            if (entry.tags.some(tag => tags.includes(tag))) {
                this.entries.delete(key);
            }
        }
    });
}

/** Membership rows of each table, as [key, variantId] */
const rows = new Map<any, Array<[string, string]>>([
    [
        CatalogMembership,
        [
            ['ca', '1'],
            ['ca', '2'],
            ['wholesale', '3'],
        ],
    ],
    [
        RegionMembership,
        [
            ['eu', '1'],
            ['eu', '3'],
        ],
    ],
]);

function fakeConnection() {
    const queries: Array<{ entity: any; variantIds: string[]; keys: string[] }> = [];
    const connection = {
        getRepository: (_ctx: RequestContext, entity: any) => ({
            createQueryBuilder: () => {
                const params: Record<string, any> = {};
                const qb: any = {
                    select: () => qb,
                    distinct: () => qb,
                    where: (_sql: string, p: any) => (Object.assign(params, p), qb),
                    andWhere: (_sql: string, p: any) => (Object.assign(params, p), qb),
                    getRawMany: async () => {
                        queries.push({ entity, variantIds: params.variantIds, keys: params.keys });
                        return (rows.get(entity) ?? [])
                            .filter(
                                ([key, id]) => params.keys.includes(key) && params.variantIds.includes(id),
                            )
                            .map(([, id]) => ({ variantId: id }));
                    },
                };
                return qb;
            },
        }),
    };
    return { connection, queries };
}

function strategy(code: string, entity: any, getVisibility: BuyerVisibilityStrategy['getVisibility']) {
    return {
        code,
        getVisibility: vi.fn(getVisibility),
        getMembership: () => ({ entity, keyColumn: 'key', variantIdColumn: 'variantId' }),
        explain: vi.fn(
            async (_ctx: RequestContext, input: { keys: string[] }) => `not in ${input.keys.join(', ')}`,
        ),
    } satisfies BuyerVisibilityStrategy;
}

function setUp(strategies: BuyerVisibilityStrategy[]) {
    const cache = new FakeCache();
    const { connection, queries } = fakeConnection();
    const eventBus = { publish: vi.fn(async () => undefined), ofType: vi.fn() };
    const configService = {
        catalogOptions: { buyerVisibilityStrategies: strategies },
        authOptions: { sessionCacheTTL: 300 },
    };
    const service = new BuyerVisibilityService(
        configService as any,
        connection as any,
        cache as any,
        new RequestContextCacheService(),
        eventBus as any,
        { awaitRelease: vi.fn() } as any,
        {} as any,
    );
    return { service, cache, queries, eventBus };
}

const catalogs = () =>
    strategy('catalogs', CatalogMembership, async (_ctx, { buyer: b }) => {
        const customerId = await b.getCustomerId();
        if (customerId === 1) {
            return {
                unrestricted: false,
                keys: [
                    { key: 'wholesale', version: '4' },
                    { key: 'ca', version: '2' },
                ],
            };
        }
        if (customerId === 2) {
            return { unrestricted: false, keys: [] };
        }
        return { unrestricted: true };
    });
const regions = () =>
    strategy('regions', RegionMembership, () => ({
        unrestricted: false,
        keys: [{ key: 'eu', version: '1' }],
    }));

describe('BuyerVisibilityService', () => {
    it('is unrestricted with no strategies, and runs no query', async () => {
        const { service, queries } = setUp([]);
        const ctx = RequestContext.empty();
        expect(await service.getVisibility(ctx, { buyer: buyer(1) })).toEqual({ unrestricted: true });
        expect(await service.isVisible(ctx, [1, 2, 9], { buyer: buyer(1) })).toEqual([1, 2, 9]);
        expect(queries).toEqual([]);
    });

    it('is unrestricted when every strategy is', async () => {
        const { service } = setUp([catalogs()]);
        const ctx = RequestContext.empty();
        expect(await service.getVisibility(ctx, { buyer: buyer(5) })).toEqual({ unrestricted: true });
        expect(await service.isVisible(ctx, [7], { buyer: buyer(5) })).toEqual([7]);
    });

    it('gives the sorted keys of each restricting strategy, with their versions', async () => {
        const { service } = setUp([catalogs(), regions()]);
        expect(await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) })).toEqual({
            unrestricted: false,
            sets: [
                { strategyCode: 'catalogs', keys: ['ca', 'wholesale'], versions: ['2', '4'] },
                { strategyCode: 'regions', keys: ['eu'], versions: ['1'] },
            ],
        });
    });

    it('gives the union of a strategy keys, and the intersection of the strategies', async () => {
        const ctx = RequestContext.empty();
        expect(await setUp([catalogs()]).service.isVisible(ctx, [1, 2, 3, 4], { buyer: buyer(1) })).toEqual([
            1, 2, 3,
        ]);
        expect(
            await setUp([catalogs(), regions()]).service.isVisible(RequestContext.empty(), [1, 2, 3, 4], {
                buyer: buyer(1),
            }),
        ).toEqual([1, 3]);
    });

    it('hides everything for empty keys, without a query', async () => {
        const { service, queries } = setUp([catalogs()]);
        expect(await service.isVisible(RequestContext.empty(), [1, 2], { buyer: buyer(2) })).toEqual([]);
        expect(queries).toEqual([]);
    });

    it('runs one query for each strategy, and none for variants already checked in the request', async () => {
        const { service, queries } = setUp([catalogs(), regions()]);
        const ctx = RequestContext.empty();
        await service.isVisible(ctx, [1, 2, 3], { buyer: buyer(1) });
        expect(queries.length).toBe(2);
        await Promise.all([
            service.isVisible(ctx, [2], { buyer: buyer(1) }),
            service.isVisible(ctx, [1, 3], { buyer: buyer(1) }),
        ]);
        expect(queries.length).toBe(2);
        await service.isVisible(ctx, [3, 4], { buyer: buyer(1) });
        expect(queries.map(q => q.variantIds)).toEqual([['1', '2', '3'], ['1', '2', '3'], ['4'], ['4']]);
    });

    it('caches the keys across requests, and fresh asks the strategy again', async () => {
        const strategyA = catalogs();
        const { service, cache } = setUp([strategyA]);
        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) });
        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(1);
        expect(cache.set).toHaveBeenCalledWith(expect.stringContaining(':customer:1:'), expect.anything(), {
            ttl: 300_000,
            tags: ['buyer-visibility', 'buyer-visibility:store:global', 'buyer-visibility:customer:1'],
        });

        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1), fresh: true });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);

        // Fresh keys are resolved once for each request, and later calls of the request use them
        const ctx = RequestContext.empty();
        await service.getVisibility(ctx, { buyer: buyer(1), fresh: true });
        await service.getVisibility(ctx, { buyer: buyer(1), fresh: true });
        await service.getVisibility(ctx, { buyer: buyer(1) });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(3);
    });

    it('does not share the cache of a buyer without a Customer or a session', async () => {
        const strategyA = catalogs();
        const { service, cache } = setUp([strategyA]);
        await service.getVisibility(RequestContext.empty(), { buyer: buyer() });
        await service.getVisibility(RequestContext.empty(), { buyer: buyer() });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
        expect(cache.set).not.toHaveBeenCalled();
    });

    it('clears the cache of a Customer, and publishes an event', async () => {
        const strategyA = catalogs();
        const { service, cache, eventBus } = setUp([strategyA]);
        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) });
        const ctx = RequestContext.empty();
        await service.invalidate(ctx, { customerIds: [3] });
        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(1);

        await service.invalidate(ctx, { customerIds: [1] });
        expect(cache.invalidateTags).toHaveBeenLastCalledWith(['buyer-visibility:customer:1']);
        await service.getVisibility(RequestContext.empty(), { buyer: buyer(1) });
        expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
        const event = (eventBus.publish.mock.calls.at(-1) as unknown[])[0] as BuyerVisibilityChangeEvent;
        expect(event).toBeInstanceOf(BuyerVisibilityChangeEvent);
        expect(event.customerIds).toEqual([1]);

        await service.invalidate(ctx, { storeId: 2 });
        expect(cache.invalidateTags).toHaveBeenLastCalledWith(['buyer-visibility:store:2']);
        await service.invalidate(ctx);
        expect(cache.invalidateTags).toHaveBeenLastCalledWith(['buyer-visibility']);
    });

    it('explains with the first strategy that hides the variant', async () => {
        const regionStrategy = regions();
        const { service } = setUp([catalogs(), regionStrategy]);
        const ctx = RequestContext.empty();
        expect(await service.explain(ctx, 1, { buyer: buyer(1) })).toBeUndefined();
        expect(await service.explain(ctx, 4, { buyer: buyer(1) })).toBe('not in ca, wholesale');
        expect(await service.explain(ctx, 2, { buyer: buyer(1) })).toBe('not in eu');
        expect(regionStrategy.explain).toHaveBeenCalledTimes(1);
    });

    it('builds no condition for an unrestricted buyer, and a false one for empty keys', () => {
        const { service } = setUp([catalogs()]);
        const qb: any = { setParameter: vi.fn() };
        expect(service.getVariantCondition(qb, 'variant', { unrestricted: true })).toBeUndefined();
        expect(service.getProductCondition(qb, 'product', { unrestricted: true })).toBeUndefined();
        expect(
            service.getVariantCondition(qb, 'variant', {
                unrestricted: false,
                sets: [{ strategyCode: 'catalogs', keys: [], versions: [] }],
            }),
        ).toBe('(1 = 0)');
    });
});
