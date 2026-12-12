import { CACHE_RESERVATION_TTL } from '../../cache/cache-write-reservation';

import { CachedSession, SessionCacheRefill, SessionCacheStrategy } from './session-cache-strategy';

class PendingSessionRefill {
    readonly expiresAt = Date.now() + CACHE_RESERVATION_TTL;
}

/**
 * @description
 * Caches session in memory, using a LRU cache implementation. Not suitable for
 * multi-server setups since the cache will be local to each instance, reducing
 * its effectiveness. By default the cache has a size of 1000, meaning that after
 * 1000 sessions have been cached, any new sessions will cause the least-recently-used
 * session to be evicted (removed) from the cache.
 *
 * The cache size can be configured by passing a different number to the constructor
 * function.
 *
 * @docsCategory auth
 */
export class InMemorySessionCacheStrategy implements SessionCacheStrategy {
    private readonly cache = new Map<string, CachedSession | PendingSessionRefill>();
    private readonly cacheSize: number = 1000;

    constructor(cacheSize?: number) {
        if (cacheSize != null) {
            if (cacheSize < 1) {
                throw new Error('cacheSize must be a positive integer');
            }
            this.cacheSize = Math.round(cacheSize);
        }
    }

    delete(sessionToken: string) {
        this.cache.delete(sessionToken);
    }

    get(sessionToken: string) {
        const item = this.cache.get(sessionToken);
        if (item instanceof PendingSessionRefill) {
            if (item.expiresAt <= Date.now()) {
                this.cache.delete(sessionToken);
            }
            return;
        }
        if (item) {
            // refresh key
            this.cache.delete(sessionToken);
            this.cache.set(sessionToken, item);
        }
        return item;
    }

    set(session: CachedSession) {
        this.store(session.token, session);
    }

    async prepareRefill(sessionToken: string): Promise<SessionCacheRefill | undefined> {
        const current = this.cache.get(sessionToken);
        if (current instanceof PendingSessionRefill && current.expiresAt > Date.now()) {
            return;
        }
        const reservation = new PendingSessionRefill();
        this.store(sessionToken, reservation);
        return {
            set: async session => {
                if (
                    session.token !== sessionToken ||
                    this.cache.get(sessionToken) !== reservation ||
                    reservation.expiresAt <= Date.now()
                ) {
                    return false;
                }
                this.store(sessionToken, session);
                return true;
            },
        };
    }

    private store(sessionToken: string, value: CachedSession | PendingSessionRefill) {
        if (this.cache.has(sessionToken)) {
            // refresh key
            this.cache.delete(sessionToken);
        } else if (this.cache.size === this.cacheSize) {
            // evict oldest
            const oldest = this.first();
            if (oldest !== undefined) {
                this.cache.delete(oldest);
            }
        }
        this.cache.set(sessionToken, value);
    }

    clear() {
        this.cache.clear();
    }

    private first() {
        return this.cache.keys().next().value;
    }
}
