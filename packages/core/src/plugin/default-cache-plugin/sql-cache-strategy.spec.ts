import {
    DataSource,
    DefaultNamingStrategy,
    EntitySubscriberInterface,
    InsertEvent,
    UpdateEvent,
} from 'typeorm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TestingCacheTtlProvider } from '../../cache/cache-ttl-provider';
import { CACHE_RESERVATION_PREFIX, CACHE_RESERVATION_TTL } from '../../cache/cache-write-reservation';
import { Injector } from '../../common/injector';
import { ensureConfigLoaded } from '../../config/config-helpers';
import { ConfigService } from '../../config/config.service';
import { AutoIncrementIdStrategy } from '../../config/entity/auto-increment-id-strategy';
import { TransactionSubscriber } from '../../connection/transaction-subscriber';
import { TransactionWrapper } from '../../connection/transaction-wrapper';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { setEntityIdStrategy } from '../../entity/set-entity-id-strategy';

import { CacheItem } from './cache-item.entity';
import { CacheTag } from './cache-tag.entity';
import { SqlCacheStrategy } from './sql-cache-strategy';

// #5859 — use the production SQL strategy and TypeORM against SQLite's sql.js engine.
describe('SqlCacheStrategy guarded writes', () => {
    const ttlProvider = new TestingCacheTtlProvider();
    let dataSource: DataSource;
    let connection: TransactionalConnection;
    let configService: ConfigService;
    let cache: SqlCacheStrategy;

    function createCache(cacheSize = 10) {
        const strategy = new SqlCacheStrategy({ cacheSize, cacheTtlProvider: ttlProvider });
        strategy.init({
            get: target => (target === TransactionalConnection ? connection : configService),
        } as Injector);
        return strategy;
    }

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), [CacheItem, CacheTag]);
        configService = new ConfigService();
    });

    beforeEach(async () => {
        ttlProvider.setTime(Date.now());
        dataSource = await new DataSource({
            type: 'sqljs',
            entities: [CacheItem, CacheTag],
            synchronize: true,
        }).initialize();
        connection = new TransactionalConnection(
            dataSource,
            new TransactionWrapper(new TransactionSubscriber(dataSource)),
            configService,
        );
        cache = createCache();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    it('hides reservations and publishes exactly once on the primary connection', async () => {
        const createRunner = vi.spyOn(dataSource, 'createQueryRunner');
        const reservation = await cache.prepareWrite<{ activeOrderId: number }>('session');

        expect(reservation).toBeDefined();
        expect(await cache.get('session')).toBeUndefined();
        expect(await reservation?.set({ activeOrderId: 123 })).toBe(true);
        expect(await reservation?.set({ activeOrderId: 456 })).toBe(false);
        expect(await cache.get('session')).toEqual({ activeOrderId: 123 });
        expect(createRunner.mock.calls.filter(([mode]) => mode === 'master')).toHaveLength(3);
    });

    it('avoids discarded insert hydration while retaining exact-marker ownership lookup', async () => {
        const queries = vi.spyOn(dataSource.logger, 'logQuery');
        expect(await cache.get('session')).toBeUndefined();
        const first = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        expect(await first?.set(123)).toBe(true);

        // One get, update, existence check, capacity count, insert, ownership
        // lookup, tag upsert, and conditional publication. No generated-value reads.
        expect(queries).toHaveBeenCalledTimes(8);
        expect(queries.mock.calls.some(([sql]) => /last_insert_rowid/i.test(sql))).toBe(false);

        queries.mockClear();
        const next = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        expect(await next?.set(456)).toBe(true);
        expect(queries).toHaveBeenCalledTimes(4);
        expect(queries.mock.calls.some(([sql]) => /COUNT|last_insert_rowid/i.test(sql))).toBe(false);
        expect(await dataSource.getRepository(CacheTag).count()).toBe(1);
        await cache.invalidateTags(['sessions']);
        expect(await cache.get('session')).toBeUndefined();
    });

    it('does not evict another entry when refreshing an existing row at capacity', async () => {
        cache = createCache(2);
        await cache.set('other', 1);
        await cache.set('session', 2);
        await dataSource.getRepository(CacheItem).update({ key: 'other' }, { insertedAt: new Date(0) });

        const refill = await cache.prepareWrite<number>('session');

        expect(await refill?.set(123)).toBe(true);
        expect(await cache.get('other')).toBe(1);
        expect(await dataSource.getRepository(CacheItem).count()).toBe(2);
    });

    it('does not prune or replace a live reservation when a contender arrives at capacity', async () => {
        cache = createCache(2);
        const owner = await cache.prepareWrite<number>('session');
        await dataSource.getRepository(CacheItem).update({ key: 'session' }, { insertedAt: new Date(0) });
        await cache.set('other', 456);
        const queries = vi.spyOn(dataSource.logger, 'logQuery');
        const queryErrors = vi.spyOn(dataSource.logger, 'logQueryError');
        const contender = createCache(2);

        expect(await contender.prepareWrite('session')).toBeUndefined();

        expect(queries).toHaveBeenCalledTimes(2);
        expect(
            queries.mock.calls.some(([sql]) => /(?:^\s*(?:DELETE|INSERT)\b|\bCOUNT\s*\()/i.test(sql)),
        ).toBe(false);
        expect(queryErrors).not.toHaveBeenCalled();
        expect(dataSource.createQueryRunner().isTransactionActive).toBe(false);
        expect(await owner?.set(123)).toBe(true);
        expect(await contender.get('session')).toBe(123);
        expect(await cache.get('other')).toBe(456);
        expect(await dataSource.getRepository(CacheItem).count()).toBe(2);
    });

    it('maps tag upsert conflict fields through a custom naming strategy', async () => {
        class CacheColumnNames extends DefaultNamingStrategy {
            columnName(propertyName: string, customName: string, embeddedPrefixes: string[]) {
                return propertyName === 'tag' || propertyName === 'itemId'
                    ? `cache_${propertyName}`
                    : super.columnName(propertyName, customName, embeddedPrefixes);
            }

            joinColumnName(relationName: string, referencedColumnName: string) {
                return relationName === 'item' && referencedColumnName === 'id'
                    ? 'cache_itemId'
                    : super.joinColumnName(relationName, referencedColumnName);
            }
        }
        await dataSource.destroy();
        dataSource = await new DataSource({
            type: 'sqljs',
            entities: [CacheItem, CacheTag],
            namingStrategy: new CacheColumnNames(),
            synchronize: true,
        }).initialize();
        connection = new TransactionalConnection(
            dataSource,
            new TransactionWrapper(new TransactionSubscriber(dataSource)),
            configService,
        );
        cache = createCache();

        const first = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        expect(await first?.set(123)).toBe(true);
        const next = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        expect(await next?.set(456)).toBe(true);
        expect(await dataSource.getRepository(CacheTag).count()).toBe(1);

        await cache.invalidateTags(['sessions']);
        expect(await cache.get('session')).toBeUndefined();
    });

    it('rejects an older reservation after deletion, including deletion followed by a new reservation', async () => {
        const older = await cache.prepareWrite<number>('session');
        await createCache().delete('session');

        expect(await older?.set(1)).toBe(false);
        const newer = await createCache().prepareWrite<number>('session');
        expect(await older?.set(1)).toBe(false);
        expect(await newer?.set(123)).toBe(true);
        expect(await cache.get('session')).toBe(123);
    });

    it('rejects an older reservation after an ordinary update', async () => {
        const older = await cache.prepareWrite<number>('session');
        await createCache().set('session', 123);

        expect(await older?.set(1)).toBe(false);
        ttlProvider.incrementTime(CACHE_RESERVATION_TTL + 1);
        expect(await cache.get('session')).toBe(123);
    });

    it('makes reservations visible to tag invalidation before returning the handle', async () => {
        const older = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        await createCache().invalidateTags(['sessions']);

        expect(await older?.set(1)).toBe(false);
        expect(await cache.get('session')).toBeUndefined();
        expect(await dataSource.getRepository(CacheTag).count()).toBe(0);
    });

    it('attaches concurrent reservations to their own tags even when the driver shares insert-id state', async () => {
        const entries = Array.from({ length: 8 }, (_, i) => ({ key: `session-${i}`, tag: `customer-${i}` }));
        const reservations = await Promise.all(
            entries.map(entry => cache.prepareWrite<number>(entry.key, { tags: [entry.tag] })),
        );
        expect(reservations.every(Boolean)).toBe(true);

        await cache.invalidateTags([entries[0].tag]);

        expect(await reservations[0]?.set(0)).toBe(false);
        expect(await cache.get(entries[0].key)).toBeUndefined();
        for (let i = 1; i < entries.length; i++) {
            expect(await reservations[i]?.set(i)).toBe(true);
            expect(await cache.get(entries[i].key)).toBe(i);
        }
    });

    it('invalidates every batch including a pending reservation beyond the first 1000 items', async () => {
        cache = createCache(2_000);
        // Fixtures need no generated-value reread, which would exceed SQLite's
        // expression-depth limit when TypeORM builds 1000 OR predicates.
        await dataSource
            .createQueryBuilder()
            .insert()
            .into(CacheItem)
            .values(
                Array.from({ length: 1_000 }, (_, i) => ({
                    id: i + 1,
                    key: `existing-${i}`,
                    value: JSON.stringify(i),
                    insertedAt: new Date(),
                })),
            )
            .updateEntity(false)
            .execute();
        await dataSource
            .createQueryBuilder()
            .insert()
            .into(CacheTag)
            .values(Array.from({ length: 1_000 }, (_, i) => ({ tag: 'sessions', item: { id: i + 1 } })))
            .updateEntity(false)
            .execute();
        const reservation = await cache.prepareWrite<number>('pending', { tags: ['sessions'] });
        const pendingItem = await dataSource.getRepository(CacheItem).findOneByOrFail({ key: 'pending' });
        const selectedItemIds: Array<string | number> = [];
        dataSource.subscribers.push({
            afterLoad(entity: CacheTag, event) {
                if (event.metadata.target === CacheTag) {
                    selectedItemIds.push(entity.itemId);
                }
            },
        });

        await cache.invalidateTags(['sessions']);

        expect(selectedItemIds).toHaveLength(1_001);
        expect(selectedItemIds.slice(1_000)).toContain(pendingItem.id);
        expect(await dataSource.getRepository(CacheItem).count()).toBe(0);
        expect(await dataSource.getRepository(CacheTag).count()).toBe(0);
        expect(await reservation?.set(123)).toBe(false);
    });

    it('keeps entries introduced after tag selection tracked for the next invalidation', async () => {
        await cache.set('before-clear', 123, { tags: ['sessions'] });
        let insertedAfterSelection = false;
        dataSource.subscribers.push({
            async afterLoad(_entity, event) {
                if (event.metadata.target === CacheTag && !insertedAfterSelection) {
                    insertedAfterSelection = true;
                    // sql.js uses one connection. This boundary injection emulates
                    // another writer completing after the invalidator's SELECT,
                    // rather than claiming an independent-process database test.
                    await cache.set('during-clear', 456, { tags: ['sessions'] });
                }
            },
        });

        await cache.invalidateTags(['sessions']);

        expect(insertedAfterSelection).toBe(true);
        expect(await cache.get('before-clear')).toBeUndefined();
        expect(await cache.get('during-clear')).toBe(456);
        expect(await dataSource.getRepository(CacheTag).count()).toBe(1);

        await cache.invalidateTags(['sessions']);

        expect(await cache.get('during-clear')).toBeUndefined();
        expect(await dataSource.getRepository(CacheTag).count()).toBe(0);
    });

    it("cascades all selected items' tags without stripping unrelated entries' tags", async () => {
        const reservation = await cache.prepareWrite<number>('session', {
            tags: ['sessions', 'customers'],
        });
        await cache.set('other', 456, { tags: ['customers'] });

        await cache.invalidateTags(['sessions']);

        expect(await reservation?.set(123)).toBe(false);
        expect(await cache.get('other')).toBe(456);
        expect(await dataSource.getRepository(CacheTag).count()).toBe(1);

        await cache.invalidateTags(['customers']);

        expect(await cache.get('other')).toBeUndefined();
        expect(await dataSource.getRepository(CacheTag).count()).toBe(0);
    });

    it('preserves tags after publication and starts the payload TTL at publication', async () => {
        const reservation = await cache.prepareWrite<number>('session', {
            ttl: 2_000,
            tags: ['sessions'],
        });
        ttlProvider.incrementTime(1_000);
        expect(await reservation?.set(123)).toBe(true);
        ttlProvider.incrementTime(1_500);
        expect(await cache.get('session')).toBe(123);

        await cache.invalidateTags(['sessions']);
        expect(await cache.get('session')).toBeUndefined();
    });

    it('rejects an expired reservation without needing a read or prune first', async () => {
        const older = await cache.prepareWrite<number>('session');
        ttlProvider.incrementTime(CACHE_RESERVATION_TTL);

        expect(await dataSource.getRepository(CacheItem).count()).toBe(1);
        expect(await older?.set(1)).toBe(false);
        const newer = await cache.prepareWrite<number>('session');
        expect(await older?.set(1)).toBe(false);
        expect(await newer?.set(123)).toBe(true);
        expect(await cache.get('session')).toBe(123);
    });

    it('clears the reservation expiry when the payload has no TTL', async () => {
        const reservation = await cache.prepareWrite<number>('session');
        expect(await reservation?.set(123)).toBe(true);
        ttlProvider.incrementTime(CACHE_RESERVATION_TTL + 1);

        expect(await cache.get('session')).toBe(123);
    });

    it('reserves an ordinary entry and does not confuse user strings with internal markers', async () => {
        const ordinaryValue = `${CACHE_RESERVATION_PREFIX}a-normal-user-string`;
        await cache.set('session', ordinaryValue);
        expect(await cache.get('session')).toBe(ordinaryValue);

        const reservation = await cache.prepareWrite<number>('session');
        expect(await cache.get('session')).toBeUndefined();
        expect(await reservation?.set(123)).toBe(true);
    });

    it('keeps cache growth bounded and rejects a reservation that pruning evicted', async () => {
        cache = createCache(2);
        const reservation = await cache.prepareWrite<number>('oldest');
        await dataSource.getRepository(CacheItem).update({ key: 'oldest' }, { insertedAt: new Date(0) });
        await cache.set('other', 2);
        await cache.prepareWrite('newest');

        expect(await dataSource.getRepository(CacheItem).count()).toBe(2);
        expect(await reservation?.set(1)).toBe(false);
    });

    it('does not return a handle when registering its invalidation tags fails', async () => {
        const failure = new Error('tag storage unavailable');
        const subscriber: EntitySubscriberInterface = {
            beforeInsert(event: InsertEvent<CacheTag>) {
                if (event.metadata.target === CacheTag) {
                    throw failure;
                }
            },
        };
        dataSource.subscribers.push(subscriber);

        await expect(cache.prepareWrite('session', { tags: ['sessions'] })).rejects.toBe(failure);
        expect(await cache.get('session')).toBeUndefined();
        ttlProvider.incrementTime(CACHE_RESERVATION_TTL);
        const retry = await cache.prepareWrite<number>('session');
        expect(await retry?.set(123)).toBe(true);
        expect(dataSource.createQueryRunner().isTransactionActive).toBe(false);
    });

    it('does not acknowledge or end an application transaction that starts during preparation', async () => {
        const runner = dataSource.createQueryRunner();
        dataSource.subscribers.push({
            async afterInsert(event: InsertEvent<CacheTag>) {
                if (event.metadata.target === CacheTag) {
                    await runner.startTransaction();
                }
            },
        });

        try {
            expect(await cache.prepareWrite('session', { tags: ['sessions'] })).toBeUndefined();
            expect(runner.isTransactionActive).toBe(true);
        } finally {
            if (runner.isTransactionActive) {
                await runner.rollbackTransaction();
            }
            await runner.release();
        }
    });

    it('does not borrow or end an application transaction on a shared SQLite QueryRunner', async () => {
        const reservation = await cache.prepareWrite<number>('session');
        const runner = dataSource.createQueryRunner();
        await runner.startTransaction();
        try {
            expect(await cache.prepareWrite('other')).toBeUndefined();
            expect(await reservation?.set(123)).toBe(false);
            expect(runner.isTransactionActive).toBe(true);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
        expect(await reservation?.set(123)).toBe(true);
    });

    it('does not acknowledge or end an application transaction that starts during publication', async () => {
        const reservation = await cache.prepareWrite<number>('session');
        const runner = dataSource.createQueryRunner();
        const subscriber: EntitySubscriberInterface = {
            async beforeUpdate(event: UpdateEvent<CacheItem>) {
                if (event.metadata.target === CacheItem) {
                    await runner.startTransaction();
                }
            },
        };
        dataSource.subscribers.push(subscriber);

        try {
            expect(await reservation?.set(123)).toBe(false);
            expect(runner.isTransactionActive).toBe(true);
        } finally {
            if (runner.isTransactionActive) {
                await runner.rollbackTransaction();
            }
            await runner.release();
            dataSource.subscribers.splice(dataSource.subscribers.indexOf(subscriber), 1);
        }
        expect(await reservation?.set(123)).toBe(true);
    });
});
