import { Injector, Job } from '@vendure/core';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BullMQJobQueueStrategy } from '../src/bullmq/bullmq-job-queue-strategy';
import { BULLMQ_PLUGIN_OPTIONS } from '../src/bullmq/constants';
import { JobListIndexService } from '../src/bullmq/job-list-index.service';
import { RedisHealthIndicator } from '../src/bullmq/redis-health-indicator';

const redisHost = '127.0.0.1';
const redisPort = process.env.CI ? +(process.env.E2E_REDIS_PORT || 6379) : 6379;
const PREFIX = 'remove-settled-e2e';
const QUEUE_A = 'remove-a';
const QUEUE_B = 'remove-b';
const QUEUE_FAILING = 'remove-failing';

async function createStrategy() {
    const providers = new Map<unknown, unknown>([
        [
            BULLMQ_PLUGIN_OPTIONS,
            {
                connection: { host: redisHost, port: redisPort, maxRetriesPerRequest: null },
                workerOptions: { prefix: PREFIX },
                queueOptions: { prefix: PREFIX },
            },
        ],
        [JobListIndexService, { register: () => undefined, close: () => Promise.resolve() }],
        [RedisHealthIndicator, { isHealthy: () => Promise.resolve({ redis: { status: 'up' } }) }],
    ]);
    const strategy = new BullMQJobQueueStrategy();
    await strategy.init({ get: (token: unknown) => providers.get(token) } as unknown as Injector);
    return strategy;
}

describe('BullMQJobQueueStrategy.removeSettledJobs()', () => {
    let strategy: BullMQJobQueueStrategy;
    let redis: Redis;

    async function deleteTestKeys() {
        const keys = await redis.keys(`${PREFIX}:*`);
        if (keys.length) {
            await redis.del(...keys);
        }
    }

    /** Adds one job per queue name, waits until they are all settled and returns their ids. */
    async function addSettledJobs(...queueNames: string[]) {
        const ids: string[] = [];
        for (const queueName of queueNames) {
            const job = await strategy.add(new Job({ queueName, data: {} }));
            ids.push(job.id as string);
        }
        await vi.waitFor(async () => {
            const jobs = await strategy.findManyById(ids);
            expect(jobs.filter(job => job.isSettled).length).toBe(ids.length);
        }, 5000);
        // Jobs which finish in the same millisecond as the cutoff are not older than it
        await new Promise(resolve => setTimeout(resolve, 5));
        return ids;
    }

    async function remainingIds(ids: string[]) {
        return (await strategy.findManyById(ids)).map(job => job.id);
    }

    beforeAll(async () => {
        redis = new Redis({ host: redisHost, port: redisPort });
        await deleteTestKeys();
        strategy = await createStrategy();
        await strategy.start(QUEUE_A, () => Promise.resolve());
        await strategy.start(QUEUE_B, () => Promise.resolve());
        await strategy.start(QUEUE_FAILING, () => Promise.reject(new Error('deliberate failure')));
    });

    beforeEach(async () => {
        await strategy.removeSettledJobs();
    });

    afterAll(async () => {
        await strategy.destroy();
        await deleteTestKeys();
        await redis.quit();
    });

    it('removes the settled jobs of all queues without arguments', async () => {
        const ids = await addSettledJobs(QUEUE_A, QUEUE_B, QUEUE_FAILING);

        expect(await strategy.removeSettledJobs()).toBe(3);
        expect(await remainingIds(ids)).toEqual([]);
    });

    it('removes only the jobs of the given queues', async () => {
        const [a1, b, a2, failed] = await addSettledJobs(QUEUE_A, QUEUE_B, QUEUE_A, QUEUE_FAILING);

        expect(await strategy.removeSettledJobs([QUEUE_A])).toBe(2);
        expect(await remainingIds([a1, b, a2, failed])).toEqual([b, failed]);

        expect(await strategy.removeSettledJobs([QUEUE_B, QUEUE_FAILING])).toBe(2);
        expect(await remainingIds([b, failed])).toEqual([]);
    });

    it('removes only the jobs which settled before olderThan', async () => {
        const oldIds = await addSettledJobs(QUEUE_A, QUEUE_FAILING);
        const olderThan = new Date();
        const newIds = await addSettledJobs(QUEUE_A, QUEUE_FAILING);

        expect(await strategy.removeSettledJobs([], olderThan)).toBe(2);
        expect(await remainingIds([...oldIds, ...newIds])).toEqual(newIds);
    });

    it('combines queueNames and olderThan', async () => {
        const [oldA, oldB] = await addSettledJobs(QUEUE_A, QUEUE_B);
        const olderThan = new Date();
        const [newA, newB] = await addSettledJobs(QUEUE_A, QUEUE_B);

        expect(await strategy.removeSettledJobs([QUEUE_A], olderThan)).toBe(1);
        expect(await remainingIds([oldA, oldB, newA, newB])).toEqual([oldB, newA, newB]);
    });

    it('checks every settled job when there are more than one batch', async () => {
        await addSettledJobs(...Array.from({ length: 230 }, (_, i) => (i % 2 ? QUEUE_A : QUEUE_B)));

        expect(await strategy.removeSettledJobs([QUEUE_A])).toBe(115);
        expect(await strategy.removeSettledJobs([QUEUE_B])).toBe(115);
    });
});
