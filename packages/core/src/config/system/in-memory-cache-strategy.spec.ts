import { beforeEach, describe, expect, it } from 'vitest';

import { TestingCacheTtlProvider } from '../../cache/cache-ttl-provider';
import { CACHE_RESERVATION_PREFIX, CACHE_RESERVATION_TTL } from '../../cache/cache-write-reservation';

import { InMemoryCacheStrategy } from './in-memory-cache-strategy';

class InspectableCacheStrategy extends InMemoryCacheStrategy {
    get tagMemberships(): number {
        return [...this.cacheTags.values()].reduce((total, keys) => total + keys.size, 0);
    }
}

describe('InMemoryCacheStrategy guarded writes', () => {
    let time: TestingCacheTtlProvider;
    let cache: InMemoryCacheStrategy;

    beforeEach(() => {
        time = new TestingCacheTtlProvider();
        cache = new InMemoryCacheStrategy({ cacheTtlProvider: time });
    });

    it('hides a reservation and permits only one pending writer per key', async () => {
        const attempts = await Promise.all([
            cache.prepareWrite<number>('one'),
            cache.prepareWrite<number>('one'),
            cache.prepareWrite<number>('one'),
        ]);
        expect(attempts.filter(Boolean)).toHaveLength(1);
        expect(await cache.get('one')).toBeUndefined();

        const other = await cache.prepareWrite<number>('two');
        expect(other).toBeDefined();
        expect(await attempts[0]?.set(1)).toBe(true);
        expect(await attempts[0]?.set(2)).toBe(false);
        expect(await cache.get('one')).toBe(1);
        expect(await other?.set(3)).toBe(true);
        expect(await cache.get('two')).toBe(3);
    });

    // #5859 — a newer write revokes an earlier refill's publication permission.
    it('rejects publication after an ordinary write without replacing the newer value', async () => {
        const refill = await cache.prepareWrite<number>('session');
        await cache.set('session', 123);

        expect(await refill?.set(0)).toBe(false);
        expect(await cache.get('session')).toBe(123);
    });

    // #5859 — deletion must not turn a revoked reservation into permission to insert.
    it('rejects a deleted reservation even after another reservation is acquired', async () => {
        const old = await cache.prepareWrite<number>('session');
        await cache.delete('session');
        expect(await old?.set(0)).toBe(false);
        expect(await cache.get('session')).toBeUndefined();

        const current = await cache.prepareWrite<number>('session');
        expect(current).toBeDefined();
        expect(await old?.set(0)).toBe(false);
        expect(await current?.set(123)).toBe(true);
        expect(await cache.get('session')).toBe(123);
    });

    it('registers tags before publication and preserves them after publication', async () => {
        const old = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        await cache.invalidateTags(['sessions']);
        expect(await old?.set(0)).toBe(false);

        const current = await cache.prepareWrite<number>('session', { tags: ['sessions'] });
        expect(await current?.set(123)).toBe(true);
        await cache.invalidateTags(['sessions']);
        expect(await cache.get('session')).toBeUndefined();
    });

    it('rejects an expired reservation without requiring a cache read first', async () => {
        const old = await cache.prepareWrite<number>('session');
        time.incrementTime(CACHE_RESERVATION_TTL);
        expect(await old?.set(0)).toBe(false);

        const current = await cache.prepareWrite<number>('session');
        expect(current).toBeDefined();
        expect(await current?.set(123)).toBe(true);
        expect(await old?.set(0)).toBe(false);
    });

    it('starts the payload TTL when the reserved value is published', async () => {
        const refill = await cache.prepareWrite<number>('session', { ttl: 20 });
        time.incrementTime(CACHE_RESERVATION_TTL - 1);
        expect(await refill?.set(123)).toBe(true);
        time.incrementTime(19);
        expect(await cache.get('session')).toBe(123);
        time.incrementTime(1);
        expect(await cache.get('session')).toBeUndefined();
    });

    it('counts reservations toward capacity and rejects an evicted reservation', async () => {
        cache = new InMemoryCacheStrategy({ cacheSize: 1, cacheTtlProvider: time });
        const refill = await cache.prepareWrite<number>('session');
        await cache.set('other', 456);

        expect(await refill?.set(123)).toBe(false);
        expect(await cache.get('session')).toBeUndefined();
        expect(await cache.get('other')).toBe(456);
    });

    it('does not interpret ordinary string values as reservation metadata', async () => {
        const value = `${CACHE_RESERVATION_PREFIX}ordinary-application-data`;
        await cache.set('session', value);
        expect(await cache.get('session')).toBe(value);

        const refill = await cache.prepareWrite<number>('session');
        expect(refill).toBeDefined();
        expect(await refill?.set(123)).toBe(true);
    });

    it('bounds tag membership during reservation churn and cleans up expired entries', async () => {
        const bounded = new InspectableCacheStrategy({ cacheSize: 3, cacheTtlProvider: time });
        for (let i = 0; i < 20; i++) {
            await bounded.prepareWrite(i === 0 ? '' : `session-${i}`, { tags: ['sessions'] });
        }
        expect(bounded.tagMemberships).toBe(3);

        time.incrementTime(CACHE_RESERVATION_TTL);
        for (let i = 0; i < 20; i++) {
            expect(await bounded.get(i === 0 ? '' : `session-${i}`)).toBeUndefined();
        }
        expect(bounded.tagMemberships).toBe(0);
    });

    it('drops expired tags when the same key is replaced without an intervening read', async () => {
        const bounded = new InspectableCacheStrategy({ cacheSize: 1, cacheTtlProvider: time });
        const expiredTags = Array.from({ length: 20 }, (_, i) => `tag-${i}`);
        for (const tag of expiredTags) {
            await bounded.prepareWrite('session', { tags: [tag] });
            expect(bounded.tagMemberships).toBe(1);
            time.incrementTime(CACHE_RESERVATION_TTL);
        }

        await bounded.set('session', 123, { tags: ['current'] });
        expect(bounded.tagMemberships).toBe(1);
        await bounded.invalidateTags(expiredTags);
        expect(await bounded.get('session')).toBe(123);

        await bounded.invalidateTags(['current']);
        expect(bounded.tagMemberships).toBe(0);
        expect(await bounded.get('session')).toBeUndefined();
    });

    it('preserves previous tags across replacement and removes all memberships on invalidation', async () => {
        const tagged = new InspectableCacheStrategy({ cacheTtlProvider: time });
        await tagged.set('session', 1, { tags: ['previous'] });
        const refill = await tagged.prepareWrite<number>('session', { tags: ['current'] });
        expect(await refill?.set(2)).toBe(true);
        expect(tagged.tagMemberships).toBe(2);

        await tagged.invalidateTags(['previous']);
        expect(await tagged.get('session')).toBeUndefined();
        expect(tagged.tagMemberships).toBe(0);

        await tagged.prepareWrite('session', { tags: ['current', 'another'] });
        await tagged.delete('session');
        expect(tagged.tagMemberships).toBe(0);
    });
});
