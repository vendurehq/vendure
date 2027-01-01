import { JobState } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { Job } from '../../job-queue/job';

import { SqlJobQueueStrategy } from './sql-job-queue-strategy';

function createStrategy(dbType: string, failFirstUpdate = false) {
    const saved: any[] = [];
    const execute = vi.fn(async () => {
        if (failFirstUpdate && saved.length === 1) {
            throw new Error('Data too long for column');
        }
    });
    const builder: any = {
        update: () => builder,
        set: (record: any) => {
            saved.push(record);
            return builder;
        },
        where: () => builder,
        andWhere: () => builder,
        execute,
    };
    const strategy = new SqlJobQueueStrategy();
    (strategy as any).rawConnection = {
        isInitialized: true,
        options: { type: dbType },
        getRepository: () => ({ createQueryBuilder: () => builder }),
    };
    return { strategy, saved };
}

function failedJob(message: string) {
    const job = new Job({ id: 1, queueName: 'q', data: {}, retries: 0 });
    job.start();
    job.fail(new Error(message));
    return job;
}

describe('SqlJobQueueStrategy.update() error handling', () => {
    it('cuts a long error to the VARCHAR(255) of MySQL and MariaDB', async () => {
        for (const type of ['mysql', 'mariadb']) {
            const { strategy, saved } = createStrategy(type);
            await strategy.update(failedJob('x'.repeat(5000)));
            expect(saved).toHaveLength(1);
            expect(saved[0].state).toBe(JobState.FAILED);
            expect(saved[0].error.length).toBeLessThanOrEqual(255);
            expect(saved[0].error.startsWith('xxx')).toBe(true);
        }
    });

    it('keeps short errors and long errors on databases without the limit as they are', async () => {
        const short = createStrategy('mysql');
        await short.strategy.update(failedJob('boom'));
        expect(short.saved[0].error).toBe('boom');

        const long = createStrategy('postgres');
        await long.strategy.update(failedJob('x'.repeat(5000)));
        expect(long.saved[0].error).toHaveLength(5000);
    });

    it('falls back to saving the state alone when the full update throws', async () => {
        const { strategy, saved } = createStrategy('postgres', true);
        await strategy.update(failedJob('x'.repeat(5000)));
        expect(saved).toHaveLength(2);
        expect(saved[1].state).toBe(JobState.FAILED);
        expect(saved[1].isSettled).toBe(true);
        expect(saved[1]).not.toHaveProperty('result');
        expect(saved[1]).not.toHaveProperty('data');
    });

    it('falls back to the state the job had when the update was requested', async () => {
        const { strategy, saved } = createStrategy('postgres', true);
        const job = new Job({ id: 1, queueName: 'q', data: {}, retries: 0 });
        job.start();
        job.setProgress(50);
        const pending = strategy.update(job);
        // The job settles while the progress write is still failing.
        job.complete('done');
        await pending;
        expect(saved).toHaveLength(2);
        expect(saved[1].state).toBe(JobState.RUNNING);
        expect(saved[1].isSettled).toBe(false);
        expect(saved[1].settledAt).toBeUndefined();
    });

    it('does not throw on a non-string error message when the column is limited', async () => {
        const { strategy, saved } = createStrategy('mysql');
        const job = new Job({ id: 1, queueName: 'q', data: {}, retries: 0 });
        job.start();
        job.fail({ message: 42 });
        await strategy.update(job);
        expect(saved[0].error).toBe('42');
    });

    it('keeps the start time in the fallback write', async () => {
        const { strategy, saved } = createStrategy('postgres', true);
        await strategy.update(failedJob('x'.repeat(5000)));
        expect(saved[1].startedAt).toBeInstanceOf(Date);
    });

    it('applies the writes of one job in order, so an older fallback can not replace a newer state', async () => {
        const { strategy, saved } = createStrategy('postgres', true);
        const job = new Job({ id: 1, queueName: 'q', data: {}, retries: 2 });
        job.start();
        job.setProgress(10);
        // The first write fails and falls back, while the failure is requested right after it.
        const progress = strategy.update(job);
        job.fail(new Error('boom'));
        const failure = strategy.update(job);
        await Promise.all([progress, failure]);
        const states = saved.map(r => r.state);
        // saved: progress full write (fails), progress fallback (RUNNING), then failure write (RETRYING)
        expect(states).toEqual([JobState.RUNNING, JobState.RUNNING, JobState.RETRYING]);
    });
});
