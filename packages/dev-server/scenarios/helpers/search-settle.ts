import { INestApplicationContext } from '@nestjs/common';
import { JobState } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    isInspectableJobQueueStrategy,
    JobQueueService,
    RequestContext,
    SearchService,
} from '@vendure/core';

import { ScenarioContext } from '../types';

const DEFAULT_SETTLE_QUEUES = ['apply-collection-filters', 'update-search-index'] as const;
const DEFAULT_SETTLE_TIMEOUT_MS = 180_000;
const DEFAULT_SETTLE_CONFIRM_MS = 250;
const DEFAULT_SETTLE_POLL_MS = 100;

/**
 * Flushes job buffers and waits until all jobs in the specified queues have settled
 * across a quiet confirmation window (exceeding DefaultSearchPlugin's 50ms scope buffer).
 */
export async function waitForQueuesToSettle(
    app: INestApplicationContext,
    options?: {
        queueNames?: readonly string[];
        timeoutMs?: number;
        confirmMs?: number;
        pollMs?: number;
    },
): Promise<void> {
    const configService = app.get(ConfigService);
    const jobQueueService = app.get(JobQueueService);
    const { jobQueueStrategy, prefix = '' } = configService.jobQueueOptions;

    if (!isInspectableJobQueueStrategy(jobQueueStrategy)) {
        throw new Error('Cannot verify job queue settlement: configured JobQueueStrategy is not inspectable');
    }

    const baseQueueNames = options?.queueNames ?? DEFAULT_SETTLE_QUEUES;
    const queueNames = baseQueueNames.map(name => `${prefix}${name}`);
    const timeoutMs = options?.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    const confirmMs = options?.confirmMs ?? DEFAULT_SETTLE_CONFIRM_MS;
    const pollMs = options?.pollMs ?? DEFAULT_SETTLE_POLL_MS;

    await jobQueueService.flush();

    const startTime = Date.now();
    let lastActivity = startTime;

    for (;;) {
        const bufferSizes = await jobQueueService.bufferSize();
        if (Object.values(bufferSizes).some(size => size > 0)) {
            await jobQueueService.flush();
            lastActivity = Date.now();
        }

        const { totalItems, items } = await jobQueueStrategy.findMany({
            filter: {
                queueName: { in: queueNames },
                isSettled: { eq: false },
            },
            take: 25,
        });

        const now = Date.now();
        if (totalItems > 0) {
            lastActivity = now;
        } else if (now - lastActivity >= confirmMs) {
            break;
        }

        if (now - startTime >= timeoutMs) {
            const summary = items.map(j => `${j.queueName}#${String(j.id)} (${j.state})`).join(', ');
            throw new Error(
                `Timed out after ${timeoutMs}ms waiting for scenario jobs to settle ` +
                    `(${totalItems} unsettled in [${queueNames.join(', ')}]: ${summary})`,
            );
        }

        await new Promise(resolve => setTimeout(resolve, pollMs));
    }

    const { totalItems: failedCount, items: failedJobs } = await jobQueueStrategy.findMany({
        filter: {
            queueName: { in: queueNames },
            state: { in: [JobState.FAILED, JobState.CANCELLED] },
        },
        take: 20,
    });
    if (failedCount > 0) {
        const details = failedJobs
            .map(j => `${j.queueName}#${String(j.id)} (${j.state}): ${String(j.error ?? 'unknown error')}`)
            .join('; ');
        throw new Error(`Scenario job(s) failed while settling [${queueNames.join(', ')}]: ${details}`);
    }
}

/**
 * Waits for collection filter jobs to commit, triggers a search reindex (globally by default),
 * and waits for all collection-filter and search-index jobs to settle cleanly before shutdown.
 */
export async function reindexAndSettleSearch(
    scenario: ScenarioContext,
    options?: {
        requestCtx?: RequestContext;
        timeoutMs?: number;
    },
): Promise<void> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    const startTime = Date.now();
    const remainingTimeout = () => {
        const remaining = timeoutMs - (Date.now() - startTime);
        if (remaining <= 0) {
            throw new Error(`Timed out after ${timeoutMs}ms waiting for scenario search reindex to settle`);
        }
        return remaining;
    };

    await waitForQueuesToSettle(scenario.app, {
        queueNames: ['apply-collection-filters'],
        timeoutMs: remainingTimeout(),
    });

    const searchService = scenario.app.get(SearchService);
    const reindexCtx = options?.requestCtx ?? scenario.globalCtx;
    const reindexJob = await searchService.reindex(reindexCtx);
    if (reindexJob.state === JobState.FAILED || reindexJob.state === JobState.CANCELLED) {
        throw new Error(
            `Search reindex failed immediately (job=${String(reindexJob.id)}, state=${reindexJob.state}): ` +
                `${String(reindexJob.error ?? 'unknown error')}`,
        );
    }

    await waitForQueuesToSettle(scenario.app, {
        queueNames: DEFAULT_SETTLE_QUEUES,
        timeoutMs: remainingTimeout(),
    });

    const { jobQueueStrategy } = scenario.app.get(ConfigService).jobQueueOptions;
    if (
        reindexJob.id != null &&
        reindexJob.id !== 'buffered' &&
        isInspectableJobQueueStrategy(jobQueueStrategy)
    ) {
        const settledReindex = await jobQueueStrategy.findOne(reindexJob.id);
        if (!settledReindex || settledReindex.state !== JobState.COMPLETED) {
            throw new Error(
                `Expected search reindex job ${String(reindexJob.id)} to complete, ` +
                    `got state=${String(settledReindex?.state ?? 'missing')}`,
            );
        }
    }
}
