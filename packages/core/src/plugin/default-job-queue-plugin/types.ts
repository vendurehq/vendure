import { BackoffStrategy, Job } from '../../job-queue';
import { ScheduledTaskConfig } from '../../scheduler';

import { PgNotifyJobQueueStrategyConfig } from './pg-notify-job-queue-strategy';

/**
 * @description
 * Configuration options for the DefaultJobQueuePlugin. These values get passed into the
 * {@link SqlJobQueueStrategy}.
 *
 * @docsCategory JobQueue
 * @docsPage DefaultJobQueuePlugin
 */
export interface DefaultJobQueueOptions {
    /**
     * @description
     * The interval in ms between polling the database for new jobs. If many job queues
     * are active, the polling may cause undue load on the database, in which case this value
     * should be increased to e.g. 1000.
     *
     * @default 200
     */
    pollInterval?: number | ((queueName: string) => number);
    /**
     * @description
     * The longest interval in ms between polls of an idle queue. When a poll finds no
     * job, the interval before the next poll doubles, up to this value. When a poll finds
     * a job, the interval returns to `pollInterval`.
     *
     * This reduces the queries an idle queue makes. The first job after a quiet period
     * can wait up to this interval before it starts. Can be set to a function which
     * receives the queue name, so that a queue which needs fast pickup keeps a low value.
     *
     * By default this equals `pollInterval`, so the interval does not change.
     *
     * @since 3.9.0
     * @default pollInterval
     */
    maxIdlePollInterval?: number | ((queueName: string) => number);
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
     * DefaultJobQueuePlugin.init({
     *   concurrency: (queueName) => {
     *     if (queueName === 'apply-collection-filters') {
     *       return 1;
     *     }
     *     return 3;
     *   }
     * })
     * ```
     *
     * @default 1
     */
    concurrency?: number | ((queueName: string) => number);
    /**
     * @description
     * The strategy used to decide how long to wait before retrying a failed job.
     *
     * @default () => 1000
     */
    backoffStrategy?: BackoffStrategy;
    /**
     * @description
     * When a job is added to the JobQueue using `JobQueue.add()`, the calling
     * code may specify the number of retries in case of failure. This option allows
     * you to override that number and specify your own number of retries based on
     * the job being added.
     *
     * @example
     * ```ts
     * setRetries: (queueName, job) => {
     *   if (queueName === 'send-email') {
     *     // Override the default number of retries
     *     // for the 'send-email' job because we have
     *     // a very unreliable email service.
     *     return 10;
     *   }
     *   return job.retries;
     * }
     *  ```
     * @param queueName
     * @param job
     */
    setRetries?: (queueName: string, job: Job) => number;
    /**
     * @description
     * If set to `true`, the database is used to store buffered jobs (in the `JobRecordBuffer`
     * entity), so that they survive a restart and are shared by every server instance.
     *
     * When not set, the in-memory default `jobBufferStorageStrategy` is replaced, but a strategy
     * configured in `jobQueueOptions.jobBufferStorageStrategy` is kept. `true` always replaces it.
     * Set to `false` to keep buffered jobs in memory, as before v4.0. Then the `JobRecordBuffer`
     * table is not defined.
     *
     * @since 1.3.0
     * @default true (false before v4.0)
     */
    useDatabaseForBuffer?: boolean;
    /**
     * @description
     * If set to `true`, the job queue uses the {@link PgNotifyJobQueueStrategy}. An idle
     * queue then waits for a Postgres `NOTIFY` instead of polling the `job_record` table.
     *
     * Requires Postgres. On any other database this option logs a warning and the queue
     * polls at `pollInterval`, backing off up to `maxIdlePollInterval` if it is set.
     *
     * Each job added costs one extra database round trip, and Postgres commits
     * transactions which sent a notification one at a time. See {@link PgNotifyJobQueueStrategy}.
     *
     * Every process which adds jobs needs `useNotify`, usually by sharing one config between
     * the server and the worker. A process without it adds jobs without a notification, and
     * the worker can take up to `safetyIntervalMs` (5 minutes by default) to find them. The
     * same delay applies during a rolling upgrade, while processes without `useNotify` still run.
     *
     * If `dbConnectionOptions` points at a connection pooler in transaction mode, such as
     * PgBouncer, pass an object with `listenerConnection` set to the direct database host.
     * See {@link PgNotifyJobQueueStrategyConfig}.
     *
     * @default false
     * @since 3.9.0
     */
    useNotify?: boolean | Pick<PgNotifyJobQueueStrategyConfig, 'listenerConnection' | 'safetyIntervalMs'>;
    /**
     * @description
     * The timeout in ms which the queue will use when attempting a graceful shutdown.
     * That means when the server is shut down but a job is running, the job queue will
     * wait for the job to complete before allowing the server to shut down. If the job
     * does not complete within this timeout window, the job will be forced to stop
     * and the server will shut down anyway.
     *
     * @since 2.2.0
     * @default 20_000
     */
    gracefulShutdownTimeout?: number;
    /**
     * @description
     * The number of completed/failed jobs to keep in the database. This is useful for
     * debugging and auditing purposes, but if you have a lot of jobs, it may be
     * desirable to limit the number of records in the database.
     *
     * @since 3.3.0
     * @default 1000
     */
    keepJobsCount?: number;
    /**
     * @description
     * The schedule for the "clean-jobs" task. This task will run periodically to clean up
     * old jobs from the database. The schedule can be a cron expression or a function
     * that returns a cron expression.
     *
     * @since 3.3.0
     * @default cron => cron.every(2).hours()
     */
    cleanJobsSchedule?: ScheduledTaskConfig['schedule'];
}
