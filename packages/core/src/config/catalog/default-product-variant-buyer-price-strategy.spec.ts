/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { CacheService } from '../../cache/cache.service';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../common/constants';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { PriceListEvent } from '../../event-bus/events/price-list-event';
import { PriceResolver } from '../../service/helpers/price-resolver/price-resolver';
import { ProductPriceApplicator } from '../../service/helpers/product-price-applicator/product-price-applicator';
import { BuyerTargetService } from '../../service/services/buyer-target.service';

import type { BuyerTargetKey } from './buyer-target-strategy';
import { DefaultProductVariantBuyerPriceStrategy } from './default-product-variant-buyer-price-strategy';
import type { Buyer } from './product-variant-buyer-price-strategy';

describe('DefaultProductVariantBuyerPriceStrategy', () => {
    function createCtx(storeId = 1, marketId = 10, currencyCode = CurrencyCode.USD) {
        return new RequestContext({
            apiType: 'shop',
            store: new Store({ id: storeId }),
            market: new Market({ id: marketId, currencyCode, pricesIncludeTax: false }),
            currencyCode,
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    function createVariant(id = 1, listPrice = 1000) {
        return new ProductVariant({
            id,
            listPrice,
            listPriceIncludesTax: false,
            listPriceList: { id: 100, code: 'base-usd' },
        });
    }

    function createBuyer(): Buyer {
        return {
            getCustomerId: async () => 42,
            getCustomer: async () => undefined,
            getCompany: async () => undefined,
        };
    }

    interface QueryCall {
        selects: string[];
        wheres: Array<{ expr: unknown; params?: Record<string, unknown> }>;
        params: Record<string, unknown>;
    }

    async function setup(options: {
        activeTypesByQuery?: () => string[] | Promise<string[]>;
        matchingTargetsByQuery?: (call: QueryCall) => BuyerTargetKey[];
        buyerKeys?: BuyerTargetKey[];
        resolvedPrices?: Array<{
            price: number;
            pricesIncludeTax: boolean | null;
            priceListId: number;
            priceListCode: string;
        }>;
    }) {
        const queryCalls: QueryCall[] = [];
        const cacheStore = new Map<string, { value: unknown; tags: string[] }>();
        const cacheGet = vi.fn(async (key: string) => cacheStore.get(key)?.value);
        const cacheSet = vi.fn(
            async (key: string, value: unknown, opts?: { tags?: string[]; ttl?: number }) => {
                cacheStore.set(key, { value, tags: opts?.tags ?? [] });
            },
        );
        const cacheInvalidateTags = vi.fn(async (tags: string[]) => {
            for (const [key, entry] of cacheStore.entries()) {
                if (entry.tags.some(t => tags.includes(t))) {
                    cacheStore.delete(key);
                }
            }
        });

        const createQueryBuilder = vi.fn(() => {
            const call: QueryCall = { selects: [], wheres: [], params: {} };
            const qb: any = {
                innerJoin: () => qb,
                select: (col: string) => {
                    call.selects.push(col);
                    return qb;
                },
                addSelect: (col: string) => {
                    call.selects.push(col);
                    return qb;
                },
                distinct: () => qb,
                where: (expr: unknown, params?: Record<string, unknown>) => {
                    call.wheres.push({ expr, params });
                    if (params) Object.assign(call.params, params);
                    return qb;
                },
                andWhere: (expr: unknown, params?: Record<string, unknown>) => {
                    call.wheres.push({ expr, params });
                    if (params) Object.assign(call.params, params);
                    return qb;
                },
                setParameter: (k: string, v: unknown) => {
                    call.params[k] = v;
                    return qb;
                },
                getRawMany: async () => {
                    queryCalls.push(call);
                    // Active target-type query selects only target.type
                    if (call.selects.length === 1 && call.selects[0] === 'target.type') {
                        const types = (await options.activeTypesByQuery?.()) ?? [];
                        return types.map(type => ({ type }));
                    }
                    return options.matchingTargetsByQuery?.(call) ?? [];
                },
            };
            return qb;
        });

        const connection = {
            getRepository: () => ({ createQueryBuilder }),
        };
        const cacheService = {
            get: cacheGet,
            set: cacheSet,
            invalidateTags: cacheInvalidateTags,
        };
        const requestCache = new RequestContextCacheService();
        const resolveBuyerPrices = vi.fn(
            async (
                _ctx: unknown,
                items: Array<{ productVariantId: unknown }>,
                _options?: { targetKeys: BuyerTargetKey[] },
            ) =>
                items.map(
                    (_, i) =>
                        options.resolvedPrices?.[i] ?? {
                            price: 750,
                            pricesIncludeTax: false,
                            priceListId: 200,
                            priceListCode: 'vip-usd',
                        },
                ),
        );
        const priceResolver = { resolveBuyerPrices };
        const productPriceApplicator = {
            calculateResolvedPrice: vi.fn(async (_ctx, _variant, resolved) => ({
                price: resolved.price,
                priceIncludesTax: resolved.pricesIncludeTax ?? false,
            })),
        };
        const getTargetKeys = vi.fn(async () => options.buyerKeys ?? []);
        const buyerTargetService = { getTargetKeys };
        const eventSubject = new Subject<PriceListEvent>();
        const eventBus = {
            ofType: () => eventSubject.asObservable(),
        };

        const injector = {
            get(token: unknown) {
                if (token === TransactionalConnection) return connection;
                if (token === CacheService) return cacheService;
                if (token === RequestContextCacheService) return requestCache;
                if (token === PriceResolver) return priceResolver;
                if (token === ProductPriceApplicator) return productPriceApplicator;
                if (token === BuyerTargetService) return buyerTargetService;
                if (token === EventBus) return eventBus;
                throw new Error(`Unexpected token: ${String(token)}`);
            },
        } as unknown as Injector;

        const strategy = new DefaultProductVariantBuyerPriceStrategy();
        await strategy.init(injector);

        return {
            strategy,
            queryCalls,
            cacheGet,
            cacheSet,
            cacheInvalidateTags,
            getTargetKeys,
            resolveBuyerPrices,
            eventSubject,
        };
    }

    it('caches active non-public target types across requests and skips DB queries when none exist', async () => {
        const { strategy, queryCalls, getTargetKeys, resolveBuyerPrices } = await setup({
            activeTypesByQuery: () => [],
        });

        const result1 = await strategy.calculateUnitPrice(createCtx(), createVariant(1, 1000), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        // Second independent request (new RequestContext)
        const result2 = await strategy.calculateUnitPrice(createCtx(), createVariant(2, 2000), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });

        expect(result1?.price).toBe(1000);
        expect(result2?.price).toBe(2000);
        // Only the first request queried distinct target types; second request hit CacheService
        expect(queryCalls).toHaveLength(1);
        expect(queryCalls[0].selects).toEqual(['target.type']);
        expect(getTargetKeys).not.toHaveBeenCalled();
        expect(resolveBuyerPrices).not.toHaveBeenCalled();

        strategy.destroy();
    });

    it('invalidates cached target types on PriceListEvent scoped to store, seller, or global', async () => {
        let storeTypes: string[] = [];
        const { strategy, queryCalls, eventSubject, cacheInvalidateTags } = await setup({
            activeTypesByQuery: () => storeTypes,
        });

        // Populate store 1 and seller 7 caches
        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
            sellerId: 7,
        });
        expect(queryCalls).toHaveLength(2);

        // Event for another store (store 2) must NOT invalidate store 1 or seller 7
        eventSubject.next(new PriceListEvent(createCtx(2), new PriceList({ ownerStoreId: 2 }), 'created'));
        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        expect(queryCalls).toHaveLength(2);

        // Event for store 1 invalidates store 1 (but not seller 7)
        storeTypes = ['customer'];
        eventSubject.next(new PriceListEvent(createCtx(1), new PriceList({ ownerStoreId: 1 }), 'updated'));
        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
            sellerId: 7,
        });
        expect(queryCalls).toHaveLength(2); // seller 7 still cached

        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        expect(queryCalls).toHaveLength(3); // store 1 re-queried

        // Global PriceListEvent invalidates both store and seller caches
        eventSubject.next(
            new PriceListEvent(
                createCtx(1),
                new PriceList({ ownerStoreId: null, ownerSellerId: null }),
                'deleted',
            ),
        );
        await strategy.calculateUnitPrice(createCtx(1), createVariant(), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
            sellerId: 7,
        });
        expect(queryCalls).toHaveLength(4);

        // destroy() unsubscribes
        const callsBeforeDestroy = cacheInvalidateTags.mock.calls.length;
        strategy.destroy();
        eventSubject.next(new PriceListEvent(createCtx(1), new PriceList({ ownerStoreId: 1 }), 'updated'));
        expect(cacheInvalidateTags).toHaveBeenCalledTimes(callsBeforeDestroy);
    });

    it('skips target lookup when buyer has no keys of any active non-public target type', async () => {
        const { strategy, queryCalls, getTargetKeys, resolveBuyerPrices } = await setup({
            activeTypesByQuery: () => ['company'],
            buyerKeys: [
                { type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' },
                { type: 'customer', targetId: '42' },
            ],
        });

        const result = await strategy.calculateUnitPrice(createCtx(), createVariant(1, 1500), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });

        expect(result?.price).toBe(1500);
        // Only the target-types query ran; no price_list_target lookup for buyer keys
        expect(queryCalls).toHaveLength(1);
        expect(getTargetKeys).toHaveBeenCalledTimes(1);
        expect(resolveBuyerPrices).not.toHaveBeenCalled();

        strategy.destroy();
    });

    it('filters price_list_target by buyer candidate keys and batches same-tick buyer price lookups', async () => {
        const { strategy, queryCalls, resolveBuyerPrices } = await setup({
            activeTypesByQuery: () => ['customer', 'customerGroup'],
            buyerKeys: [
                { type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' },
                { type: 'customer', targetId: '42' },
                { type: 'customerGroup', targetId: '7' },
                { type: 'salesChannel', targetId: '3' },
            ],
            matchingTargetsByQuery: () => [{ type: 'customerGroup', targetId: '7' }],
        });

        const ctx = createCtx();
        const buyer = createBuyer();
        const [r1, r2] = await Promise.all([
            strategy.calculateUnitPrice(ctx, createVariant(1, 1000), { quantity: 1, buyer, data: {} }),
            strategy.calculateUnitPrice(ctx, createVariant(2, 2000), { quantity: 1, buyer, data: {} }),
        ]);

        expect(r1?.price).toBe(750);
        expect(r2?.price).toBe(750);
        // 1 query for active types + 1 filtered query for buyer's candidate keys (deduped in requestCache)
        expect(queryCalls).toHaveLength(2);
        // Second query selected (type, targetId) with a Brackets filter (not loading all rows of the Store)
        expect(queryCalls[1].selects).toEqual(['target.type', 'target.targetId']);
        expect(queryCalls[1].wheres.some(w => typeof w.expr === 'object' && w.expr !== null)).toBe(true);
        // Both variants resolved in a single batched resolveBuyerPrices call with only the matched key
        expect(resolveBuyerPrices).toHaveBeenCalledTimes(1);
        expect(resolveBuyerPrices.mock.calls[0][1]).toHaveLength(2);
        expect(resolveBuyerPrices.mock.calls[0][2]!.targetKeys).toEqual([
            { type: 'customerGroup', targetId: '7' },
        ]);

        strategy.destroy();
    });

    it('does not write stale target types to CacheService when a PriceListEvent fires mid-query', async () => {
        let resolveQuery!: (types: string[]) => void;
        let queryCount = 0;
        const { strategy, cacheSet, eventSubject } = await setup({
            activeTypesByQuery: () => {
                queryCount++;
                if (queryCount === 1) {
                    return new Promise<string[]>(resolve => {
                        resolveQuery = resolve;
                    });
                }
                return ['customer'];
            },
        });

        const inFlight = strategy.calculateUnitPrice(createCtx(1), createVariant(1, 1000), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        // Wait for the query to start, then fire a PriceListEvent before it resolves
        await new Promise(resolve => setImmediate(resolve));
        eventSubject.next(new PriceListEvent(createCtx(1), new PriceList({ ownerStoreId: 1 }), 'created'));
        resolveQuery([]);
        await inFlight;

        // The stale in-flight result must NOT have been cached
        expect(cacheSet).not.toHaveBeenCalled();

        // Next request re-queries and caches the fresh ['customer'] types
        await strategy.calculateUnitPrice(createCtx(1), createVariant(1, 1000), {
            quantity: 1,
            buyer: createBuyer(),
            data: {},
        });
        expect(queryCount).toBe(2);
        expect(cacheSet).toHaveBeenCalledTimes(1);

        strategy.destroy();
    });
});
