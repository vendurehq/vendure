import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { Channel } from '../../entity/channel/channel.entity';
import { ListingStatus } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { ChannelEvent } from '../../event-bus/events/channel-event';
import { ListingEvent } from '../../event-bus/events/listing-event';
import { MarketEvent } from '../../event-bus/events/market-event';
import { SalesChannelEvent } from '../../event-bus/events/sales-channel-event';

import { catalogLinksExist } from '../helpers/channel-enabled-checker/catalog-gates';

import { ChannelService } from './channel.service';

vi.mock('../helpers/channel-enabled-checker/catalog-gates', async importOriginal => ({
    ...(await importOriginal<typeof import('../helpers/channel-enabled-checker/catalog-gates')>()),
    catalogLinksExist: vi.fn(() => Promise.resolve(true)),
}));

/**
 * Unit tests for the per-process Channel cache (#988). Each test counts the queries which reach
 * the repository, and records whether they ran on the pool or through a transaction.
 */

type Source = 'pool' | 'transaction';

describe('ChannelService cache', () => {
    let service: ChannelService;
    let subscribedEvent: unknown;
    let onChannelEvent: () => void;
    let onListingEvent: () => void;
    let onMarketEvent: () => void;
    let onSalesChannelEvent: () => void;
    /** The `sellerId:storeId` pairs with an APPROVED Listing */
    let approvedListings: Set<string>;
    let queryRunnerModes: string[];
    let queries: Array<{ source: Source; where?: any; mirror?: string }>;
    /** When set, queries on the pool never return, like when the pool is exhausted. */
    let poolStalled: boolean;
    /** The rows visible on the pool, i.e. committed data. */
    let committed: Channel[];
    /** The rows visible inside the transaction of `transactionalContext()`. */
    let inTransaction: Channel[];

    function repository(source: Source) {
        const rows = () => (source === 'pool' ? committed : inTransaction);
        const stalled = () => source === 'pool' && poolStalled;
        return {
            // The Store, Market and SalesChannel mirror rows, which share the Channel's id
            manager: {
                getRepository: (entity: { name: string }) => ({
                    exists: ({ where }: any) => {
                        queries.push({ source, where, mirror: `${entity.name}:exists` });
                        return Promise.resolve(approvedListings.has(`${where.sellerId}:${where.storeId}`));
                    },
                    count: () => {
                        queries.push({ source, mirror: `${entity.name}:count` });
                        return Promise.resolve(rows().length);
                    },
                    find: ({ where }: any) => {
                        queries.push({ source, where, mirror: `${entity.name}:find` });
                        return Promise.resolve(
                            rows()
                                .filter(c => c.id === where.storeId)
                                .map(c => ({ id: c.id, storeId: c.id, code: c.code })),
                        );
                    },
                    findOne: ({ where }: any) => {
                        queries.push({ source, where, mirror: entity.name });
                        const row = rows().find(c => c.id === where.id);
                        if (!row) {
                            return Promise.resolve(null);
                        }
                        // A Store points at its default Market and SalesChannel, which have the
                        // Channel's id here
                        return Promise.resolve(
                            entity.name === 'Store'
                                ? {
                                      id: row.id,
                                      code: row.code,
                                      defaultMarketId: row.id,
                                      defaultSalesChannelId: row.id,
                                  }
                                : { id: row.id, code: row.code },
                        );
                    },
                }),
            },
            count: () => {
                queries.push({ source });
                return stalled() ? new Promise(() => undefined) : Promise.resolve(rows().length);
            },
            findOne: ({ where }: any) => {
                queries.push({ source, where });
                if (stalled()) {
                    return new Promise(() => undefined);
                }
                // Tokens are compared case-insensitively, like a MySQL `_ci` collation
                return Promise.resolve(
                    rows().find(c =>
                        where.token
                            ? c.token.toLowerCase() === where.token.toLowerCase()
                            : c.code === where.code,
                    ) ?? null,
                );
            },
        };
    }

    const transactionManager = { getRepository: () => repository('transaction') };

    function transactionalContext() {
        const ctx = RequestContext.empty();
        (ctx as any)[TRANSACTION_MANAGER_KEY] = transactionManager;
        return ctx;
    }

    /** Lets loads started in the background resolve. */
    function backgroundLoads() {
        return new Promise(resolve => setImmediate(resolve));
    }

    function tokenQueries(token: string) {
        return queries.filter(q => q.where?.token === token);
    }

    beforeEach(() => {
        queries = [];
        approvedListings = new Set(['5:2']);
        queryRunnerModes = [];
        poolStalled = false;
        committed = [
            new Channel({ id: 1, code: DEFAULT_CHANNEL_CODE, token: 'default-token' }),
            new Channel({ id: 2, code: 'second', token: 'second-token' }),
            new Channel({ id: 3, code: 'third', token: 'third-token' }),
        ];
        inTransaction = [...committed];
        const connection = {
            rawConnection: {
                createQueryRunner: (mode: string) => {
                    queryRunnerModes.push(mode);
                    return {
                        manager: { getRepository: () => repository('pool') },
                        release: () => Promise.resolve(),
                    };
                },
            },
            getEntityOrThrow: (_ctx: any, _entity: any, id: number) =>
                Promise.resolve(committed.find(c => c.id === id)),
            getRepository: () => ({
                delete: () => Promise.resolve(),
                // ChannelService.delete() checks and reassigns Promotions and ShippingMethods
                count: () => Promise.resolve(0),
                metadata: { tableName: '' },
                update: () => Promise.resolve(),
                // ChannelService.delete() checks the Orders of the Store first: these Channels have none
                createQueryBuilder: () => {
                    const qb: any = {
                        where: () => qb,
                        andWhere: () => qb,
                        select: () => qb,
                        getQuery: () => '',
                        setParameter: () => qb,
                        orderBy: () => qb,
                        take: () => qb,
                        getExists: () => Promise.resolve(false),
                        getMany: () => Promise.resolve([]),
                    };
                    return qb;
                },
                // ChannelService.delete() also deletes the Channel's Store, Market and SalesChannel,
                // after checking that the Store owns no entities, and removes its Market from lists
                manager: {
                    getRepository: () => ({
                        delete: () => Promise.resolve(),
                        find: () => Promise.resolve([]),
                    }),
                    connection: { entityMetadatas: [] },
                },
            }),
        };
        const eventBus = {
            ofType: (type: unknown) => ({
                subscribe: (fn: () => void) => {
                    // The Market, SalesChannel and CustomerPool events clear the caches too
                    if (type === ChannelEvent) {
                        subscribedEvent = type;
                        onChannelEvent = fn;
                    }
                    if (type === ListingEvent) {
                        onListingEvent = fn;
                    }
                    if (type === MarketEvent) {
                        onMarketEvent = fn;
                    }
                    if (type === SalesChannelEvent) {
                        onSalesChannelEvent = fn;
                    }
                },
            }),
            publish: () => Promise.resolve(),
        };
        service = new ChannelService(
            connection as any,
            { entityOptions: { channelCacheTtl: 30_000 } } as any,
            {} as any,
            {} as any,
            eventBus as any,
            {} as any,
            { removeAllAssignmentsOnScope: vi.fn() } as any,
            { deleteRolesOwnedByStore: vi.fn() } as any,
            undefined as any,
            {} as any,
        );
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('queries a known token once', async () => {
        await service.getChannelFromToken('second-token');
        await service.getChannelFromToken('second-token');

        expect(tokenQueries('second-token')).toHaveLength(1);
        // Cache loads read from the master, so replica lag is not cached for the whole TTL
        expect(new Set(queryRunnerModes)).toEqual(new Set(['master']));
    });

    it('queries an unknown token once', async () => {
        await expect(service.getChannelFromToken('unknown')).rejects.toThrow('error.channel-not-found');
        await expect(service.getChannelFromToken('unknown')).rejects.toThrow('error.channel-not-found');

        expect(tokenQueries('unknown')).toHaveLength(1);
    });

    it('does not match a token which differs only in case', async () => {
        await expect(service.getChannelFromToken('SECOND-TOKEN')).rejects.toThrow('error.channel-not-found');
    });

    it('shares one query between concurrent lookups of the same token', async () => {
        await Promise.all([
            service.getChannelFromToken('second-token'),
            service.getChannelFromToken('second-token'),
        ]);

        expect(tokenQueries('second-token')).toHaveLength(1);
    });

    it('loads a miss inside a transaction through that transaction and fills the cache in the background', async () => {
        await service.getChannelFromToken(transactionalContext(), 'second-token');
        await backgroundLoads();
        await service.getChannelFromToken(transactionalContext(), 'second-token');
        await service.getChannelFromToken('second-token');

        expect(
            tokenQueries('second-token')
                .map(q => q.source)
                .sort(),
        ).toEqual(['pool', 'transaction']);
    });

    it('does not wait inside a transaction for a cache load which is still in flight', async () => {
        poolStalled = true;
        void service.getChannelFromToken('second-token');

        const channel = await service.getChannelFromToken(transactionalContext(), 'second-token');
        expect(channel.id).toBe(2);
    });

    it('fills the default Channel cache from inside a transaction', async () => {
        await service.getDefaultChannel(transactionalContext());
        await backgroundLoads();
        await service.getDefaultChannel(transactionalContext());

        expect(
            queries
                .filter(q => q.where?.code === DEFAULT_CHANNEL_CODE)
                .map(q => q.source)
                .sort(),
        ).toEqual(['pool', 'transaction']);
    });

    it('queries a token again after the TTL expires', async () => {
        vi.useFakeTimers();
        await service.getChannelFromToken('second-token');
        vi.advanceTimersByTime(30_001);
        await service.getChannelFromToken('second-token');

        expect(tokenQueries('second-token')).toHaveLength(2);
    });

    it('does not evict the count or the default Channel when unknown tokens fill the miss cache', async () => {
        await service.getDefaultChannel();
        for (let i = 0; i < 1_001; i++) {
            await expect(service.getChannelFromToken(`unknown-${i}`)).rejects.toThrow();
        }
        await service.getDefaultChannel();

        expect(queries.filter(q => !q.where)).toHaveLength(1);
        expect(queries.filter(q => q.where?.code === DEFAULT_CHANNEL_CODE)).toHaveLength(1);
        // The oldest miss was evicted, so it is queried again
        await expect(service.getChannelFromToken('unknown-0')).rejects.toThrow();
        expect(tokenQueries('unknown-0')).toHaveLength(2);
    });

    it('uses a cached Channel inside a transaction', async () => {
        await service.getChannelFromToken('second-token');
        await service.getChannelFromToken(transactionalContext(), 'second-token');

        expect(tokenQueries('second-token')).toHaveLength(1);
    });

    it('ignores a cached miss inside a transaction', async () => {
        await expect(service.getChannelFromToken('later-token')).rejects.toThrow('error.channel-not-found');
        inTransaction.push(new Channel({ id: 4, code: 'later', token: 'later-token' }));

        const channel = await service.getChannelFromToken(transactionalContext(), 'later-token');
        expect(channel.id).toBe(4);
    });

    it('skips the cache in a transaction which has written a Channel', async () => {
        const ctx = transactionalContext();
        await service.delete(ctx, 2);
        inTransaction = inTransaction.filter(c => c.id !== 2);

        // Another request refills the cache from the committed data before the transaction ends
        await service.getChannelFromToken('second-token');

        await expect(service.getChannelFromToken(ctx, 'second-token')).rejects.toThrow(
            'error.channel-not-found',
        );
    });

    describe('getStoreMirror', () => {
        function mirrorQueries() {
            return queries.filter(q => q.mirror).map(q => `${q.source}:${q.mirror}:${q.where.id}`);
        }

        it('loads the Store, Market and SalesChannel with the Channel id once', async () => {
            const first = await service.getStoreMirror(undefined, 2);
            const second = await service.getStoreMirror(undefined, 2);

            expect(first).toEqual({
                store: { id: 2, code: 'second', defaultMarketId: 2, defaultSalesChannelId: 2 },
                market: { id: 2, code: 'second' },
                salesChannel: { id: 2, code: 'second' },
            });
            expect(second).toBe(first);
            expect(mirrorQueries()).toEqual(['pool:Store:2', 'pool:Market:2', 'pool:SalesChannel:2']);
        });

        it('leaves out a missing mirror row', async () => {
            expect(await service.getStoreMirror(undefined, 99)).toEqual({
                store: undefined,
                market: undefined,
                salesChannel: undefined,
            });
        });

        // The rows may be written by a transaction which has not committed yet
        it('does not cache a result with a missing row', async () => {
            await service.getStoreMirror(undefined, 99);
            await service.getStoreMirror(undefined, 99);

            // Without a Store there is no default Market or SalesChannel to load
            expect(mirrorQueries()).toEqual(['pool:Store:99', 'pool:Store:99']);
        });

        // Only a load's own cache entry is dropped
        it('keeps a cached mirror when a load inside a transaction finds it incomplete', async () => {
            // The transaction has removed the rows, which are still committed
            inTransaction = inTransaction.filter(c => c.id !== 2);

            // A miss inside a transaction fills the cache from the pool in the background
            expect((await service.getStoreMirror(transactionalContext(), 2)).store).toBeUndefined();
            await backgroundLoads();
            const queriesBefore = mirrorQueries().length;
            expect((await service.getStoreMirror(undefined, 2)).store).toEqual({
                id: 2,
                code: 'second',
                defaultMarketId: 2,
                defaultSalesChannelId: 2,
            });
            expect(mirrorQueries()).toHaveLength(queriesBefore);
        });

        it('uses a cached mirror inside a transaction', async () => {
            await service.getStoreMirror(undefined, 2);
            await service.getStoreMirror(transactionalContext(), 2);

            expect(mirrorQueries()).toHaveLength(3);
        });

        it('clears the mirror cache when a ChannelEvent is published', async () => {
            await service.getStoreMirror(undefined, 2);
            onChannelEvent();
            await service.getStoreMirror(undefined, 2);

            expect(mirrorQueries()).toHaveLength(6);
        });
    });

    // The Market of each request is resolved among these, so they must not cost a query per request
    describe('getStoreMarkets', () => {
        function marketQueries() {
            return queries.filter(q => q.mirror === 'Market:find');
        }

        it('loads the Markets of a Store once', async () => {
            const first = await service.getStoreMarkets(undefined, 2);
            const second = await service.getStoreMarkets(undefined, 2);

            expect(first).toEqual([{ id: 2, storeId: 2, code: 'second' }]);
            expect(second).toBe(first);
            expect(marketQueries()).toHaveLength(1);
        });

        it('clears the cache when a ChannelEvent is published', async () => {
            await service.getStoreMarkets(undefined, 2);
            onChannelEvent();
            await service.getStoreMarkets(undefined, 2);

            expect(marketQueries()).toHaveLength(2);
        });
    });

    // The catalog gates of every Shop API request
    describe('hasCatalogLinks', () => {
        beforeEach(() => {
            vi.mocked(catalogLinksExist).mockClear();
        });

        it('reads whether a Market or SalesChannel has links once each', async () => {
            expect(await service.hasCatalogLinks(undefined, Market, 2)).toBe(true);
            expect(await service.hasCatalogLinks(undefined, Market, 2)).toBe(true);
            expect(await service.hasCatalogLinks(undefined, SalesChannel, 2)).toBe(true);

            expect(vi.mocked(catalogLinksExist).mock.calls.map(c => [c[1], c[2], c[3]])).toEqual([
                [Market, 2, ['excludedProducts', 'excludedVariants']],
                [SalesChannel, 2, ['assortmentProducts', 'assortmentVariants']],
            ]);
        });

        it('reads again when a MarketEvent or SalesChannelEvent is published', async () => {
            await service.hasCatalogLinks(undefined, Market, 2);
            onMarketEvent();
            await service.hasCatalogLinks(undefined, Market, 2);
            onSalesChannelEvent();
            await service.hasCatalogLinks(undefined, Market, 2);

            expect(catalogLinksExist).toHaveBeenCalledTimes(3);
        });
    });

    // A Seller's Admin API request is checked against the Stores of its APPROVED Listings
    describe('sellerSellsInStore', () => {
        function listingQueries() {
            return queries.filter(q => q.mirror === 'Listing:exists');
        }

        it('checks a Seller and Store once, also when the Seller does not sell there', async () => {
            expect(await service.sellerSellsInStore(undefined, 5, 2)).toBe(true);
            expect(await service.sellerSellsInStore(undefined, 5, 2)).toBe(true);
            expect(await service.sellerSellsInStore(undefined, 5, 3)).toBe(false);
            expect(await service.sellerSellsInStore(undefined, 5, 3)).toBe(false);

            expect(listingQueries().map(q => q.where)).toEqual([
                { sellerId: 5, storeId: 2, status: ListingStatus.APPROVED },
                { sellerId: 5, storeId: 3, status: ListingStatus.APPROVED },
            ]);
        });

        it('checks again when a ListingEvent is published, so a paused Listing revokes access', async () => {
            expect(await service.sellerSellsInStore(undefined, 5, 2)).toBe(true);
            approvedListings.clear();
            onListingEvent();

            expect(await service.sellerSellsInStore(undefined, 5, 2)).toBe(false);
            expect(listingQueries()).toHaveLength(2);
        });

        it('checks again when a ChannelEvent is published', async () => {
            expect(await service.sellerSellsInStore(undefined, 5, 3)).toBe(false);
            approvedListings.add('5:3');
            onChannelEvent();

            expect(await service.sellerSellsInStore(undefined, 5, 3)).toBe(true);
        });

        it('checks again after the TTL expires', async () => {
            vi.useFakeTimers();
            await service.sellerSellsInStore(undefined, 5, 2);
            vi.advanceTimersByTime(30_001);
            await service.sellerSellsInStore(undefined, 5, 2);

            expect(listingQueries()).toHaveLength(2);
        });
    });

    // The single-Store rule reads the Store count for every context which names no Store
    describe('getStoreCount', () => {
        function countQueries() {
            return queries.filter(q => q.mirror === 'Store:count');
        }

        it('counts the Stores once', async () => {
            expect(await service.getStoreCount()).toBe(3);
            expect(await service.getStoreCount()).toBe(3);
            expect(countQueries()).toHaveLength(1);
        });

        it('uses a cached count inside a transaction', async () => {
            await service.getStoreCount();
            expect(await service.getStoreCount(transactionalContext())).toBe(3);
            expect(countQueries().map(q => q.source)).toEqual(['pool']);
        });

        it('counts again after the TTL expires', async () => {
            vi.useFakeTimers();
            await service.getStoreCount();
            vi.advanceTimersByTime(30_001);
            await service.getStoreCount();
            expect(countQueries()).toHaveLength(2);
        });

        it('counts again when a Channel, and so its Store, is deleted', async () => {
            expect(await service.getStoreCount()).toBe(3);
            await service.delete(RequestContext.empty(), 2);
            committed = committed.filter(c => c.id !== 2);

            expect(await service.getStoreCount()).toBe(2);
            expect(countQueries()).toHaveLength(2);
        });

        it('counts again after clearStoreCaches(), as after the startup check repairs the mirror', async () => {
            await service.getStoreCount();
            committed.push(new Channel({ id: 4, code: 'fourth', token: 'fourth-token' }));
            service.clearStoreCaches();

            expect(await service.getStoreCount()).toBe(4);
            expect(countQueries()).toHaveLength(2);
        });

        it('counts again when a ChannelEvent is published', async () => {
            await service.getStoreCount();
            committed.push(new Channel({ id: 4, code: 'fourth', token: 'fourth-token' }));
            onChannelEvent();

            expect(await service.getStoreCount()).toBe(4);
        });
    });

    it('clears the cache when a ChannelEvent is published', async () => {
        await service.getChannelFromToken('second-token');
        expect(subscribedEvent).toBe(ChannelEvent);
        onChannelEvent();
        await service.getChannelFromToken('second-token');

        expect(tokenQueries('second-token')).toHaveLength(2);
    });
});
