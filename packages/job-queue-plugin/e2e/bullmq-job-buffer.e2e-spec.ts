import { Injector, Job } from '@vendure/core';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BULLMQ_PLUGIN_OPTIONS } from '../src/bullmq/constants';
import { RedisJobBufferStorageStrategy } from '../src/bullmq/redis-job-buffer-storage-strategy';
import { BullMQPluginOptions } from '../src/bullmq/types';

const redisHost = '127.0.0.1';
const redisPort = process.env.CI ? +(process.env.E2E_REDIS_PORT || 6379) : 6379;
const PREFIX = 'job-buffer-e2e';

describe('RedisJobBufferStorageStrategy flush', () => {
    let redis: Redis;

    async function deleteTestKeys() {
        const keys = await redis.keys(`${PREFIX}:*`);
        if (keys.length) {
            await redis.del(...keys);
        }
    }

    beforeAll(async () => {
        redis = new Redis({ host: redisHost, port: redisPort });
        await deleteTestKeys();
    });

    afterAll(async () => {
        await deleteTestKeys();
        await redis.quit();
    });

    function createStrategy(connection: Redis) {
        const options: BullMQPluginOptions = { connection, workerOptions: { prefix: PREFIX } };
        const strategy = new RedisJobBufferStorageStrategy();
        strategy.init({
            get: (token: unknown) => (token === BULLMQ_PLUGIN_OPTIONS ? options : undefined),
        } as unknown as Injector);
        return strategy;
    }

    function createJob(n: number) {
        return new Job({ queueName: 'buffer-test', data: { n } });
    }

    it('keeps a job added while the buffer is being flushed', async () => {
        const supplied = new Redis({ host: redisHost, port: redisPort, maxRetriesPerRequest: null });
        try {
            const strategy = createStrategy(supplied);
            const otherStrategy = createStrategy(redis);
            const bufferId = 'flush-race';
            await strategy.add(bufferId, createJob(1));
            await strategy.add(bufferId, createJob(2));

            // Another client adds a job after each command of the flush has run,
            // before the flush sees the reply to that command
            const added = [1, 2];
            const sendCommand = supplied.sendCommand.bind(supplied);
            const spy = vi.spyOn(supplied, 'sendCommand').mockImplementation((async (command: any) => {
                const reply = await sendCommand(command);
                const n = added.length + 1;
                added.push(n);
                await otherStrategy.add(bufferId, createJob(n));
                return reply;
            }) as any);

            const first = await strategy.flush([bufferId]);
            spy.mockRestore();
            expect(added.length).toBeGreaterThan(2);
            const second = await strategy.flush([bufferId]);

            const flushed = [...first[bufferId], ...second[bufferId]].map(job => job.data.n).sort();
            expect(flushed).toEqual(added);
        } finally {
            supplied.disconnect();
        }
    });

    it('does not delete the buffer if it cannot be read', async () => {
        const bufferId = 'unreadable';
        const key = `${PREFIX}:vendure-job-buffer:${bufferId}`;
        await redis.set(key, 'not a list');

        await expect(createStrategy(redis).flush([bufferId])).rejects.toThrow('WRONGTYPE');
        expect(await redis.get(key)).toBe('not a list');
    });
});
