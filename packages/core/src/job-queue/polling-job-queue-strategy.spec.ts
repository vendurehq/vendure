import { JobState } from '@vendure/common/lib/generated-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InMemoryJobQueueStrategy } from './in-memory-job-queue-strategy';
import { Job } from './job';
import { PollingJobQueueStrategy } from './polling-job-queue-strategy';

describe('PollingJobQueueStrategy', () => {
    let strategy: InMemoryJobQueueStrategy;

    beforeEach(() => {
        strategy = new InMemoryJobQueueStrategy({ concurrency: 1, pollInterval: 10 });
        strategy.init({
            get() {
                return { isWorker: false };
            },
        } as any);
    });

    let activeProcess: ((job: Job) => Promise<any>) | undefined;

    afterEach(async () => {
        vi.useRealTimers();
        // strategy.destroy() does not touch the ActiveQueue timer, so without
        // an explicit stop() the polling loop keeps running against a
        // torn-down mock in the next test. Calling stop() here — rather than
        // at the end of each test body — means it still runs even when the
        // test fails on an assertion or a waitFor timeout above it.
        if (activeProcess) {
            await strategy.stop('test', activeProcess);
            activeProcess = undefined;
        }
        strategy.destroy();
    });

    it('starts the next job as soon as a running job settles instead of waiting for the next poll', async () => {
        const slowPollStrategy = new InMemoryJobQueueStrategy({ concurrency: 1, pollInterval: 500 });
        slowPollStrategy.init({ get: () => ({ isWorker: false }) } as any);
        for (const id of ['job-1', 'job-2', 'job-3', 'job-4']) {
            await slowPollStrategy.add(new Job({ id, queueName: 'test', data: {} }));
        }
        const processed: string[] = [];
        const process = (job: Job) => {
            processed.push(job.id as string);
            return Promise.resolve(true);
        };
        try {
            await slowPollStrategy.start('test', process);
            await vi.waitFor(() => expect(processed).toEqual(['job-1', 'job-2', 'job-3', 'job-4']), {
                timeout: 400,
                interval: 10,
            });
        } finally {
            await slowPollStrategy.stop('test', process);
            slowPollStrategy.destroy();
        }
    });

    it('never runs more jobs than the concurrency limit while draining a backlog', async () => {
        const concurrentStrategy = new InMemoryJobQueueStrategy({ concurrency: 3, pollInterval: 500 });
        concurrentStrategy.init({ get: () => ({ isWorker: false }) } as any);
        for (let i = 1; i <= 12; i++) {
            await concurrentStrategy.add(new Job({ id: `job-${i}`, queueName: 'test', data: {} }));
        }
        const originalNext = concurrentStrategy.next.bind(concurrentStrategy);
        vi.spyOn(concurrentStrategy, 'next').mockImplementation(async (queueName: string) => {
            await new Promise(resolve => setTimeout(resolve, 5));
            return originalNext(queueName);
        });
        let running = 0;
        let maxRunning = 0;
        let completed = 0;
        const process = async (job: Job) => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            await new Promise(resolve => setTimeout(resolve, job.id === 'job-1' ? 2 : 30));
            running--;
            completed++;
            return true;
        };
        try {
            await concurrentStrategy.start('test', process);
            await vi.waitFor(() => expect(completed).toBe(12), { timeout: 400, interval: 10 });
            expect(maxRunning).toBeLessThanOrEqual(3);
        } finally {
            await concurrentStrategy.stop('test', process);
            concurrentStrategy.destroy();
        }
    });

    it('polls again when a job settles while a poll is still claiming jobs', async () => {
        const overlapStrategy = new InMemoryJobQueueStrategy({ concurrency: 2, pollInterval: 500 });
        overlapStrategy.init({ get: () => ({ isWorker: false }) } as any);
        for (const id of ['short', 'long', 'last']) {
            await overlapStrategy.add(new Job({ id, queueName: 'test', data: {} }));
        }
        const originalNext = overlapStrategy.next.bind(overlapStrategy);
        vi.spyOn(overlapStrategy, 'next').mockImplementation(async (queueName: string) => {
            await new Promise(resolve => setTimeout(resolve, 10));
            return originalNext(queueName);
        });
        const durations: Record<string, number> = { short: 2, long: 600, last: 1 };
        const processed: string[] = [];
        const process = async (job: Job) => {
            await new Promise(resolve => setTimeout(resolve, durations[job.id as string]));
            processed.push(job.id as string);
            return true;
        };
        try {
            await overlapStrategy.start('test', process);
            await vi.waitFor(() => expect(processed).toContain('last'), { timeout: 300, interval: 10 });
        } finally {
            await overlapStrategy.stop('test', process);
            overlapStrategy.destroy();
        }
    });

    it('does not retry a failed job before the next poll', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(1, 150);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {}, retries: 2 }));
        const attemptTimes: number[] = [];
        const process = () => {
            attemptTimes.push(Date.now());
            return Promise.reject(new Error('fail'));
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(attemptTimes.length).toBe(3), { timeout: 2000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
            expect(attemptTimes[2] - attemptTimes[1]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('does not retry a failed job early when another job completes', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 150);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        await retryStrategy.add(new Job({ id: 'ok', queueName: 'test', data: {} }));
        const attemptTimes: number[] = [];
        const process = async (job: Job) => {
            if (job.id === 'ok') {
                await new Promise(resolve => setTimeout(resolve, 20));
                return true;
            }
            attemptTimes.push(Date.now());
            if (attemptTimes.length === 1) {
                throw new Error('fail');
            }
            return true;
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(attemptTimes.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('does not postpone the retry poll each time another job fails', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 200);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'early', queueName: 'test', data: {}, retries: 1 }));
        await retryStrategy.add(new Job({ id: 'late', queueName: 'test', data: {}, retries: 1 }));
        const earlyAttempts: number[] = [];
        const process = async (job: Job) => {
            if (job.id === 'early') {
                earlyAttempts.push(Date.now());
            }
            await new Promise(resolve => setTimeout(resolve, job.id === 'early' ? 1 : 150));
            throw new Error('fail');
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(earlyAttempts.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(earlyAttempts[1] - earlyAttempts[0]).toBeLessThan(300);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('does not retry early a job which fails while a poll is still claiming', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 150);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        const originalNext = retryStrategy.next.bind(retryStrategy);
        vi.spyOn(retryStrategy, 'next').mockImplementation(async (queueName: string) => {
            const job = await originalNext(queueName);
            await new Promise(resolve => setTimeout(resolve, 10));
            return job;
        });
        const attemptTimes: number[] = [];
        const process = () => {
            attemptTimes.push(Date.now());
            return attemptTimes.length === 1 ? Promise.reject(new Error('fail')) : Promise.resolve(true);
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(attemptTimes.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('drains the backlog again once the retry poll has run', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(1, 200);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {}, retries: 1 }));
        for (const id of ['job-2', 'job-3', 'job-4', 'job-5']) {
            await retryStrategy.add(new Job({ id, queueName: 'test', data: {} }));
        }
        let attempts = 0;
        const processed: string[] = [];
        const process = (job: Job) => {
            if (job.id === 'job-1' && ++attempts === 1) {
                return Promise.reject(new Error('fail'));
            }
            processed.push(job.id as string);
            return Promise.resolve(true);
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(processed.length).toBe(5), { timeout: 500, interval: 10 });
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('cancels a pending immediate poll when another job then fails', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 150);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        await retryStrategy.add(new Job({ id: 'ok', queueName: 'test', data: {} }));
        let succeedOk: () => void = () => undefined;
        let failFlaky: () => void = () => undefined;
        const attemptTimes: number[] = [];
        const process = (job: Job) => {
            if (job.id === 'ok') {
                return new Promise<void>(resolve => (succeedOk = resolve));
            }
            attemptTimes.push(Date.now());
            if (attemptTimes.length > 1) {
                return Promise.resolve();
            }
            return new Promise<void>((resolve, reject) => (failFlaky = () => reject(new Error('fail'))));
        };
        try {
            await retryStrategy.start('test', process);
            await new Promise(resolve => setTimeout(resolve, 20));
            succeedOk();
            failFlaky();
            await vi.waitFor(() => expect(attemptTimes.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('stops claiming for a settled job when another job fails during the claim', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(3, 200);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        for (const id of ['quick-1', 'quick-2', 'pending-1', 'pending-2']) {
            await retryStrategy.add(new Job({ id, queueName: 'test', data: {} }));
        }
        let failFlaky: () => void = () => undefined;
        let claims = 0;
        const originalNext = retryStrategy.next.bind(retryStrategy);
        vi.spyOn(retryStrategy, 'next').mockImplementation(async (queueName: string) => {
            const job = await originalNext(queueName);
            if (++claims === 4) {
                failFlaky();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            return job;
        });
        const attemptTimes: number[] = [];
        const process = (job: Job) => {
            if (job.id !== 'flaky') {
                return Promise.resolve(true);
            }
            attemptTimes.push(Date.now());
            if (attemptTimes.length > 1) {
                return Promise.resolve(true);
            }
            return new Promise((resolve, reject) => {
                failFlaky = () => reject(new Error('fail'));
            });
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(attemptTimes.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('does not retry a failed job early while its failure is still being saved', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 150);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        await retryStrategy.add(new Job({ id: 'ok', queueName: 'test', data: {} }));
        const originalUpdate = retryStrategy.update.bind(retryStrategy);
        vi.spyOn(retryStrategy, 'update').mockImplementation(async (job: Job) => {
            const isRetry = job.state === JobState.RETRYING;
            await originalUpdate(job);
            if (isRetry) {
                await new Promise(resolve => setTimeout(resolve, 30));
            }
        });
        const attemptTimes: number[] = [];
        const process = async (job: Job) => {
            if (job.id === 'ok') {
                await new Promise(resolve => setTimeout(resolve, 10));
                return true;
            }
            attemptTimes.push(Date.now());
            if (attemptTimes.length === 1) {
                throw new Error('fail');
            }
            return true;
        };
        try {
            await retryStrategy.start('test', process);
            await vi.waitFor(() => expect(attemptTimes.length).toBe(2), { timeout: 1000, interval: 10 });
            expect(attemptTimes[1] - attemptTimes[0]).toBeGreaterThanOrEqual(100);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('does not back off after a job fails while an empty poll is in flight', async () => {
        strategy = new InMemoryJobQueueStrategy({
            concurrency: 2,
            pollInterval: 100,
            maxIdlePollInterval: 1000,
            backoffStrategy: () => 0,
        });
        strategy.init({ get: () => ({ isWorker: false }) } as any);
        vi.useFakeTimers();
        await strategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        let failFlaky: () => void = () => undefined;
        let claims = 0;
        const originalNext = strategy.next.bind(strategy);
        vi.spyOn(strategy, 'next').mockImplementation(async (queueName: string) => {
            const job = await originalNext(queueName);
            if (++claims === 3) {
                failFlaky();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            return job;
        });
        let attempts = 0;
        activeProcess = () => {
            if (++attempts > 1) {
                return Promise.resolve(true);
            }
            return new Promise((resolve, reject) => (failFlaky = () => reject(new Error('fail'))));
        };
        await strategy.start('test', activeProcess);

        await vi.advanceTimersByTimeAsync(250);

        expect(attempts).toBe(2);
    });

    it('does not delay an already scheduled poll when a job fails', async () => {
        const retryStrategy = new InMemoryJobQueueStrategy(2, 400);
        retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await retryStrategy.add(new Job({ id: 'flaky', queueName: 'test', data: {}, retries: 1 }));
        await retryStrategy.add(new Job({ id: 'quick', queueName: 'test', data: {} }));
        const startedAt = Date.now();
        let lateStartedAfter: number | undefined;
        const process = async (job: Job) => {
            if (job.id === 'quick') {
                return true;
            }
            if (job.id === 'late') {
                lateStartedAfter = Date.now() - startedAt;
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 300));
            throw new Error('fail');
        };
        try {
            await retryStrategy.start('test', process);
            await new Promise(resolve => setTimeout(resolve, 100));
            await retryStrategy.add(new Job({ id: 'late', queueName: 'test', data: {} }));
            await vi.waitFor(() => expect(lateStartedAfter).toBeDefined(), { timeout: 1000, interval: 10 });
            expect(lateStartedAfter).toBeLessThan(550);
        } finally {
            await retryStrategy.stop('test', process);
            retryStrategy.destroy();
        }
    });

    it('looks for only one more job after a settled job when the queue is empty', async () => {
        const concurrentStrategy = new InMemoryJobQueueStrategy({ concurrency: 5, pollInterval: 500 });
        concurrentStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await concurrentStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        const next = vi.spyOn(concurrentStrategy, 'next');
        const process = () => Promise.resolve(true);
        try {
            await concurrentStrategy.start('test', process);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(next).toHaveBeenCalledTimes(6);
        } finally {
            await concurrentStrategy.stop('test', process);
            concurrentStrategy.destroy();
        }
    });

    it('keeps the normal poll interval after the backlog is drained', async () => {
        strategy = new InMemoryJobQueueStrategy({
            concurrency: 1,
            pollInterval: 100,
            maxIdlePollInterval: 1000,
        });
        strategy.init({ get: () => ({ isWorker: false }) } as any);
        vi.useFakeTimers();
        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        const next = vi.spyOn(strategy, 'next');
        activeProcess = () => Promise.resolve(true);
        await strategy.start('test', activeProcess);

        await vi.advanceTimersByTimeAsync(150);

        expect(next).toHaveBeenCalledTimes(3);
    });

    it('lets timers run while draining a backlog of jobs which enqueue their successors', async () => {
        const chainStrategy = new InMemoryJobQueueStrategy({ concurrency: 1, pollInterval: 500 });
        chainStrategy.init({ get: () => ({ isWorker: false }) } as any);
        await chainStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        let processed = 0;
        let processedWhenTimerFired: number | undefined;
        const process = async () => {
            processed++;
            if (processed === 1) {
                setTimeout(() => (processedWhenTimerFired = processed), 0);
            }
            if (processed < 50) {
                await chainStrategy.add(new Job({ id: `job-${processed + 1}`, queueName: 'test', data: {} }));
            }
            return true;
        };
        try {
            await chainStrategy.start('test', process);
            await vi.waitFor(() => expect(processed).toBe(50), { timeout: 400, interval: 10 });
            expect(processedWhenTimerFired).toBeLessThan(50);
        } finally {
            await chainStrategy.stop('test', process);
            chainStrategy.destroy();
        }
    });

    it('keeps polling after next() rejects with a value which is not an Error', async () => {
        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        vi.spyOn(strategy, 'next').mockRejectedValueOnce(undefined);
        const processed: string[] = [];
        activeProcess = (job: Job) => {
            processed.push(job.id as string);
            return Promise.resolve(true);
        };

        await strategy.start('test', activeProcess);

        await vi.waitFor(() => expect(processed).toEqual(['job-1']), { timeout: 500, interval: 10 });
    });

    it('releases the concurrency slot even when the settling update() throws', async () => {
        const originalUpdate = strategy.update.bind(strategy);
        vi.spyOn(strategy, 'update').mockImplementation(async (job: Job) => {
            if (job.id === 'job-1' && job.isSettled) {
                // Simulate the settling update for the first job failing,
                // e.g. a transient DB error.
                throw new Error('simulated update failure');
            }
            return originalUpdate(job);
        });

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        await strategy.add(new Job({ id: 'job-2', queueName: 'test', data: {} }));

        const processed: string[] = [];
        const process = async (job: Job) => {
            processed.push(job.id as string);
            return true;
        };
        activeProcess = process;
        await strategy.start('test', process);

        await vi.waitFor(
            () => {
                expect(processed).toEqual(['job-1', 'job-2']);
            },
            { timeout: 2000, interval: 20 },
        );
    });

    it('releases the concurrency slot even when the initial (pre-process) update() throws', async () => {
        const originalUpdate = strategy.update.bind(strategy);
        let updateCallCount = 0;
        vi.spyOn(strategy, 'update').mockImplementation(async (job: Job) => {
            updateCallCount++;
            if (updateCallCount === 1) {
                // Simulate the initial "mark as running" update for the first
                // job failing before process() ever runs.
                throw new Error('simulated update failure');
            }
            return originalUpdate(job);
        });

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        await strategy.add(new Job({ id: 'job-2', queueName: 'test', data: {} }));

        const processed: string[] = [];
        const process = async (job: Job) => {
            processed.push(job.id as string);
            return true;
        };
        activeProcess = process;
        await strategy.start('test', process);

        await vi.waitFor(
            () => {
                expect(processed).toEqual(['job-2']);
            },
            { timeout: 2000, interval: 20 },
        );
    });

    it('keeps an in-flight initial update visible to shutdown, so stop() waits for it', async () => {
        let releaseUpdate: (() => void) | undefined;
        const updateGate = new Promise<void>(resolve => {
            releaseUpdate = resolve;
        });
        const originalUpdate = strategy.update.bind(strategy);
        let sawInitialUpdate = false;
        vi.spyOn(strategy, 'update').mockImplementation(async (job: Job) => {
            if (job.id === 'job-1' && !job.isSettled && !sawInitialUpdate) {
                // Simulate a slow initial "mark as running" update, e.g. a slow
                // DB write, so there is a real window between next() resolving
                // and the job being marked active.
                sawInitialUpdate = true;
                await updateGate;
            }
            return originalUpdate(job);
        });

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));

        const processed: string[] = [];
        const process = async (job: Job) => {
            processed.push(job.id as string);
            return true;
        };
        activeProcess = process;
        await strategy.start('test', process);

        await vi.waitFor(() => expect(sawInitialUpdate).toBe(true), { timeout: 2000, interval: 10 });

        // If the job isn't tracked as active yet, stop() would see zero active
        // jobs and resolve immediately, letting shutdown continue before the
        // job is ever processed.
        const stopPromise = strategy.stop('test', process);
        activeProcess = undefined;
        releaseUpdate?.();
        await stopPromise;

        expect(processed).toEqual(['job-1']);
    });

    it('backs off up to maxIdlePollInterval while idle, and resets once a job is found', async () => {
        strategy = new InMemoryJobQueueStrategy({
            concurrency: 1,
            pollInterval: 10,
            maxIdlePollInterval: 80,
        });
        strategy.init({ get: () => ({ isWorker: false }) } as any);
        vi.useFakeTimers();
        const next = vi.spyOn(strategy, 'next');
        const processed: string[] = [];
        const process = async (job: Job) => {
            processed.push(job.id as string);
        };
        activeProcess = process;
        await strategy.start('test', process);

        // Without the backoff this is ~40 polls: 10ms, then 20, 40, 80, 80, ...
        await vi.advanceTimersByTimeAsync(400);
        expect(next.mock.calls.length).toBeLessThan(12);

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        for (let i = 0; i < 100 && !processed.length; i++) {
            await vi.advanceTimersByTimeAsync(1);
        }
        expect(processed).toEqual(['job-1']);
        const callsAfterJob = next.mock.calls.length;
        // Reset to pollInterval, so the next polls come at +10ms and +30ms rather than +80ms.
        await vi.advanceTimersByTimeAsync(35);
        expect(next.mock.calls.length).toBeGreaterThanOrEqual(callsAfterJob + 2);
    });

    it('does not back off when one concurrency slot finds a job and another does not', async () => {
        strategy = new InMemoryJobQueueStrategy({
            concurrency: 100,
            pollInterval: 10,
            maxIdlePollInterval: 80,
        });
        strategy.init({ get: () => ({ isWorker: false }) } as any);
        vi.useFakeTimers();
        let rounds = 0;
        let lastCallAt = 0;
        // The first slot of each round finds a job and the others find nothing. Calls in
        // the same round are well under 5ms apart; rounds are at least pollInterval apart.
        vi.spyOn(strategy, 'next').mockImplementation(async () => {
            const newRound = Date.now() - lastCallAt > 5;
            lastCallAt = Date.now();
            return newRound ? new Job({ id: `job-${++rounds}`, queueName: 'test', data: {} }) : undefined;
        });
        vi.spyOn(strategy, 'update').mockResolvedValue(undefined);
        const releases: Array<() => void> = [];
        const process = () => new Promise<void>(resolve => releases.push(resolve));
        activeProcess = process;
        await strategy.start('test', process);

        await vi.advanceTimersByTimeAsync(300);

        // At 10ms per round this is ~30 rounds; backing off to 80ms would give ~6.
        const measuredRounds = rounds;
        releases.forEach(release => release());
        await vi.advanceTimersByTimeAsync(0);
        expect(measuredRounds).toBeGreaterThan(15);
    });

    // #4949 — a job claimed by an in-flight next() must not be left RUNNING by shutdown
    it('waits for a job claimed by an in-flight next() before stop() resolves', async () => {
        let releaseNext: (() => void) | undefined;
        const nextGate = new Promise<void>(resolve => {
            releaseNext = resolve;
        });
        const originalNext = strategy.next.bind(strategy);
        let sawNext = false;
        vi.spyOn(strategy, 'next').mockImplementation(async (queueName: string) => {
            if (!sawNext) {
                // Simulate a slow claim: the SQL strategy marks the row RUNNING inside next(),
                // so the job is already taken before ActiveQueue knows about it.
                sawNext = true;
                await nextGate;
            }
            return originalNext(queueName);
        });

        let releaseProcess: (() => void) | undefined;
        const processGate = new Promise<void>(resolve => {
            releaseProcess = resolve;
        });
        const process = async () => {
            await processGate;
            return true;
        };

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        activeProcess = process;
        let stopPromise: Promise<unknown> | undefined;
        try {
            await strategy.start('test', process);
            await vi.waitFor(() => expect(sawNext).toBe(true), { timeout: 2000, interval: 10 });

            let stopped = false;
            stopPromise = strategy.stop('test', process).then(() => (stopped = true));
            activeProcess = undefined;
            releaseNext?.();

            // stop() always sleeps 1s before resolving, so wait past that to prove it is
            // still waiting on the claimed job rather than on its own delay.
            await new Promise(resolve => setTimeout(resolve, 1200));
            expect(stopped).toBe(false);
        } finally {
            // Release both gates even when an assertion above fails, so stop() is not
            // left waiting out its 20s timeout in the background.
            releaseNext?.();
            releaseProcess?.();
        }
        await stopPromise;
        const settled = await strategy.findOne('job-1');
        expect(settled?.state).toBe(JobState.COMPLETED);
    });

    // #4949 — once stop() is called, the polling loop must not claim further jobs
    it('does not claim more jobs after stop() lands during an in-flight next()', async () => {
        const concurrentStrategy = new InMemoryJobQueueStrategy({ concurrency: 2, pollInterval: 10 });
        concurrentStrategy.init({ get: () => ({ isWorker: false }) } as any);
        let releaseNext: (() => void) | undefined;
        const nextGate = new Promise<void>(resolve => {
            releaseNext = resolve;
        });
        const originalNext = concurrentStrategy.next.bind(concurrentStrategy);
        let sawNext = false;
        vi.spyOn(concurrentStrategy, 'next').mockImplementation(async (queueName: string) => {
            if (!sawNext) {
                sawNext = true;
                await nextGate;
            }
            return originalNext(queueName);
        });

        await concurrentStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        await concurrentStrategy.add(new Job({ id: 'job-2', queueName: 'test', data: {} }));
        const processed: string[] = [];
        const process = async (job: Job) => {
            processed.push(job.id as string);
            return true;
        };
        let stopPromise: Promise<void> | undefined;
        try {
            await concurrentStrategy.start('test', process);
            await vi.waitFor(() => expect(sawNext).toBe(true), { timeout: 2000, interval: 10 });

            stopPromise = concurrentStrategy.stop('test', process);
            releaseNext?.();
            await stopPromise;

            expect(processed).toEqual(['job-1']);
            expect((await concurrentStrategy.findOne('job-2'))?.state).toBe(JobState.PENDING);
        } finally {
            // This strategy is not covered by afterEach, so stop its polling loop here
            // even when the waitFor above times out.
            releaseNext?.();
            await (stopPromise ?? concurrentStrategy.stop('test', process));
            concurrentStrategy.destroy();
        }
    });

    // #4949 — a claim still in flight when the graceful shutdown times out must not start the job
    it.each([
        ['next() claim', 'next'],
        ['initial update()', 'update'],
    ] as const)(
        'defers a job whose %s outlasts the graceful shutdown timeout instead of running it',
        async (_label, slowMethod) => {
            const shortTimeoutStrategy = new InMemoryJobQueueStrategy({
                concurrency: 1,
                pollInterval: 10,
                gracefulShutdownTimeout: 100,
            });
            shortTimeoutStrategy.init({ get: () => ({ isWorker: false }) } as any);
            let releaseGate: (() => void) | undefined;
            const gate = new Promise<void>(resolve => {
                releaseGate = resolve;
            });
            let sawSlowCall = false;
            if (slowMethod === 'next') {
                const originalNext = shortTimeoutStrategy.next.bind(shortTimeoutStrategy);
                vi.spyOn(shortTimeoutStrategy, 'next').mockImplementation(async (queueName: string) => {
                    if (!sawSlowCall) {
                        sawSlowCall = true;
                        await gate;
                    }
                    return originalNext(queueName);
                });
            }
            // Record every state the queue persists for the job, so the assertion waits for the
            // queue to actually act on the claimed job rather than reading it before it is claimed.
            const persistedStates: JobState[] = [];
            const originalUpdate = shortTimeoutStrategy.update.bind(shortTimeoutStrategy);
            vi.spyOn(shortTimeoutStrategy, 'update').mockImplementation(async (job: Job) => {
                if (slowMethod === 'update' && !job.isSettled && !sawSlowCall) {
                    sawSlowCall = true;
                    await gate;
                }
                await originalUpdate(job);
                persistedStates.push(job.state);
            });

            await shortTimeoutStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
            const processed: string[] = [];
            const process = async (job: Job) => {
                processed.push(job.id as string);
                return true;
            };
            try {
                await shortTimeoutStrategy.start('test', process);
                await vi.waitFor(() => expect(sawSlowCall).toBe(true), { timeout: 2000, interval: 10 });

                // stop() gives up after 100ms and resolves while the slow call is still pending.
                await shortTimeoutStrategy.stop('test', process);
                releaseGate?.();

                await vi.waitFor(
                    () =>
                        expect(
                            persistedStates.some(
                                state => state === JobState.PENDING || state === JobState.COMPLETED,
                            ),
                        ).toBe(true),
                    { timeout: 2000, interval: 10 },
                );
                expect(persistedStates).not.toContain(JobState.COMPLETED);
                expect((await shortTimeoutStrategy.findOne('job-1'))?.state).toBe(JobState.PENDING);
                expect(processed).toEqual([]);
            } finally {
                releaseGate?.();
                shortTimeoutStrategy.destroy();
            }
        },
    );

    // #4949 — a forced stop landing just after the initial update must still keep the job from completing
    it.each([0, 1, 2, 3, 4])(
        'defers the job when a forced stop lands %i microtasks after its initial update',
        async depth => {
            // A negative timeout makes stop() force the stop synchronously on its first poll.
            const forcedStrategy = new InMemoryJobQueueStrategy({
                concurrency: 1,
                pollInterval: 10,
                gracefulShutdownTimeout: -1,
            });
            forcedStrategy.init({ get: () => ({ isWorker: false }) } as any);
            const process = async () => {
                await new Promise(resolve => setTimeout(resolve, 50));
                return true;
            };
            let stopPromise: Promise<void> | undefined;
            const originalUpdate = forcedStrategy.update.bind(forcedStrategy);
            vi.spyOn(forcedStrategy, 'update').mockImplementation(async (job: Job) => {
                await originalUpdate(job);
                if (!stopPromise && job.state === JobState.RUNNING) {
                    let delay = Promise.resolve();
                    for (let i = 0; i < depth; i++) {
                        delay = delay.then(() => undefined);
                    }
                    stopPromise = delay.then(() => forcedStrategy.stop('test', process));
                }
            });
            try {
                await forcedStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
                await forcedStrategy.start('test', process);
                await vi.waitFor(() => expect(stopPromise).toBeDefined(), { timeout: 2000, interval: 5 });
                await stopPromise;

                expect((await forcedStrategy.findOne('job-1'))?.state).toBe(JobState.PENDING);
            } finally {
                forcedStrategy.destroy();
            }
        },
    );

    // #5440 — a job cancelled while running stays CANCELLED whatever its process function returns
    it.each([
        ['undefined', undefined],
        ['a string', 'done'],
        ['an object', { processed: 3 }],
    ])('keeps a job cancelled while running as CANCELLED when process returns %s', async (_, returnValue) => {
        let releaseProcess: (() => void) | undefined;
        const processGate = new Promise<void>(resolve => {
            releaseProcess = resolve;
        });
        let runningJob: Job | undefined;
        const process = async (job: Job) => {
            runningJob = job;
            await processGate;
            return returnValue;
        };

        let released = false;
        const updatesAfterRelease: Job[] = [];
        const originalUpdate = strategy.update.bind(strategy);
        vi.spyOn(strategy, 'update').mockImplementation(async (job: Job) => {
            if (released && job === runningJob) {
                updatesAfterRelease.push(job);
            }
            return originalUpdate(job);
        });

        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        activeProcess = process;
        await strategy.start('test', process);
        await vi.waitFor(() => expect(runningJob).toBeDefined(), { timeout: 2000, interval: 10 });

        // The inherited cancelJob() cancels a stored copy, as the SQL strategy does, so only
        // the ActiveQueue cancellation poll can reach the running job.
        await PollingJobQueueStrategy.prototype.cancelJob.call(strategy, 'job-1');
        await vi.waitFor(() => expect(runningJob?.state).toBe(JobState.CANCELLED), {
            timeout: 2000,
            interval: 10,
        });

        released = true;
        releaseProcess?.();
        // Wait for the settling write so the assertion cannot read the store before it.
        await vi.waitFor(() => expect(updatesAfterRelease.length).toBe(1), { timeout: 2000, interval: 10 });

        const settled = await strategy.findOne('job-1');
        expect(settled?.state).toBe(JobState.CANCELLED);
    });

    // #5440
    it('keeps a job cancelled while running as CANCELLED when process returns a non-Job value', async () => {
        await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));

        const process = async (job: Job) => {
            await strategy.cancelJob(job.id as string);
            await vi.waitFor(() => expect(job.state).toBe(JobState.CANCELLED), {
                timeout: 2000,
                interval: 10,
            });
            return 'done';
        };
        activeProcess = process;
        await strategy.start('test', process);

        await vi.waitFor(
            async () => {
                const job = await strategy.findOne('job-1');
                expect(job?.isSettled).toBe(true);
                expect(job?.state).toBe(JobState.CANCELLED);
            },
            { timeout: 2000, interval: 20 },
        );
    });

    describe('with retries and no backoff delay', () => {
        let retryStrategy: InMemoryJobQueueStrategy;
        let retryProcess: ((job: Job) => Promise<any>) | undefined;

        beforeEach(() => {
            retryStrategy = new InMemoryJobQueueStrategy({
                concurrency: 1,
                pollInterval: 10,
                backoffStrategy: () => 0,
            });
            retryStrategy.init({ get: () => ({ isWorker: false }) } as any);
        });

        afterEach(async () => {
            if (retryProcess) {
                await retryStrategy.stop('test', retryProcess);
                retryProcess = undefined;
            }
            retryStrategy.destroy();
        });

        it('runs a failing job once more for its retry, then settles it as FAILED', async () => {
            const attempts: number[] = [];
            const process = (job: Job) => {
                attempts.push(job.attempts);
                return Promise.reject(new Error('boom'));
            };
            await retryStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {}, retries: 1 }));
            retryProcess = process;
            await retryStrategy.start('test', process);

            await vi.waitFor(
                async () => expect((await retryStrategy.findOne('job-1'))?.state).toBe(JobState.FAILED),
                { timeout: 2000, interval: 10 },
            );
            expect(attempts).toEqual([1, 2]);
        });

        it('does not retry a job which was cancelled while running and then fails', async () => {
            const attempts: number[] = [];
            const process = async (job: Job) => {
                attempts.push(job.attempts);
                await retryStrategy.cancelJob(job.id as string);
                throw new Error('boom');
            };
            await retryStrategy.add(new Job({ id: 'job-1', queueName: 'test', data: {}, retries: 1 }));
            retryProcess = process;
            await retryStrategy.start('test', process);

            await vi.waitFor(() => expect(attempts.length).toBe(1), { timeout: 2000, interval: 10 });
            // Give the queue time to claim the job again, which it would do with no backoff delay.
            await new Promise(resolve => setTimeout(resolve, 200));

            expect(attempts).toEqual([1]);
            const stored = await retryStrategy.findOne('job-1');
            expect(stored?.state).toBe(JobState.CANCELLED);
            expect(stored?.attempts).toBe(1);
        });
    });
});
