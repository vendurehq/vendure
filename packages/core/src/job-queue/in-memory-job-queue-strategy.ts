import {
    JobFilterParameter,
    JobListOptions,
    JobSortParameter,
    JobState,
    LogicalOperator,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';

import { idsAreEqual, Injector } from '../common';
import { InspectableJobQueueStrategy } from '../config/job-queue/inspectable-job-queue-strategy';
import { Logger } from '../config/logger/vendure-logger';
import { ProcessContext } from '../process-context/process-context';

import { Job } from './job';
import { PollingJobQueueStrategy } from './polling-job-queue-strategy';
import { JobData } from './types';

type JobFilterKey = keyof Required<Omit<JobFilterParameter, '_and' | '_or'>>;

/**
 * @description
 * An in-memory {@link JobQueueStrategy}. This is the default strategy if not using a dedicated
 * JobQueue plugin (e.g. {@link DefaultJobQueuePlugin}). Not recommended for production, since
 * the queue will be cleared when the server stops, and can only be used when the JobQueueService is
 * started from the main server process:
 *
 * @example
 * ```ts
 * bootstrap(config)
 *   .then(app => app.get(JobQueueService).start());
 * ```
 *
 * Attempting to use this strategy when running the worker in a separate process (using `bootstrapWorker()`)
 * will result in an error on startup.
 *
 * Completed jobs will be evicted from the store every 2 hours to prevent a memory leak.
 *
 * @docsCategory JobQueue
 */
export class InMemoryJobQueueStrategy extends PollingJobQueueStrategy implements InspectableJobQueueStrategy {
    protected jobs = new Map<ID, Job>();
    protected unsettledJobs: { [queueName: string]: Array<{ job: Job; updatedAt: Date }> } = {};
    private timer: any;
    private evictJobsAfterMs = 1000 * 60 * 60 * 2; // 2 hours
    private processContext: ProcessContext;
    private processContextChecked = false;

    init(injector: Injector) {
        super.init(injector);
        this.processContext = injector.get(ProcessContext);
        this.timer = setTimeout(this.evictSettledJobs, this.evictJobsAfterMs);
    }

    destroy() {
        super.destroy();
        clearTimeout(this.timer);
    }

    async add<Data extends JobData<Data> = object>(job: Job<Data>): Promise<Job<Data>> {
        if (!job.id) {
            (job as any).id = Math.floor(Math.random() * 1000000000)
                .toString()
                .padEnd(10, '0');
        }
        (job as any).retries = this.setRetries(job.queueName, job);
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        this.jobs.set(this.toKey(job.id!), job);
        if (!this.unsettledJobs[job.queueName]) {
            this.unsettledJobs[job.queueName] = [];
        }
        this.unsettledJobs[job.queueName].push({ job, updatedAt: new Date() });
        return job;
    }

    async findOne(id: ID): Promise<Job | undefined> {
        const job = this.jobs.get(this.toKey(id));
        return job && this.snapshot(job);
    }

    async findMany(options?: JobListOptions): Promise<PaginatedList<Job>> {
        let items = [...this.jobs.values()];
        if (options) {
            if (options.sort) {
                items = this.applySort(items, options.sort);
            }
            if (options.filter) {
                items = this.applyFilters(items, options.filter, options.filterOperator);
            }
        }
        // `totalItems` is the count of all matching jobs, so it must be taken before
        // pagination narrows `items` to a single page.
        const totalItems = items.length;
        if (options?.skip || options?.take) {
            items = this.applyPagination(items, options.skip, options.take);
        }
        return {
            items: items.map(job => this.snapshot(job)),
            totalItems,
        };
    }

    async findManyById(ids: ID[]): Promise<Job[]> {
        return ids
            .map(id => this.jobs.get(this.toKey(id)))
            .filter(notNullOrUndefined)
            .map(job => this.snapshot(job));
    }

    async next(queueName: string, waitingJobs: Job[] = []): Promise<Job | undefined> {
        this.checkProcessContext();
        const nextIndex = this.unsettledJobs[queueName]?.findIndex(item => !waitingJobs.includes(item.job));
        if (nextIndex === -1) {
            return;
        }
        const next = this.unsettledJobs[queueName]?.splice(nextIndex, 1)[0];
        if (next) {
            if (next.job.state === JobState.RETRYING && typeof this.backOffStrategy === 'function') {
                const msSinceLastFailure = Date.now() - +next.updatedAt;
                const backOffDelayMs = this.backOffStrategy(queueName, next.job.attempts, next.job);
                if (msSinceLastFailure < backOffDelayMs) {
                    this.unsettledJobs[queueName]?.push(next);
                    return;
                }
            }
            next.job.start();
            return next.job;
        }
    }

    async update(job: Job): Promise<void> {
        // The finders return copies, so the job passed here is not necessarily the instance held
        // in `unsettledJobs`. Drop any existing entry for it first. Otherwise a job cancelled while
        // PENDING stays queued and `next()` runs it anyway.
        //
        // The store is last-write-wins: whichever instance is passed here becomes the stored one.
        // A snapshot written back while a job is RUNNING therefore displaces the live instance
        // until the processing loop writes it back on its next progress report or on settlement.
        // Cancel a running job via `cancelJob()`, which reaches the stored instance directly.
        this.removeFromUnsettled(job);
        if (job.state === JobState.RETRYING || job.state === JobState.PENDING) {
            this.unsettledJobs[job.queueName].unshift({ job, updatedAt: new Date() });
        }
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        this.jobs.set(this.toKey(job.id!), job);
    }

    /**
     * Cancels the stored instance, which is the one `ActiveQueue` is processing. Cancelling a copy
     * returned by `findOne()` is not enough: `ActiveQueue` writes the running job back on every
     * `setProgress()`, so its next progress report would replace the cancelled copy with RUNNING.
     */
    async cancelJob(jobId: ID): Promise<Job | undefined> {
        const job = this.jobs.get(this.toKey(jobId));
        if (!job) {
            return;
        }
        job.cancel();
        await this.update(job);
        return this.snapshot(job);
    }

    async removeSettledJobs(queueNames: string[] = [], olderThan?: Date): Promise<number> {
        let removed = 0;
        for (const job of this.jobs.values()) {
            if (0 < queueNames.length && !queueNames.includes(job.queueName)) {
                continue;
            }
            if (job.isSettled) {
                if (olderThan) {
                    if (job.settledAt && job.settledAt < olderThan) {
                        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                        this.jobs.delete(this.toKey(job.id!));
                        removed++;
                    }
                } else {
                    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                    this.jobs.delete(this.toKey(job.id!));
                    removed++;
                }
            }
        }
        return removed;
    }

    /**
     * Returns a copy of the given Job for the finders. Stored jobs are mutated in place while they
     * are processed, so handing out the stored instance would let its state change underneath the
     * caller.
     *
     * The `Job` constructor copies `data`. `result` and the Date fields are shared with the stored
     * job, so mutating a copy's `result` object in place also mutates the stored one.
     */
    private snapshot(job: Job): Job {
        return new Job({
            id: job.id ?? undefined,
            queueName: job.queueName,
            data: job.data,
            retries: job.retries,
            attempts: job.attempts,
            state: job.state,
            progress: job.progress,
            result: job.result,
            error: job.error,
            createdAt: job.createdAt,
            startedAt: job.startedAt,
            settledAt: job.settledAt,
            requestId: job.requestId,
        });
    }

    /**
     * Job ids are generated here as strings, but the Admin API resolvers pass ids through
     * `decodeId()`, which returns a number for numeric ids. Keying the store by the string form
     * lets both find the same job.
     */
    private toKey(id: ID): string {
        return String(id);
    }

    private removeFromUnsettled(job: Job): void {
        const queued = this.unsettledJobs[job.queueName];
        if (!queued) {
            return;
        }
        const index = queued.findIndex(item => item.job.id === job.id);
        if (index !== -1) {
            queued.splice(index, 1);
        }
    }

    private applySort(items: Job[], sort: JobSortParameter): Job[] {
        for (const [prop, direction] of Object.entries(sort)) {
            const key = prop as keyof Required<JobSortParameter>;
            const dir = direction === 'ASC' ? -1 : 1;
            items = items.sort((a, b) => ((a[key] || 0) < (b[key] || 0) ? 1 * dir : -1 * dir));
        }
        return items;
    }

    /**
     * Matches the semantics of the `ListQueryBuilder` used by the SQL-based strategies: every
     * operator of every top-level field is one condition, and `filterOperator` combines them.
     * An `_and` or `_or` block combines the conditions of all its entries with its own operator.
     */
    private applyFilters(
        items: Job[],
        filters: JobFilterParameter,
        filterOperator?: LogicalOperator | null,
    ): Job[] {
        const conditions = this.getFilterConditions(filters);
        if (!conditions.length) {
            return items;
        }
        return items.filter(this.combineConditions(conditions, filterOperator ?? LogicalOperator.AND));
    }

    private getFilterConditions(filters: JobFilterParameter): Array<(job: Job) => boolean> {
        return Object.entries(filters).flatMap(([prop, operators]) => {
            if (!operators) {
                return [];
            }
            if (prop === '_and' || prop === '_or') {
                return this.getGroupConditions(prop, operators as JobFilterParameter[]);
            }
            return Array.isArray(operators) ? [] : this.getFieldConditions(prop as JobFilterKey, operators);
        });
    }

    private getGroupConditions(
        prop: '_and' | '_or',
        filters: JobFilterParameter[],
    ): Array<(job: Job) => boolean> {
        const nested = filters.flatMap(f => this.getFilterConditions(f));
        if (!nested.length) {
            return [];
        }
        return [this.combineConditions(nested, prop === '_and' ? LogicalOperator.AND : LogicalOperator.OR)];
    }

    private getFieldConditions(key: JobFilterKey, operators: object): Array<(job: Job) => boolean> {
        return Object.entries(operators)
            .map(([operator, operand]) => this.getFilterCondition(key, operator, operand))
            .filter(notNullOrUndefined);
    }

    private getFilterCondition(
        key: JobFilterKey,
        operator: string,
        operand: any,
    ): ((job: Job) => boolean) | undefined {
        if (operand === undefined) {
            return;
        }
        if (operand === null) {
            // `buildWhereCondition()` compares the column with NULL, which matches no rows.
            // `in` and `notIn` become `1 = 0` and `1 = 1`, and `isNull` becomes `IS NOT NULL`.
            // The other operators stay ignored.
            switch (operator) {
                case 'eq':
                case 'notEq':
                case 'in':
                case 'gt':
                case 'gte':
                case 'lt':
                case 'lte':
                case 'before':
                case 'after':
                    return () => false;
                case 'notIn':
                    return () => true;
                case 'isNull':
                    break;
                default:
                    return;
            }
        }
        const isEqual = (job: Job, value: unknown) => {
            const jobValue = job[key];
            if (key === 'id') {
                return idsAreEqual(jobValue as ID, value as ID);
            }
            if (jobValue instanceof Date && value instanceof Date) {
                return jobValue.getTime() === value.getTime();
            }
            return jobValue === value;
        };
        // SQL uses `LIKE` (`ILIKE` on Postgres) with the trimmed operand. This match also trims
        // the operand and ignores case. It is not identical to SQL:
        // - `%` and `_` are literal characters here, but wildcards in SQL.
        // - On MySQL and MariaDB, the column collation decides whether `LIKE` ignores case.
        //   SQLite `LIKE` ignores case only for ASCII characters.
        const includesOperand = (job: Job, needle: string) =>
            (job[key] as string).toLowerCase().includes(needle);
        // In SQL, a comparison with a NULL column value matches no rows, also for `!=` and `NOT IN`.
        const isPresent = (job: Job) => job[key] != null;
        switch (operator) {
            case 'eq':
                return job => isEqual(job, operand);
            case 'notEq':
                return job => isPresent(job) && !isEqual(job, operand);
            case 'in':
                return job => (operand as unknown[]).some(value => isEqual(job, value));
            case 'notIn':
                // An empty list becomes `1 = 1`, which also matches a NULL column value.
                return job =>
                    !(operand as unknown[]).length ||
                    (isPresent(job) && !(operand as unknown[]).some(value => isEqual(job, value)));
            case 'contains': {
                const needle = String(operand).trim().toLowerCase();
                return job => includesOperand(job, needle);
            }
            case 'notContains': {
                const needle = String(operand).trim().toLowerCase();
                return job => !includesOperand(job, needle);
            }
            case 'gt':
            case 'after':
                return job => (job[key] as number) > operand;
            case 'gte':
                return job => (job[key] as number) >= operand;
            case 'lt':
            case 'before':
                return job => (job[key] as number) < operand;
            case 'lte':
                return job => (job[key] as number) <= operand;
            case 'between':
                return job => {
                    const value = job[key] as number;
                    return value >= operand.start && value <= operand.end;
                };
            case 'isNull':
                // As in SQL, `true` gives `IS NULL` and any other value gives `IS NOT NULL`.
                return job => isPresent(job) !== (operand === true);
        }
    }

    private combineConditions(
        conditions: Array<(job: Job) => boolean>,
        operator: LogicalOperator,
    ): (job: Job) => boolean {
        return operator === LogicalOperator.OR
            ? job => conditions.some(condition => condition(job))
            : job => conditions.every(condition => condition(job));
    }

    /**
     * Like the `ListQueryBuilder`, a negative `skip` or `take` counts as 0, and a `take`
     * of 0 means "no limit".
     */
    private applyPagination(items: Job[], skip?: number | null, take?: number | null): Job[] {
        const start = Math.max(skip ?? 0, 0);
        const limit = Math.max(take ?? 0, 0);
        const end = limit ? start + limit : undefined;
        return items.slice(start, end);
    }

    /**
     * Delete old jobs from the `jobs` Map if they are settled and older than the value
     * defined in `this.pruneJobsAfterMs`. This prevents a memory leak as the job queue
     * grows indefinitely.
     */
    private evictSettledJobs = () => {
        const nowMs = +new Date();
        const olderThanMs = nowMs - this.evictJobsAfterMs;
        void this.removeSettledJobs([], new Date(olderThanMs));
        this.timer = setTimeout(this.evictSettledJobs, this.evictJobsAfterMs);
    };

    private checkProcessContext() {
        if (!this.processContextChecked) {
            if (this.processContext.isWorker) {
                Logger.error(
                    'The InMemoryJobQueueStrategy will not work when running job queues outside the main server process!',
                );
                process.kill(process.pid, 'SIGINT');
            }
            this.processContextChecked = true;
        }
    }
}
