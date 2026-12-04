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

    it('keeps a job added while the buffer is being flushed', async () => {
        const supplied = new Redis({ host: redisHost, port: redisPort, maxRetriesPerRequest: null });
        try {
            const options: BullMQPluginOptions = { connection: supplied, workerOptions: { prefix: PREFIX } };
            const strategy = new RedisJobBufferStorageStrategy();
            strategy.init({
                get: (token: unknown) => (token === BULLMQ_PLUGIN_OPTIONS ? options : undefined),
            } as unknown as Injector);
            const bufferId = 'flush-race';
            await strategy.add(bufferId, new Job({ queueName: 'buffer-test', data: { n: 1 } }));
            await strategy.add(bufferId, new Job({ queueName: 'buffer-test', data: { n: 2 } }));
            const lateJob = new Job({ queueName: 'buffer-test', data: { n: 3 } });

            // Another caller adds a job right after the buffer has been read
            let lateJobAdded = false;
            const lrange = supplied.lrange.bind(supplied);
            vi.spyOn(supplied, 'lrange').mockImplementation((async (key: string, start: number, stop: number) => {
                const items = await lrange(key, start, stop);
                await strategy.add(bufferId, lateJob);
                lateJobAdded = true;
                return items;
            }) as any);

            const first = await strategy.flush([bufferId]);
            if (!lateJobAdded) {
                await strategy.add(bufferId, lateJob);
            }
            const second = await strategy.flush([bufferId]);

            const flushed = [...first[bufferId], ...second[bufferId]].map(job => job.data.n).sort();
            expect(flushed).toEqual([1, 2, 3]);
        } finally {
            supplied.disconnect();
        }
    });
});
