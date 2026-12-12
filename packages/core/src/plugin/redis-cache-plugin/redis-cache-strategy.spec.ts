import { describe, expect, it, vi } from 'vitest';

import { CACHE_RESERVATION_PREFIX } from '../../cache/cache-write-reservation';

import { RedisCacheStrategy } from './redis-cache-strategy';

function createStrategy(maxItemSizeInBytes?: number) {
    const client = { get: vi.fn(), eval: vi.fn() };
    const strategy = new RedisCacheStrategy({ maxItemSizeInBytes });
    Object.assign(strategy, { client });
    return { strategy, client };
}

describe('RedisCacheStrategy guarded writes', () => {
    // #5859 — a failed reservation must not authorize publication.
    it('propagates preparation errors', async () => {
        const { strategy, client } = createStrategy();
        client.eval.mockRejectedValue(new Error('Redis unavailable'));
        await expect(strategy.prepareWrite('session')).rejects.toThrow('Redis unavailable');
    });

    it('returns no handle when the backend declines preparation', async () => {
        const { strategy, client } = createStrategy();
        client.eval.mockResolvedValue(0);
        expect(await strategy.prepareWrite('session')).toBeUndefined();
    });

    it('hides internal markers without hiding ordinary JSON strings', async () => {
        const { strategy, client } = createStrategy();
        const value = `${CACHE_RESERVATION_PREFIX}ordinary-value`;
        client.get.mockResolvedValueOnce(value).mockResolvedValueOnce(JSON.stringify(value));
        expect(await strategy.get('reserved')).toBeUndefined();
        expect(await strategy.get('ordinary')).toBe(value);
    });

    it('preserves the payload size limit for conditional writes', async () => {
        const { strategy, client } = createStrategy(20);
        client.eval.mockResolvedValue(1);
        const reservation = await strategy.prepareWrite<string>('session');
        expect(reservation).toBeDefined();
        await expect(reservation?.set('x'.repeat(21))).rejects.toThrow('maxItemSizeInBytes');
        expect(client.eval).toHaveBeenCalledTimes(1);
    });

    it('propagates publication errors without retrying an unchecked write', async () => {
        const { strategy, client } = createStrategy();
        client.eval.mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('Connection lost'));
        const reservation = await strategy.prepareWrite<string>('session');
        expect(reservation).toBeDefined();
        await expect(reservation?.set('value')).rejects.toThrow('Connection lost');
        expect(client.eval).toHaveBeenCalledTimes(2);
    });

    it.each([-1000, 100, Infinity])('rejects invalid payload TTL %s before reserving', async ttl => {
        const { strategy, client } = createStrategy();
        await expect(strategy.prepareWrite('session', { ttl })).rejects.toThrow('TTL');
        expect(client.eval).not.toHaveBeenCalled();
    });
});
