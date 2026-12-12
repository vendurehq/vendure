import { JsonCompatible } from '@vendure/common/lib/shared-types';
import { EntityManager, LessThanOrEqual, Like, MoreThan, Not } from 'typeorm';

import { CacheTtlProvider, DefaultCacheTtlProvider } from '../../cache/cache-ttl-provider';
import {
    CACHE_RESERVATION_PREFIX,
    CACHE_RESERVATION_TTL,
    createCacheReservation,
} from '../../cache/cache-write-reservation';
import { Injector } from '../../common/injector';
import { Instrument } from '../../common/instrument-decorator';
import { ConfigService, Logger } from '../../config/index';
import { CacheStrategy, CacheWriteReservation, SetCacheKeyOptions } from '../../config/system/cache-strategy';
import { TransactionalConnection } from '../../connection/index';
import { isUniqueConstraintViolationError } from '../../service/helpers/utils/db-errors';

import { CacheItem } from './cache-item.entity';
import { CacheTag } from './cache-tag.entity';

/**
 * @description
 * A {@link CacheStrategy} that stores cached items in the database. This
 * is the strategy used by the {@link DefaultCachePlugin}.
 *
 * @since 3.1.0
 * @docsCategory cache
 */
@Instrument()
export class SqlCacheStrategy implements CacheStrategy {
    protected cacheSize = 10_000;
    protected ttlProvider: CacheTtlProvider;

    constructor(config?: { cacheSize?: number; cacheTtlProvider?: CacheTtlProvider }) {
        if (config?.cacheSize) {
            this.cacheSize = config.cacheSize;
        }
        this.ttlProvider = config?.cacheTtlProvider || new DefaultCacheTtlProvider();
    }

    protected connection: TransactionalConnection;
    protected configService: ConfigService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.configService = injector.get(ConfigService);
    }

    async get<T extends JsonCompatible<T>>(key: string): Promise<T | undefined> {
        const hit = await this.connection.rawConnection.getRepository(CacheItem).findOne({
            where: {
                key,
            },
        });

        if (hit) {
            if (!hit.expiresAt || (hit.expiresAt && this.ttlProvider.getTime() < hit.expiresAt.getTime())) {
                if (hit.value.startsWith(CACHE_RESERVATION_PREFIX)) {
                    return;
                }
                try {
                    return JSON.parse(hit.value);
                } catch (e: any) {
                    /* */
                }
            } else {
                await this.connection.rawConnection.getRepository(CacheItem).delete({
                    key,
                });
            }
        }
    }

    async set<T extends JsonCompatible<T>>(key: string, value: T, options?: SetCacheKeyOptions) {
        await this.pruneCache();
        const item = await this.connection.rawConnection.getRepository(CacheItem).upsert(
            {
                key,
                insertedAt: new Date(),
                value: JSON.stringify(value),
                // An ordinary write can replace a reservation, so explicitly clear its
                // short expiry when the new value does not have a TTL.
                expiresAt: options?.ttl ? new Date(this.ttlProvider.getTime() + options.ttl) : () => 'NULL',
            },
            ['key'],
        );

        if (options?.tags) {
            for (const tag of options.tags) {
                try {
                    await this.connection.rawConnection.getRepository(CacheTag).upsert(
                        {
                            tag,
                            item: item.identifiers[0],
                        },
                        ['tag', 'itemId'],
                    );
                } catch (e: any) {
                    Logger.error(`Error inserting tag`, e.message);
                }
            }
        }
    }

    async prepareWrite<T extends JsonCompatible<T>>(
        key: string,
        options?: SetCacheKeyOptions,
    ): Promise<CacheWriteReservation<T> | undefined> {
        const reservation = createCacheReservation();
        const queryRunner = this.connection.rawConnection.createQueryRunner('master');
        // SQLite drivers reuse one QueryRunner. Do not acknowledge cache writes which
        // still belong to an application transaction.
        if (queryRunner.isTransactionActive) {
            return;
        }
        try {
            await queryRunner.connect();
            if (queryRunner.isTransactionActive) {
                return;
            }
            const repository = queryRunner.manager.getRepository(CacheItem);
            const now = new Date(this.ttlProvider.getTime());
            const item = new CacheItem({
                key,
                value: reservation,
                insertedAt: new Date(),
                expiresAt: new Date(now.getTime() + CACHE_RESERVATION_TTL),
            });
            const updated = await repository
                .createQueryBuilder()
                .update(CacheItem)
                .set(item)
                .where([
                    { key, value: Not(Like(`${CACHE_RESERVATION_PREFIX}%`)) },
                    { key, expiresAt: LessThanOrEqual(now) },
                ])
                .execute();
            if (updated.affected === 0) {
                // A live reservation must not evict other entries or displace its owner.
                if (await repository.existsBy({ key })) {
                    return;
                }
                await this.pruneCache(queryRunner.manager);
                if (queryRunner.isTransactionActive) {
                    return;
                }
                // Another missing-key contender can still win this insertion. Its
                // unique-key conflict is handled below without opening a transaction.
                await repository.createQueryBuilder().insert().values(item).updateEntity(false).execute();
            }
            // Shared-connection drivers can return another concurrent insert's id.
            // Resolve ownership by key and marker before attaching tags.
            const reserved = await repository.findOneBy({ key, value: reservation });
            if (!reserved) {
                return;
            }
            const tagRepository = queryRunner.manager.getRepository(CacheTag);
            // Match EntityManager.upsert()'s conflict mapping. These are also all of
            // the supplied value columns, so the update list is the same as its target.
            const tagColumns = tagRepository.metadata
                .mapPropertyPathsToColumns(['tag', 'itemId'])
                .map(column => column.databaseName);
            for (const tag of options?.tags ?? []) {
                await tagRepository
                    .createQueryBuilder()
                    .insert()
                    .values({ tag, item: { id: reserved.id } })
                    .orUpdate(tagColumns, tagColumns, {
                        upsertType: this.connection.rawConnection.driver.supportedUpsertTypes[0],
                    })
                    .updateEntity(false)
                    .execute();
            }
            // Both marker and tags must be acknowledged before the caller's database
            // read. A clear which missed tags still being added precedes that read.
            if (queryRunner.isTransactionActive) {
                return;
            }
        } catch (e: unknown) {
            if (isUniqueConstraintViolationError(e)) {
                return;
            }
            throw e;
        } finally {
            if (!queryRunner.isTransactionActive) {
                await queryRunner.release();
            }
        }

        return {
            set: async value => {
                const writer = this.connection.rawConnection.createQueryRunner('master');
                if (writer.isTransactionActive) {
                    return false;
                }
                try {
                    await writer.connect();
                    if (writer.isTransactionActive) {
                        return false;
                    }
                    const now = this.ttlProvider.getTime();
                    const result = await writer.manager
                        .getRepository(CacheItem)
                        .createQueryBuilder()
                        .update(CacheItem)
                        .set({
                            value: JSON.stringify(value),
                            insertedAt: new Date(),
                            expiresAt: options?.ttl ? new Date(now + options.ttl) : () => 'NULL',
                        })
                        .where({ key, value: reservation, expiresAt: MoreThan(new Date(now)) })
                        .execute();
                    return result.affected === 1 && !writer.isTransactionActive;
                } finally {
                    if (!writer.isTransactionActive) {
                        await writer.release();
                    }
                }
            },
        };
    }

    private async pruneCache(manager: EntityManager = this.connection.rawConnection.manager) {
        const cacheSize = await manager.getRepository(CacheItem).count();
        if (cacheSize >= this.cacheSize) {
            // evict oldest
            const subQuery1 = manager
                .getRepository(CacheItem)
                .createQueryBuilder('item')
                .select('item.id', 'item_id')
                .orderBy('item.insertedAt', 'DESC')
                .limit(1000)
                .offset(Math.max(this.cacheSize - 1, 1));
            const subQuery2 = manager
                .createQueryBuilder()
                .select('t.item_id')
                .from(`(${subQuery1.getQuery()})`, 't');
            const qb = manager
                .getRepository(CacheItem)
                .createQueryBuilder('cache_item')
                .delete()
                .from(CacheItem, 'cache_item')
                .where(`cache_item.id IN (${subQuery2.getQuery()})`);

            try {
                await qb.execute();
            } catch (e: any) {
                Logger.error(`An error occurred when attempting to prune the cache: ${e.message as string}`);
            }
        }
    }

    async delete(key: string) {
        await this.connection.rawConnection.getRepository(CacheItem).delete({
            key,
        });
    }

    async invalidateTags(tags: string[]) {
        await this.connection.withTransaction(async ctx => {
            const itemIds = await this.connection
                .getRepository(ctx, CacheTag)
                .createQueryBuilder('cache_tag')
                .select('cache_tag.itemId')
                .where('cache_tag.tag IN (:...tags)', { tags })
                .groupBy('cache_tag.itemId')
                .groupBy('cache_tag.id')
                .getMany();

            if (itemIds.length) {
                const ids = itemIds.map(i => i.itemId);
                const batchSize = 1000;

                // Deleting each selected item cascades to all of its tags. A broad
                // tag delete could strip tags added after the selection, leaving
                // those concurrent entries invisible to future invalidation.
                for (let i = 0; i < itemIds.length; i += batchSize) {
                    const batch = ids.slice(i, i + batchSize);
                    try {
                        await this.connection.getRepository(ctx, CacheItem).delete(batch);
                    } catch (e: any) {
                        Logger.error(`Error deleting items`, e.message);
                    }
                }
            }
        });
    }
}
