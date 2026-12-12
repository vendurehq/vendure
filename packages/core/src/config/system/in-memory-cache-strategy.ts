import { JsonCompatible } from '@vendure/common/lib/shared-types';

import { CacheTtlProvider, DefaultCacheTtlProvider } from '../../cache/cache-ttl-provider';
import { CACHE_RESERVATION_TTL, createCacheReservation } from '../../cache/cache-write-reservation';

import { CacheStrategy, CacheWriteReservation, SetCacheKeyOptions } from './cache-strategy';

export interface CacheItem<T> {
    value: JsonCompatible<T>;
    expires?: number;
    /** @internal */
    reservation?: string;
    /** @internal */
    tags?: Set<string>;
}

/**
 * A {@link CacheStrategy} that stores the cache in memory using a simple
 * JavaScript Map.
 *
 * This is the default strategy that will be used if no other strategy is
 * configured.
 *
 * **Caution** do not use this in a multi-instance deployment because
 * cache invalidation will not propagate to other instances.
 *
 * @since 3.1.0
 */
export class InMemoryCacheStrategy implements CacheStrategy {
    protected cache = new Map<string, CacheItem<any>>();
    protected cacheTags = new Map<string, Set<string>>();
    protected cacheSize = 10_000;
    protected ttlProvider: CacheTtlProvider;

    constructor(config?: { cacheSize?: number; cacheTtlProvider?: CacheTtlProvider }) {
        if (config?.cacheSize) {
            this.cacheSize = config.cacheSize;
        }
        this.ttlProvider = config?.cacheTtlProvider || new DefaultCacheTtlProvider();
    }

    async get<T extends JsonCompatible<T>>(key: string): Promise<T | undefined> {
        const hit = this.cache.get(key);
        if (hit) {
            if (!hit.expires || (hit.expires && this.ttlProvider.getTime() < hit.expires)) {
                return hit.reservation ? undefined : hit.value;
            } else {
                this.deleteItem(key);
            }
        }
    }

    async set<T extends JsonCompatible<T>>(key: string, value: T, options?: SetCacheKeyOptions) {
        this.storeItem(
            key,
            {
                value,
                expires: options?.ttl ? this.ttlProvider.getTime() + options.ttl : undefined,
            },
            options?.tags,
        );
    }

    async prepareWrite<T extends JsonCompatible<T>>(
        key: string,
        options?: SetCacheKeyOptions,
    ): Promise<CacheWriteReservation<T> | undefined> {
        const now = this.ttlProvider.getTime();
        const current = this.cache.get(key);
        if (current?.reservation && current.expires != null && now < current.expires) {
            return;
        }
        const reservation = createCacheReservation();
        const ttl = options?.ttl;
        const tags = options?.tags?.slice();
        this.storeItem(key, { value: {}, reservation, expires: now + CACHE_RESERVATION_TTL }, tags);
        return {
            set: async value => {
                const item = this.cache.get(key);
                const time = this.ttlProvider.getTime();
                if (item?.reservation !== reservation || item.expires == null || time >= item.expires) {
                    return false;
                }
                // No asynchronous gap between checking the reservation and replacing it.
                this.storeItem(key, { value, expires: ttl ? time + ttl : undefined }, tags);
                return true;
            },
        };
    }

    private storeItem(key: string, item: CacheItem<any>, tags?: string[]) {
        let previous = this.cache.get(key);
        if (previous?.expires != null && previous.expires <= this.ttlProvider.getTime()) {
            this.deleteItem(key);
            previous = undefined;
        }
        item.tags = previous?.tags ?? (tags?.length ? new Set<string>() : undefined);
        if (previous) {
            // delete key to put the item to the end of
            // the cache, marking it as new again
            this.cache.delete(key);
        } else if (this.cache.size === this.cacheSize) {
            // evict oldest
            const oldest = this.first();
            if (oldest !== undefined) {
                this.deleteItem(oldest);
            }
        }
        this.cache.set(key, item);
        if (tags) {
            for (const tag of tags) {
                item.tags?.add(tag);
                const tagged = this.cacheTags.get(tag) || new Set<string>();
                tagged.add(key);
                this.cacheTags.set(tag, tagged);
            }
        }
    }

    async delete(key: string) {
        this.deleteItem(key);
    }

    async invalidateTags(tags: string[]) {
        for (const tag of tags) {
            const tagged = this.cacheTags.get(tag);
            if (tagged) {
                for (const key of tagged) {
                    this.deleteItem(key);
                }
                this.cacheTags.delete(tag);
            }
        }
    }

    private deleteItem(key: string) {
        const item = this.cache.get(key);
        this.cache.delete(key);
        for (const tag of item?.tags ?? []) {
            const tagged = this.cacheTags.get(tag);
            tagged?.delete(key);
            if (!tagged?.size) {
                this.cacheTags.delete(tag);
            }
        }
    }

    private first() {
        return this.cache.keys().next().value;
    }
}
