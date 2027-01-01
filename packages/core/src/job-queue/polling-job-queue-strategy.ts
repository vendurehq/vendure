import { JobState } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { isObject } from '@vendure/common/lib/shared-utils';
import { from, interval, race, Subject, Subscription } from 'rxjs';
import { filter, switchMap, take, throttleTime } from 'rxjs/operators';

import { Logger } from '../config/logger/vendure-logger';

import { InjectableJobQueueStrategy } from './injectable-job-queue-strategy';
import { Job } from './job';
import { QueueNameProcessStorage } from './queue-name-process-storage';
import { JobData } from './types';

/**
 * @description
 * Defines the backoff strategy used when retrying failed jobs. Returns the delay in
 * ms that should pass before the failed job is retried.
 *
 * @docsCategory JobQueue
 * @docsPage types
 */
export type BackoffStrategy = (queueName: string, attemptsMade: number, job: Job) => number;

export interface PollingJobQueueStrategyConfig {
    /**
     * @description
     * How many jobs from a given queue to process concurrently.
     *
     * Can be set to a function which receives the queue name and returns
     * the concurrency limit. This is useful for limiting concurrency on
     * queues which have resource-intensive jobs.
     *
     * @example
     * ```ts
     * concurrency: (queueName) => {
     *   if (queueName === 'apply-collection-filters') {
     *     return 1;
     *   }
     *   return 3;
     * }
     * ```
     *
     * @default 1
     */
    concurrency?: number | ((queueName: string) => number);
    /**
     * @description
     * The interval in ms between polling the database for new jobs.
     *
     * @description 200
     */
    pollInterval?: number | ((queueName: string) => number);
    /**
     * @description
     * The longest interval in ms between polls of an idle queue. When a poll finds no
     * job, the interval before the next poll doubles, up to this value. When a poll finds
     * a job, the interval returns to `pollInterval`.
     *
     * By default this equals `pollInterval`, so the interval does not change.
     *
     * @since 3.9.0
     * @default pollInterval
     */
    maxIdlePollInterval?: number | ((queueName: string) => number);
    /**
     * @description
     * When a job is added to the JobQueue using `JobQueue.add()`, the calling
     * code may specify the number of retries in case of failure. This option allows
     * you to override that number and specify your own number of retries based on
     * the job being added.
     */
    setRetries?: (queueName: string, job: Job) => number;
    /**
     * @description
     * The strategy used to decide how long to wait before retrying a failed job.
     *
     * @default () => 1000
     */
    backoffStrategy?: BackoffStrategy;
    /**
     * @description
     * The timeout in ms which the queue will use when attempting a graceful shutdown.
     * That means, when the server is shut down but a job is running, the job queue will
     * wait for the job to complete before allowing the server to shut down. If the job
     * does not complete within this timeout window, the job will be forced to stop
     * and the server will shut down anyway.
     *
     * @since 2.2.0
     * @default 20_000
     */
    gracefulShutdownTimeout?: number;
}

const STOP_SIGNAL = Symbol('STOP_SIGNAL');

class ActiveQueue<Data extends JobData<Data> = object> {
    private timer: any;
    private running = false;
    private activeJobs: Array<Job<Data>> = [];
    private claimingNext = false;
    private forceStopped = false;
    private polling = false;
    private settledSincePoll = false;
    private awaitingRetryPoll = false;
    private immediatePollScheduled = false;
    private retriesBeingSaved = 0;
    private onJobSettled: (retrying: boolean) => void = () => undefined;

    private errorNotifier$ = new Subject<[string, string]>();
    private queueStopped$ = new Subject<typeof STOP_SIGNAL>();
    private subscription: Subscription;
    private readonly pollInterval: number;
    private readonly maxIdlePollInterval: number;
    private readonly concurrency: number;
    private delay: number;

    constructor(
        private readonly queueName: string,
        private readonly process: (job: Job<Data>) => Promise<any>,
        private readonly jobQueueStrategy: PollingJobQueueStrategy,
    ) {
        this.pollInterval =
            typeof this.jobQueueStrategy.pollInterval === 'function'
                ? this.jobQueueStrategy.pollInterval(queueName)
                : this.jobQueueStrategy.pollInterval;
        const maxIdlePollInterval = this.jobQueueStrategy.maxIdlePollInterval;
        this.maxIdlePollInterval = Math.max(
            this.pollInterval,
            (typeof maxIdlePollInterval === 'function'
                ? maxIdlePollInterval(queueName)
                : maxIdlePollInterval) ?? this.pollInterval,
        );
        this.delay = this.pollInterval;
        this.concurrency =
            typeof this.jobQueueStrategy.concurrency === 'function'
                ? this.jobQueueStrategy.concurrency(queueName)
                : this.jobQueueStrategy.concurrency;
    }

    start() {
        Logger.debug(`Starting JobQueue "${this.queueName}"`);
        this.subscription = this.errorNotifier$.pipe(throttleTime(3000)).subscribe(([message, stack]) => {
            Logger.error(message);
            Logger.debug(stack);
        });
        this.running = true;
        this.forceStopped = false;
        const runNextJobs = async (immediate = false) => {
            this.polling = true;
            this.immediatePollScheduled = false;
            this.awaitingRetryPoll = false;
            const afterSettle = this.settledSincePoll;
            this.settledSincePoll = false;
            let idle = false;
            try {
                const runningJobsCount = this.activeJobs.length;
                idle = runningJobsCount < this.concurrency;
                for (let i = runningJobsCount; i < this.concurrency; i++) {
                    // Don't claim further jobs once stop() has been called, otherwise
                    // shutdown would have to wait for each of them as well.
                    const retryPending = this.awaitingRetryPoll || this.retriesBeingSaved > 0;
                    if (!this.running || (immediate && retryPending)) {
                        break;
                    }
                    // next() may already mark the job as RUNNING in the store (the SQL strategy
                    // does), so shutdown must also wait for an in-flight claim. Otherwise it can
                    // close the connection and leave the job RUNNING with no worker.
                    this.claimingNext = true;
                    let nextJob: Job<Data> | undefined;
                    try {
                        nextJob = await this.jobQueueStrategy.next(this.queueName);
                    } finally {
                        this.claimingNext = false;
                    }
                    if (nextJob) {
                        idle = false;
                        // Track the job as active before awaiting the initial status update,
                        // so it stays visible to awaitRunningJobsOrTimeout() during a shutdown
                        // that races this update. If the update throws, remove it again so the
                        // concurrency slot isn't wedged.
                        this.activeJobs.push(nextJob);
                        if (this.forceStopped) {
                            await this.deferForceStoppedJob(nextJob);
                            break;
                        }
                        try {
                            await this.jobQueueStrategy.update(nextJob);
                        } catch (err) {
                            this.removeJobFromActive(nextJob);
                            throw err;
                        }
                        // Check synchronously, with no await between here and subscribing to
                        // queueStopped$ below, so a forced stop cannot slip in between the two.
                        if (this.forceStopped) {
                            await this.deferForceStoppedJob(nextJob);
                            break;
                        }
                        const onProgress = (job: Job) => this.jobQueueStrategy.update(job);
                        nextJob.on('progress', onProgress);
                        const cancellationSub = interval(this.pollInterval * 5)
                            .pipe(
                                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                                switchMap(() => this.jobQueueStrategy.findOne(nextJob.id!)),
                                filter(job => job?.state === JobState.CANCELLED),
                                take(1),
                            )
                            .subscribe(() => {
                                nextJob.cancel();
                            });
                        const stopSignal$ = this.queueStopped$.pipe(take(1));

                        race(from(this.process(nextJob)), stopSignal$)
                            .toPromise()
                            .then(
                                result => {
                                    if (result === STOP_SIGNAL) {
                                        nextJob.defer();
                                    } else if (
                                        nextJob.state === JobState.CANCELLED ||
                                        (result instanceof Job && result.state === JobState.CANCELLED)
                                    ) {
                                        nextJob.cancel();
                                    } else {
                                        nextJob.complete(result);
                                    }
                                },
                                err => {
                                    nextJob.fail(err);
                                },
                            )
                            .finally(() => {
                                // if (!this.running && nextJob.state !== JobState.PENDING) {
                                //     return;
                                // }
                                nextJob.off('progress', onProgress);
                                cancellationSub.unsubscribe();
                                return this.onFailOrComplete(nextJob);
                            })
                            .catch((err: any) => {
                                Logger.warn(`Error updating job info: ${err?.message}`);
                                Logger.debug(err?.stack);
                            });
                    } else if (immediate) {
                        break;
                    }
                }
            } catch (e: any) {
                this.errorNotifier$.next([
                    `Job queue "${
                        this.queueName
                    }" encountered an error (set log level to Debug for trace): ${JSON.stringify(e?.message)}`,
                    e?.stack,
                ]);
            }
            this.polling = false;
            if (this.running) {
                this.delay =
                    idle && !afterSettle && !this.settledSincePoll
                        ? Math.min(this.delay * 2, this.maxIdlePollInterval)
                        : this.pollInterval;
                if (this.settledSincePoll && !this.awaitingRetryPoll) {
                    pollImmediately();
                } else {
                    this.timer = setTimeout(runNextJobs, this.delay);
                }
            }
        };

        const pollImmediately = () => {
            clearTimeout(this.timer);
            this.immediatePollScheduled = true;
            this.timer = setTimeout(() => void runNextJobs(true), 0);
        };

        this.onJobSettled = retrying => {
            this.settledSincePoll = true;
            if (this.awaitingRetryPoll) {
                return;
            }
            this.awaitingRetryPoll = retrying;
            if (this.polling) {
                return;
            }
            if (!this.awaitingRetryPoll) {
                pollImmediately();
            } else if (this.immediatePollScheduled) {
                clearTimeout(this.timer);
                this.immediatePollScheduled = false;
                this.timer = setTimeout(runNextJobs, this.pollInterval);
            }
        };

        void runNextJobs();
    }

    async stop(stopActiveQueueTimeout = 20_000): Promise<void> {
        this.running = false;
        clearTimeout(this.timer);
        await this.awaitRunningJobsOrTimeout(stopActiveQueueTimeout);
        Logger.info(`Stopped queue: ${this.queueName}`);
        this.subscription.unsubscribe();
        // Allow any job status changes to be persisted
        // before we permit the application shutdown to continue.
        // Otherwise, the DB connection will close before our
        // changes are persisted.
        await new Promise(resolve => setTimeout(resolve, 1000));
    }

    private awaitRunningJobsOrTimeout(stopActiveQueueTimeout = 20_000): Promise<void> {
        const start = +new Date();
        let timeout: ReturnType<typeof setTimeout>;
        return new Promise(resolve => {
            let lastStatusUpdate = +new Date();
            const pollActiveJobs = () => {
                const now = +new Date();
                const timedOut =
                    stopActiveQueueTimeout === undefined ? false : now - start > stopActiveQueueTimeout;

                if (this.activeJobs.length === 0 && !this.claimingNext) {
                    clearTimeout(timeout);
                    resolve();
                    return;
                }

                if (timedOut) {
                    Logger.warn(
                        `Timed out (${stopActiveQueueTimeout}ms) waiting for ` +
                            `${this.activeJobs.length} active jobs ` +
                            `${this.claimingNext ? '(and a job being claimed) ' : ''}` +
                            `in queue "${this.queueName}" to complete. Forcing stop...`,
                    );
                    this.forceStopped = true;
                    this.queueStopped$.next(STOP_SIGNAL);
                    clearTimeout(timeout);
                    resolve();
                    return;
                }

                if (this.activeJobs.length > 0) {
                    if (now - lastStatusUpdate > 2000) {
                        Logger.info(
                            `Stopping queue: ${this.queueName} - waiting for ${this.activeJobs.length} active jobs to complete...`,
                        );
                        lastStatusUpdate = now;
                    }
                }

                timeout = setTimeout(pollActiveJobs, 200);
            };
            void pollActiveJobs();
        });
    }

    /**
     * A job whose claim or initial update was still in flight when the graceful shutdown
     * timed out has missed STOP_SIGNAL, so it must not be started. Return it to PENDING instead.
     */
    private async deferForceStoppedJob(job: Job<Data>): Promise<void> {
        job.defer();
        await this.onFailOrComplete(job);
    }

    private async onFailOrComplete(job: Job<Data>) {
        const retrying = job.state === JobState.RETRYING;
        if (retrying) {
            this.retriesBeingSaved++;
        }
        try {
            await this.jobQueueStrategy.update(job);
        } finally {
            if (retrying) {
                this.retriesBeingSaved--;
            }
            this.removeJobFromActive(job);
            if (this.running) {
                this.onJobSettled(retrying);
            }
        }
    }

    private removeJobFromActive(job: Job<Data>) {
        const index = this.activeJobs.indexOf(job);
        if (index !== -1) {
            this.activeJobs.splice(index, 1);
        }
    }
}

/**
 * @description
 * This class allows easier implementation of {@link JobQueueStrategy} in a polling style.
 * Instead of providing {@link JobQueueStrategy} `start()` you should provide a `next` method.
 *
 * This class should be extended by any strategy which does not support a push-based system
 * to notify on new jobs. It is used by the {@link SqlJobQueueStrategy} and {@link InMemoryJobQueueStrategy}.
 *
 * @docsCategory JobQueue
 */
export abstract class PollingJobQueueStrategy extends InjectableJobQueueStrategy {
    public concurrency: number | ((queueName: string) => number);
    public pollInterval: number | ((queueName: string) => number);
    public maxIdlePollInterval?: number | ((queueName: string) => number);
    public setRetries: (queueName: string, job: Job) => number;
    public backOffStrategy?: BackoffStrategy;
    public gracefulShutdownTimeout: number;

    protected activeQueues = new QueueNameProcessStorage<ActiveQueue<any>>();

    constructor(config?: PollingJobQueueStrategyConfig);
    constructor(concurrency?: number, pollInterval?: number);
    constructor(concurrencyOrConfig?: number | PollingJobQueueStrategyConfig, maybePollInterval?: number) {
        super();

        if (concurrencyOrConfig && isObject(concurrencyOrConfig)) {
            this.concurrency = concurrencyOrConfig.concurrency ?? 1;
            this.pollInterval = concurrencyOrConfig.pollInterval ?? 200;
            this.maxIdlePollInterval = concurrencyOrConfig.maxIdlePollInterval;
            this.backOffStrategy = concurrencyOrConfig.backoffStrategy ?? (() => 1000);
            this.setRetries = concurrencyOrConfig.setRetries ?? ((_, job) => job.retries);
            this.gracefulShutdownTimeout = concurrencyOrConfig.gracefulShutdownTimeout ?? 20_000;
        } else {
            this.concurrency = concurrencyOrConfig ?? 1;
            this.pollInterval = maybePollInterval ?? 200;
            this.setRetries = (_, job) => job.retries;
            this.gracefulShutdownTimeout = 20_000;
        }
    }

    async start<Data extends JobData<Data> = object>(
        queueName: string,
        process: (job: Job<Data>) => Promise<any>,
    ) {
        if (!this.hasInitialized) {
            this.started.set(queueName, process);
            return;
        }
        if (this.activeQueues.has(queueName, process)) {
            return;
        }
        const active = new ActiveQueue<Data>(queueName, process, this);
        active.start();
        this.activeQueues.set(queueName, process, active);
    }

    async stop<Data extends JobData<Data> = object>(
        queueName: string,
        process: (job: Job<Data>) => Promise<any>,
    ) {
        const active = this.activeQueues.getAndDelete(queueName, process);
        if (!active) {
            return;
        }
        await active.stop(this.gracefulShutdownTimeout);
    }

    async cancelJob(jobId: ID): Promise<Job | undefined> {
        const job = await this.findOne(jobId);
        if (job) {
            job.cancel();
            await this.update(job);
            return job;
        }
    }

    /**
     * @description
     * Should return the next job in the given queue. The implementation is
     * responsible for returning the correct job according to the time of
     * creation.
     */
    abstract next(queueName: string): Promise<Job | undefined>;

    /**
     * @description
     * Update the job details in the store.
     */
    abstract update(job: Job): Promise<void>;

    /**
     * @description
     * Returns a job by its id.
     */
    abstract findOne(id: ID): Promise<Job | undefined>;
}
