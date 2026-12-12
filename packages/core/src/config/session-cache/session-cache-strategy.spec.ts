import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CACHE_RESERVATION_TTL } from '../../cache/cache-write-reservation';
import { CacheService } from '../../cache/cache.service';
import { Injector } from '../../common/injector';
import { ConfigService } from '../config.service';
import { InMemoryCacheStrategy } from '../system/in-memory-cache-strategy';

import { DefaultSessionCacheStrategy } from './default-session-cache-strategy';
import { InMemorySessionCacheStrategy } from './in-memory-session-cache-strategy';
import { CachedSession, SessionCacheStrategy } from './session-cache-strategy';

function session(token: string, activeOrderId = 123): CachedSession {
    return {
        id: 1,
        token,
        activeOrderId,
        activeChannelId: 2,
        expires: new Date(Date.now() + 3_600_000),
        cacheExpiry: Date.now() / 1000 + 60,
        user: { id: 3, identifier: 'customer', verified: true, channelPermissions: [] },
        authenticationStrategy: 'native',
        apiType: 'shop',
    };
}

const strategies = [
    {
        name: 'DefaultSessionCacheStrategy',
        create: () => {
            const cache = new InMemoryCacheStrategy();
            const service = new CacheService({ systemOptions: { cacheStrategy: cache } } as ConfigService);
            const strategy = new DefaultSessionCacheStrategy({ cachePrefix: 'custom-session-prefix' });
            strategy.init({ get: () => service } as unknown as Injector);
            return strategy;
        },
    },
    { name: 'InMemorySessionCacheStrategy', create: () => new InMemorySessionCacheStrategy() },
];

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe.each(strategies)('$name guarded refills', ({ create }) => {
    let cache: SessionCacheStrategy;

    beforeEach(() => {
        cache = create();
    });

    // #5859 — reservations for separate customers must remain independent.
    it('isolates tokens and preserves complete session data, including dates', async () => {
        const one = session('one');
        const two = session('two', 456);
        const first = await cache.prepareRefill?.('one');
        const second = await cache.prepareRefill?.('two');

        expect(await cache.get('one')).toBeUndefined();
        expect(await cache.prepareRefill?.('one')).toBeUndefined();
        expect(await first?.set(two)).toBe(false);
        expect(await second?.set(two)).toBe(true);
        expect(await first?.set(one)).toBe(true);
        expect(await cache.get('one')).toEqual(one);
        expect(await cache.get('two')).toEqual(two);
        expect(await first?.set(session('one', 789))).toBe(false);
    });

    it.each(['write', 'delete', 'clear'] as const)('revokes a pending refill after %s', async operation => {
        const refill = await cache.prepareRefill?.('one');
        const newer = session('one', 456);
        if (operation === 'write') {
            await cache.set(newer);
        } else if (operation === 'delete') {
            await cache.delete('one');
        } else {
            await cache.clear();
        }

        expect(await refill?.set(session('one'))).toBe(false);
        expect(await cache.get('one')).toEqual(operation === 'write' ? newer : undefined);
    });

    it('allows recovery after an abandoned reservation expires', async () => {
        const older = await cache.prepareRefill?.('one');
        vi.advanceTimersByTime(CACHE_RESERVATION_TTL);
        const current = await cache.prepareRefill?.('one');

        expect(await older?.set(session('one'))).toBe(false);
        expect(await current?.set(session('one', 456))).toBe(true);
        expect((await cache.get('one'))?.activeOrderId).toBe(456);
    });
});

describe('InMemorySessionCacheStrategy reservation bounds', () => {
    it('counts reservations toward capacity even for an empty token', async () => {
        const cache = new InMemorySessionCacheStrategy(1);
        const older = await cache.prepareRefill('');
        const current = await cache.prepareRefill('one');

        expect(await older?.set(session(''))).toBe(false);
        expect(await current?.set(session('one'))).toBe(true);
        expect(cache.get('')).toBeUndefined();
    });

    it('publishes atomically without calling an overridable ordinary setter', async () => {
        const cache = new InMemorySessionCacheStrategy();
        const ordinarySet = vi.spyOn(cache, 'set').mockImplementation(() => Promise.resolve());
        const refill = await cache.prepareRefill('one');

        expect(await refill?.set(session('one'))).toBe(true);
        expect(ordinarySet).not.toHaveBeenCalled();
        expect(cache.get('one')).toEqual(session('one'));
    });
});
