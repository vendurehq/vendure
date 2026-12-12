import { JsonCompatible } from '@vendure/common/lib/shared-types';

import {
    CACHE_RESERVATION_PREFIX,
    CACHE_RESERVATION_TTL,
    createCacheReservation,
} from '../../cache/cache-write-reservation';
import { Logger } from '../../config/logger/vendure-logger';
import { CacheStrategy, CacheWriteReservation, SetCacheKeyOptions } from '../../config/system/cache-strategy';

import { DEFAULT_NAMESPACE, DEFAULT_TTL, loggerCtx } from './constants';
import { RedisCachePluginInitOptions } from './types';

const INVALIDATION_BATCH_SIZE = 1000;

/**
 * Adds a key to a tag's sorted set, scored by the key's expiry time in ms (Redis server clock).
 * Expired members are pruned, and the tag set expires with its longest-lived remaining member.
 * KEYS[1] = tag set, ARGV[1] = member, ARGV[2] = ttl in ms.
 * `redis.replicate_commands()` lets Redis 3.2-4.x run writes after `TIME`; it is a no-op from 5.0.
 */
const ADD_TO_TAG_SCRIPT = `
redis.replicate_commands()
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZADD', KEYS[1], string.format('%.0f', now + ARGV[2]), ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local last = redis.call('ZRANGE', KEYS[1], -1, -1, 'WITHSCORES')
redis.call('PEXPIREAT', KEYS[1], string.format('%.0f', last[2]))
`;

// KEYS[1] is the cache entry; the remaining keys are its tags. ARGV[2] is the
// new value, ARGV[3] its TTL in milliseconds and ARGV[4] the logical cache key.
// Update tags before publishing
// so a tag error cannot publish a value which clear() would fail to find.
const WRITE_RESERVED_ITEM_SCRIPT = `
redis.replicate_commands()
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local ttl = tonumber(ARGV[3])
for i = 2, #KEYS do
    redis.call('ZADD', KEYS[i], string.format('%.0f', now + ttl), ARGV[4])
    redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now)
    local last = redis.call('ZRANGE', KEYS[i], -1, -1, 'WITHSCORES')
    redis.call('PEXPIREAT', KEYS[i], string.format('%.0f', last[2]))
end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ttl)
return 1
`;

const PREPARE_WRITE_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current and string.sub(current, 1, string.len(ARGV[1])) == ARGV[1] then
    return 0
end
${WRITE_RESERVED_ITEM_SCRIPT}
`;

const COMPLETE_WRITE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
    return 0
end
${WRITE_RESERVED_ITEM_SCRIPT}
`;

/**
 * @description
 * A {@link CacheStrategy} which stores cached items in a Redis instance.
 * This is a high-performance cache strategy which is suitable for production use.
 *
 * Note: To use this strategy, you need to manually install the `ioredis` package:
 *
 * ```shell
 * npm install ioredis@^5.3.2
 * ```
 *
 * @docsCategory cache
 * @since 3.1.0
 */
export class RedisCacheStrategy implements CacheStrategy {
    private client: import('ioredis').Redis;

    constructor(private options: RedisCachePluginInitOptions) {}

    async init() {
        const IORedis = await import('ioredis').then(m => m.default);
        this.client = new IORedis.Redis(this.options.redisOptions ?? {});
        this.client.on('error', err => Logger.error(err.message, loggerCtx, err.stack));
    }
    async destroy() {
        await this.client.quit();
    }

    async get<T extends JsonCompatible<T>>(key: string): Promise<T | undefined> {
        try {
            const retrieved = await this.client.get(this.namespace(key));
            if (retrieved && !retrieved.startsWith(CACHE_RESERVATION_PREFIX)) {
                try {
                    return JSON.parse(retrieved);
                } catch (e: any) {
                    Logger.error(`Could not parse cache item ${key}: ${e.message as string}`, loggerCtx);
                }
            }
        } catch (e: any) {
            Logger.error(`Could not get cache item ${key}: ${e.message as string}`, loggerCtx);
        }
    }

    async prepareWrite<T extends JsonCompatible<T>>(
        key: string,
        options?: SetCacheKeyOptions,
    ): Promise<CacheWriteReservation<T> | undefined> {
        // Match ordinary set()'s second-based TTL rounding.
        const ttl = Math.round(options?.ttl ? options.ttl / 1000 : DEFAULT_TTL) * 1000;
        if (!Number.isFinite(ttl) || ttl <= 0) {
            throw new Error('Cache TTL must be greater than 0 seconds');
        }
        const reservation = createCacheReservation();
        const namespacedKey = this.namespace(key);
        const keys = [namespacedKey, ...(options?.tags ?? []).map(tag => this.tagNamespace(tag))];
        const prepared = await this.client.eval(
            PREPARE_WRITE_SCRIPT,
            keys.length,
            ...keys,
            CACHE_RESERVATION_PREFIX,
            reservation,
            CACHE_RESERVATION_TTL,
            namespacedKey,
        );
        if (prepared !== 1) {
            return;
        }
        return {
            set: async value => {
                const serialized = JSON.stringify(value);
                if (
                    this.options.maxItemSizeInBytes &&
                    Buffer.byteLength(serialized) > this.options.maxItemSizeInBytes
                ) {
                    throw new Error('Cache item exceeds maxItemSizeInBytes');
                }
                return (
                    (await this.client.eval(
                        COMPLETE_WRITE_SCRIPT,
                        keys.length,
                        ...keys,
                        reservation,
                        serialized,
                        ttl,
                        namespacedKey,
                    )) === 1
                );
            },
        };
    }

    async set<T extends JsonCompatible<T>>(
        key: string,
        value: T,
        options?: SetCacheKeyOptions,
    ): Promise<void> {
        try {
            const multi = this.client.multi();
            const ttl = options?.ttl ? options.ttl / 1000 : DEFAULT_TTL;
            const namedspacedKey = this.namespace(key);
            const serializedValue = JSON.stringify(value);
            if (this.options.maxItemSizeInBytes) {
                if (Buffer.byteLength(serializedValue) > this.options.maxItemSizeInBytes) {
                    Logger.error(
                        `Could not set cache item ${key}: item size of ${Buffer.byteLength(
                            serializedValue,
                        )} bytes exceeds maxItemSizeInBytes of ${this.options.maxItemSizeInBytes} bytes`,
                        loggerCtx,
                    );
                    return;
                }
            }
            if (Math.round(ttl) <= 0) {
                Logger.error(
                    `Could not set cache item ${key}: TTL must be greater than 0 seconds`,
                    loggerCtx,
                );
                return;
            }
            multi.set(namedspacedKey, JSON.stringify(value), 'EX', Math.round(ttl));
            if (options?.tags) {
                for (const tag of options.tags) {
                    multi.eval(
                        ADD_TO_TAG_SCRIPT,
                        1,
                        this.tagNamespace(tag),
                        namedspacedKey,
                        Math.round(ttl) * 1000,
                    );
                }
            }
            const results = await multi.exec();
            const resultWithError = results?.find(([err, _]) => err);
            if (resultWithError) {
                throw resultWithError[0];
            }
        } catch (e: any) {
            Logger.error(`Could not set cache item ${key}: ${e.message as string}`, loggerCtx);
        }
    }

    async delete(key: string): Promise<void> {
        try {
            await this.client.del(this.namespace(key));
        } catch (e: any) {
            Logger.error(`Could not delete cache item ${key}: ${e.message as string}`, loggerCtx);
        }
    }

    async invalidateTags(tags: string[]): Promise<void> {
        await Promise.all(tags.map(tag => this.invalidateTag(tag)));
    }

    private async invalidateTag(tag: string) {
        const tagKey = this.tagNamespace(tag);
        await this.deleteInBatches(
            () => this.client.zrange(tagKey, 0, INVALIDATION_BATCH_SIZE - 1),
            members => this.client.multi().zrem(tagKey, ...members),
        );
        // Vendure versions before 3.8.2 stored tags as plain SETs under `:tag:`
        const legacyTagKey = this.legacyTagNamespace(tag);
        await this.deleteInBatches(
            () => this.client.srandmember(legacyTagKey, INVALIDATION_BATCH_SIZE),
            members => this.client.multi().srem(legacyTagKey, ...members),
        );
    }

    /**
     * Deletes a tag set's members one batch at a time, so that a large tag does not block Redis.
     */
    private async deleteInBatches(
        readBatch: () => Promise<string[]>,
        removeFromTag: (members: string[]) => import('ioredis').ChainableCommander,
    ): Promise<void> {
        const members = await readBatch();
        if (!members.length) {
            return;
        }
        const results = await removeFromTag(members)
            .del(...members)
            .exec();
        const error = results?.find(([err]) => err)?.[0];
        if (error) {
            throw error;
        }
        return this.deleteInBatches(readBatch, removeFromTag);
    }

    private namespace(key: string) {
        return `${this.options.namespace ?? DEFAULT_NAMESPACE}:${key}`;
    }

    private tagNamespace(tag: string) {
        return `${this.options.namespace ?? DEFAULT_NAMESPACE}:ztag:${tag}`;
    }

    private legacyTagNamespace(tag: string) {
        return `${this.options.namespace ?? DEFAULT_NAMESPACE}:tag:${tag}`;
    }
}
