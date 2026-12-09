import { CurrencyCode, JobState } from '@vendure/common/lib/generated-types';
import { ConfigService, DefaultJobQueuePlugin, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { PluginWithJobQueue } from './fixtures/test-plugins/with-job-queue';
import {
    cancelJobDocument,
    getRunningJobsDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';
import { pollUntil } from './utils/poll-until';

describe('JobQueue', () => {
    const activeConfig = testConfig();
    if (activeConfig.dbConnectionOptions.type === 'sqljs') {
        it.only('skip JobQueue tests for sqljs', () => {
            // The tests in this suite will fail when running on sqljs because
            // the DB state is not persisted after shutdown. In this case it is
            // an acceptable tradeoff to just skip them, since the other DB engines
            // _will_ run in CI, and sqljs is less of a production use-case anyway.
            return;
        });
    }

    const { server, adminClient } = createTestEnvironment(
        mergeConfig(activeConfig, {
            plugins: [
                DefaultJobQueuePlugin.init({
                    pollInterval: 50,
                    gracefulShutdownTimeout: 1_000,
                }),
                PluginWithJobQueue,
            ],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // A Market in JPY, for a job enqueued in another currency than the default Market's
        await adminClient.query(updateChannelDocument, {
            input: { id: 'T_1', availableCurrencyCodes: [CurrencyCode.USD, CurrencyCode.JPY] },
        });
        await sleep(1000);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        PluginWithJobQueue.jobSubject.complete();
        await server.destroy();
    });

    function getJobsInTestQueue(state?: JobState) {
        return adminClient
            .query(getRunningJobsDocument, {
                options: {
                    filter: {
                        queueName: {
                            eq: 'test',
                        },
                        ...(state
                            ? {
                                  state: { eq: state },
                              }
                            : {}),
                    },
                },
            })
            .then(data => data.jobs);
    }

    let testJobId: string;

    it('creates and starts running a job', async () => {
        const restControllerUrl = `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job`;
        await adminClient.fetch(restControllerUrl);

        await sleep(300);
        const jobs = await getJobsInTestQueue();

        expect(jobs.items.length).toBe(1);
        expect(jobs.items[0].state).toBe(JobState.RUNNING);
        expect(PluginWithJobQueue.jobHasDoneWork).toBe(false);
        testJobId = jobs.items[0].id;
    });

    it(
        'shutdown server before completing job',
        async () => {
            await server.destroy();
            await server.bootstrap();
            await adminClient.asSuperAdmin();

            await sleep(300);
            const jobs = await getJobsInTestQueue();

            expect(jobs.items.length).toBe(1);
            expect(jobs.items[0].state).toBe(JobState.RUNNING);
            expect(jobs.items[0].id).toBe(testJobId);
            expect(PluginWithJobQueue.jobHasDoneWork).toBe(false);
        },
        TEST_SETUP_TIMEOUT_MS,
    );

    it('complete job after restart', async () => {
        PluginWithJobQueue.jobSubject.next();

        await sleep(300);
        const jobs = await getJobsInTestQueue();

        expect(jobs.items.length).toBe(1);
        expect(jobs.items[0].state).toBe(JobState.COMPLETED);
        expect(jobs.items[0].id).toBe(testJobId);
        expect(PluginWithJobQueue.jobHasDoneWork).toBe(true);
    });

    it('cancels a running job', async () => {
        PluginWithJobQueue.jobHasDoneWork = false;
        const restControllerUrl = `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job`;
        await adminClient.fetch(restControllerUrl);

        await sleep(300);
        const jobs = await getJobsInTestQueue(JobState.RUNNING);

        expect(jobs.items.length).toBe(1);
        expect(jobs.items[0].state).toBe(JobState.RUNNING);
        expect(PluginWithJobQueue.jobHasDoneWork).toBe(false);
        const jobId = jobs.items[0].id;

        const { cancelJob } = await adminClient.query(cancelJobDocument, {
            id: jobId,
        });

        expect(cancelJob.state).toBe(JobState.CANCELLED);
        expect(cancelJob.isSettled).toBe(true);
        expect(cancelJob.settledAt).not.toBeNull();

        const jobs2 = await getJobsInTestQueue(JobState.CANCELLED);
        expect(jobs.items.length).toBe(1);
        expect(jobs.items[0].id).toBe(jobId);

        PluginWithJobQueue.jobSubject.next();
    });

    it('subscribe to result of job', async () => {
        const restControllerUrl = `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job/subscribe`;
        const result = await adminClient.fetch(restControllerUrl);

        expect(await result.text()).toBe('42!');
        const jobs = await getJobsInTestQueue(JobState.RUNNING);
        expect(jobs.items.length).toBe(0);
    });

    it('subscribable that times out', async () => {
        const restControllerUrl = `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job/subscribe-timeout`;
        const result = await adminClient.fetch(restControllerUrl);

        expect(result.status).toBe(200);
        expect(await result.text()).toBe('Job subscription timed out. The job may still be running');

        // The subscription timeout (100ms) elapsing does not guarantee the worker has
        // already picked the job up on a real database, only that it is queued. Poll
        // rather than assert immediately, or this flakes under CI load (#5371).
        await pollUntil(async () => (await getJobsInTestQueue(JobState.RUNNING)).items.length === 1);
        const jobs = await getJobsInTestQueue(JobState.RUNNING);
        expect(jobs.items.length).toBe(1);
    });

    it('server still running after timeout', async () => {
        const jobs = await getJobsInTestQueue(JobState.RUNNING);
        expect(jobs.items.length).toBe(1);
    });

    async function runCtxJob(route: 'ctx' | 'ctx-old-shape') {
        const response = await adminClient.fetch(
            `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job/${route}`,
        );
        return JSON.parse(await response.text());
    }

    // The default Channel and the default CustomerPool are the first rows of the test database.
    // The Store and SalesChannel mirror the Channel with its id. The job runs in the JPY Market.
    it('rebuilds the scope, language and currency of a job with a serialized context', async () => {
        const result = await runCtxJob('ctx');

        expect(result.channelId).toBe(1);
        expect(result.storeId).toBe(1);
        expect(result.marketCode).toBe('__default_channel__-jpy');
        expect(result.salesChannelId).toBe(1);
        expect(result.storeCode).toBe('__default_channel__');
        // The job was enqueued in the default Channel, which stands for the global scope
        expect(result.isGlobal).toBe(true);
        // The job data carries the pool id, and RequestContextService.deserialize() the full rows
        expect(result.serializedPoolId).toBe(1);
        expect(result.poolId).toBe(1);
        expect(result.poolCode).toBe('default');
        expect(result.salesChannelToken).toBe(result.defaultChannelToken);
        // Not the Channel defaults: the job keeps the language and currency it was enqueued with
        expect(result.channelDefaultCurrencyCode).not.toBe('JPY');
        expect(result.languageCode).toBe('fr');
        expect(result.fullLanguageCode).toBe('fr');
        expect(result.currencyCode).toBe('JPY');
        expect(result.fullCurrencyCode).toBe('JPY');
    });

    // A job enqueued by v3.8, before RequestContext had a scope or a serialized currency
    it('rebuilds the scope and language of a job with a context serialized before v4.0', async () => {
        const result = await runCtxJob('ctx-old-shape');

        expect(result.channelId).toBe(1);
        expect(result.storeId).toBe(1);
        // The scope built from the Channel has no Market, as its id can't be known without a query.
        // RequestContextService.deserialize() loads it.
        expect(result.marketId).toBeUndefined();
        expect(result.fullMarketId).toBe(1);
        // Nor a SalesChannel, for the same reason
        expect(result.salesChannelId).toBeUndefined();
        expect(result.fullSalesChannelId).toBe(1);
        expect(result.storeCode).toBe('__default_channel__');
        // The job was enqueued in the default Channel, which stands for the global scope
        expect(result.isGlobal).toBe(true);
        // The scope built from the Channel has no pool; the full rows have it
        expect(result.serializedPoolId).toBeUndefined();
        expect(result.poolId).toBe(1);
        expect(result.poolCode).toBe('default');
        expect(result.salesChannelToken).toBe(result.defaultChannelToken);
        expect(result.languageCode).toBe('fr');
        expect(result.fullLanguageCode).toBe('fr');
        // v3.8 did not serialize the currency, so the Channel default applies
        expect(result.currencyCode).toBe(result.channelDefaultCurrencyCode);
        expect(result.fullCurrencyCode).toBe(result.channelDefaultCurrencyCode);
    });

    // https://github.com/vendure-ecommerce/vendure/issues/4112
    it('updates() should emit multiple times until job completes', async () => {
        const restControllerUrl = `http://localhost:${server.app.get(ConfigService).apiOptions.port}/run-job/subscribe-all-updates`;
        const response = await adminClient.fetch(restControllerUrl);
        const result = JSON.parse(await response.text());

        // Job does 4 progress steps (25%, 50%, 75%, 100%), so we should see at least 3 distinct updates
        expect(result.updateCount).toBeGreaterThanOrEqual(3);
        // Final state should be COMPLETED
        expect(result.finalState).toBe(JobState.COMPLETED);
        // Final result should be what the job returned
        expect(result.finalResult).toBe('completed');
    });
});

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
