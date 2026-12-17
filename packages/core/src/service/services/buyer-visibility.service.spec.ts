import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { BuyerVisibilityStrategy } from '../../config/catalog/buyer-visibility-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { BuyerVisibilityChangeEvent } from '../../event-bus/events/buyer-visibility-change-event';
import { PricePreviewContext } from '../helpers/price-preview/preview-context';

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

function setUp(
    strategies: BuyerVisibilityStrategy[],
    entities: Map<any, string[]> = new Map([
        [CatalogMembership, ['key', 'variantId']],
        [RegionMembership, ['key', 'variantId']],
    ]),
) {
    const cache = new FakeCache();
    const { connection, queries } = fakeConnection();
    // The entity metadata of the DataSource: each registered entity and its properties
    (connection as any).rawConnection = {
        hasMetadata: (entity: any) => entities.has(entity),
        getMetadata: (entity: any) => ({
            name: entity.name,
            tableName: entity.name.toLowerCase(),
            findColumnWithPropertyPath: (name: string) =>
                entities.get(entity)?.includes(name) ? { propertyPath: name, databaseName: name } : undefined,
        }),
    };
    const transactionSubscriber = { awaitRelease: vi.fn(async (queryRunner: unknown) => queryRunner) };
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
        transactionSubscriber as any,
        {} as any,
    );
    return { service, cache, queries, eventBus, transactionSubscriber };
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

    it('batches the checks of one tick into one query for each strategy', async () => {
        const { service, queries } = setUp([catalogs(), regions()]);
        const ctx = RequestContext.empty();
        await service.getVisibility(ctx, { buyer: buyer(1) });
        const results = await Promise.all([
            service.isVisible(ctx, [1], { buyer: buyer(1) }),
            service.isVisible(ctx, [2], { buyer: buyer(1) }),
            service.isVisible(ctx, [3], { buyer: buyer(1) }),
        ]);
        expect(results).toEqual([[1], [], [3]]);
        expect(queries.map(q => q.variantIds)).toEqual([
            ['1', '2', '3'],
            ['1', '2', '3'],
        ]);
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

    describe('getHash()', () => {
        const set = (strategyCode: string, keys: string[], versions: string[]) => ({
            strategyCode,
            keys,
            versions,
        });

        it('gives every unrestricted buyer one hash, also with no strategies', async () => {
            const { service } = setUp([]);
            const shopCtx = new RequestContext({
                apiType: 'shop',
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            const hash = await service.getActiveBuyerVisibilityHash(shopCtx);
            expect(hash).toBe(service.getHash({ unrestricted: true }));
            expect(hash).toMatch(/^[0-9a-f]{32}$/);
            expect(setUp([catalogs()]).service.getHash({ unrestricted: true })).toBe(hash);
        });

        it('depends on the strategy codes, keys and versions, not on the order of the sets', () => {
            const { service } = setUp([]);
            const a = set('catalogs', ['ca', 'wholesale'], ['2', '4']);
            const b = set('regions', ['eu'], ['1']);
            const hash = service.getHash({ unrestricted: false, sets: [a, b] });
            expect(service.getHash({ unrestricted: false, sets: [b, a] })).toBe(hash);
            expect(
                service.getHash({ unrestricted: false, sets: [a, set('regions', ['eu'], ['2'])] }),
            ).not.toBe(hash);
            expect(service.getHash({ unrestricted: false, sets: [a, set('other', ['eu'], ['1'])] })).not.toBe(
                hash,
            );
            expect(service.getHash({ unrestricted: false, sets: [a] })).not.toBe(hash);
            // A buyer who may see nothing does not share the hash of one who may see everything
            expect(service.getHash({ unrestricted: false, sets: [set('catalogs', [], [])] })).not.toBe(
                service.getHash({ unrestricted: true }),
            );
        });

        it('is a fixed digest of the codes, keys and versions', () => {
            // Pinned: a change to the digest gives every response cache new keys
            const { service } = setUp([]);
            expect(service.getHash({ unrestricted: true })).toBe('4f53cda18c2baa0c0354bb5f9a3ecbe5');
            expect(
                service.getHash({ unrestricted: false, sets: [set('catalogs', ['secret-catalog'], ['2'])] }),
            ).toBe('1d6f2c09273c13485e3de39077e4b1ff');
        });
    });

    describe('a context of each kind', () => {
        const contextOf = (apiType: 'shop' | 'admin', token?: string) =>
            new RequestContext({
                apiType,
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                session: token ? ({ token } as any) : undefined,
            });

        const preview = () =>
            new PricePreviewContext(
                {},
                { now: new Date(), listings: new Map(), changes: [], marketPrices: [] },
            );

        it.each([undefined, 1])(
            'keeps preview visibility request-local for Customer %s',
            async customerId => {
                const strategyA = catalogs();
                const { service, cache } = setUp([strategyA]);
                const input = { buyer: buyer(customerId) };
                const shop = () => contextOf('shop');
                const original = await service.getVisibility(shop(), input);
                expect(cache.set).toHaveBeenCalledTimes(1);
                cache.get.mockClear();
                cache.set.mockClear();
                strategyA.getVisibility.mockClear();
                // Simulate a change in membership while an earlier Shop result is still cached.
                strategyA.getVisibility.mockResolvedValue({ unrestricted: false, keys: [] });
                const current = preview();
                const proposed = preview();
                const results = await Promise.all([
                    service.isVisible(current, [1], input),
                    service.isVisible(current, [2], input),
                    service.isVisible(proposed, [1], { ...input, fresh: true }),
                    service.isVisible(proposed, [2], input),
                ]);
                expect(results).toEqual([[], [], [], []]);
                expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
                expect(cache.get).not.toHaveBeenCalled();
                expect(cache.set).not.toHaveBeenCalled();

                expect(await service.getVisibility(shop(), input)).toEqual(original);
                expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
                const refreshed = await service.getVisibility(shop(), { ...input, fresh: true });
                expect(refreshed).not.toEqual(original);
                expect(cache.set).toHaveBeenCalledTimes(1);
                expect(await service.getVisibility(shop(), input)).toEqual(refreshed);
                expect(strategyA.getVisibility).toHaveBeenCalledTimes(3);
            },
        );

        it('does not seed shared visibility on a cold preview', async () => {
            const strategyA = catalogs();
            const { service, cache } = setUp([strategyA]);
            await service.getVisibility(preview(), { buyer: buyer(1) });
            expect(cache.get).not.toHaveBeenCalled();
            expect(cache.set).not.toHaveBeenCalled();
            await service.getVisibility(contextOf('shop'), { buyer: buyer(1) });
            expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
            expect(cache.set).toHaveBeenCalledTimes(1);
        });

        it('shares one cache entry between the Shop API sessions of buyers without a Customer', async () => {
            // A cache entry for each guest session would fill the cache with crawler sessions
            const strategyA = catalogs();
            const { service, cache } = setUp([strategyA]);
            await service.getVisibility(contextOf('shop', 'token-a'), { buyer: buyer() });
            await service.getVisibility(contextOf('shop', 'token-b'), { buyer: buyer() });
            expect(cache.set).toHaveBeenCalledTimes(1);
            expect(cache.set).toHaveBeenCalledWith(
                expect.stringContaining(':guest:'),
                expect.anything(),
                expect.anything(),
            );
            expect(strategyA.getVisibility).toHaveBeenCalledTimes(1);
        });

        it('does not share the cache of a buyer without a Customer outside the Shop API', async () => {
            // An Admin draft order for a guest is not the Administrator's session buyer
            const strategyA = catalogs();
            const { service, cache } = setUp([strategyA]);
            await service.getVisibility(contextOf('admin', 'admin-token'), { buyer: buyer() });
            await service.getVisibility(contextOf('admin', 'admin-token'), { buyer: buyer() });
            expect(cache.set).not.toHaveBeenCalled();
            expect(strategyA.getVisibility).toHaveBeenCalledTimes(2);
        });

        it('clears the cache again once the transaction is released', async () => {
            const { service, cache, transactionSubscriber } = setUp([catalogs()]);
            const queryRunner = { isTransactionActive: true };
            const ctx = RequestContext.empty();
            (ctx as any)[TRANSACTION_MANAGER_KEY] = { queryRunner };
            await service.invalidate(ctx, { storeId: 2 });
            expect(transactionSubscriber.awaitRelease).toHaveBeenCalledWith(queryRunner);
            await vi.waitFor(() => expect(cache.invalidateTags).toHaveBeenCalledTimes(2));
            expect(cache.invalidateTags).toHaveBeenNthCalledWith(2, ['buyer-visibility:store:2']);
        });

        it('clears the cache once outside a transaction', async () => {
            const { service, cache, transactionSubscriber } = setUp([catalogs()]);
            await service.invalidate(RequestContext.empty(), { storeId: 2 });
            expect(transactionSubscriber.awaitRelease).not.toHaveBeenCalled();
            expect(cache.invalidateTags).toHaveBeenCalledTimes(1);
        });
    });

    describe('startup validation and aliases', () => {
        it('accepts membership tables that are registered entities with both properties', () => {
            expect(() => setUp([catalogs(), regions()]).service.onApplicationBootstrap()).not.toThrow();
        });

        it('refuses an unregistered membership entity', () => {
            const { service } = setUp([catalogs()], new Map());
            expect(() => service.onApplicationBootstrap()).toThrow(VendureStartupError);
            expect(() => service.onApplicationBootstrap()).toThrow(/CatalogMembership is not registered/);
        });

        it('refuses a membership column that the entity does not have', () => {
            const { service } = setUp([catalogs()], new Map([[CatalogMembership, ['key']]]));
            expect(() => service.onApplicationBootstrap()).toThrow(/has no column "variantId"/);
        });

        it('refuses an alias which is not a plain identifier', () => {
            const { service } = setUp([catalogs()]);
            const qb: any = { setParameter: vi.fn() };
            expect(() => service.getVariantCondition(qb, 'variant; DROP', { unrestricted: true })).toThrow(
                /Invalid query alias/,
            );
            expect(() => service.getProductCondition(qb, 'product.id', { unrestricted: true })).toThrow(
                /Invalid query alias/,
            );
        });

        it('resolves membership metadata by strategy code and rejects unknown strategies or columns', () => {
            const { service } = setUp([catalogs()]);
            const meta = service.getMembershipMetadata('catalogs');
            expect(meta.entity).toBe(CatalogMembership);
            expect(meta.tableName).toBe('catalogmembership');
            expect(meta.keyColumn.propertyPath).toBe('key');
            expect(meta.variantIdColumn.propertyPath).toBe('variantId');

            expect(() => service.getMembershipMetadata('unknown')).toThrow(
                /No BuyerVisibilityStrategy with the code "unknown"/,
            );
            const missingCol = setUp([catalogs()], new Map([[CatalogMembership, ['key']]])).service;
            expect(() => missingCol.getMembershipMetadata('catalogs')).toThrow(/has no column "variantId"/);
        });
    });
});
