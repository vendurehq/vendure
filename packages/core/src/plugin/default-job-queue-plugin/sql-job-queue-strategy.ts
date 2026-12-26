import { JobListOptions, JobState } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { DataSource, EntityManager, FindOptionsWhere, In, LessThan } from 'typeorm';

import { Injector } from '../../common/injector';
import { InspectableJobQueueStrategy, JobQueueStrategy } from '../../config';
import { Logger } from '../../config/logger/vendure-logger';
import { getDatabaseType } from '../../connection/database-type';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Job, JobData, JobQueueStrategyJobOptions } from '../../job-queue';
import { PollingJobQueueStrategy } from '../../job-queue/polling-job-queue-strategy';
import { ListQueryBuilder } from '../../service/helpers/list-query-builder/list-query-builder';

import { JobRecord } from './job-record.entity';

/** The length of the `error` column on MySQL and MariaDB, where `@Column()` on a string is VARCHAR(255). */
const JOB_ERROR_MAX_LENGTH = 255;

/**
 * @description
 * A {@link JobQueueStrategy} which uses the configured SQL database to persist jobs in the queue.
 * This strategy is used by the {@link DefaultJobQueuePlugin}.
 *
 * @docsCategory JobQueue
 */
export class SqlJobQueueStrategy extends PollingJobQueueStrategy implements InspectableJobQueueStrategy {
    private rawConnection: DataSource | undefined;
    private connection: TransactionalConnection | undefined;
    private listQueryBuilder: ListQueryBuilder;
    private skipLockedSupported: boolean | undefined;
    /** The last write queued for each job, so that the writes of one job are applied in order. */
    private readonly pendingUpdates = new Map<string, Promise<void>>();

    init(injector: Injector) {
        this.rawConnection = injector.get(TransactionalConnection).rawConnection;
        this.connection = injector.get(TransactionalConnection);
        this.listQueryBuilder = injector.get(ListQueryBuilder);
        this.skipLockedSupported = undefined;
        super.init(injector);
    }

    destroy() {
        this.rawConnection = undefined;
        super.destroy();
    }

    async add<Data extends JobData<Data> = object>(
        job: Job<Data>,
        jobOptions?: JobQueueStrategyJobOptions<Data>,
    ): Promise<Job<Data>> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const jobRecordRepository =
            jobOptions?.ctx && this.connection
                ? this.connection.getRepository(jobOptions.ctx, JobRecord)
                : this.rawConnection.getRepository(JobRecord);
        const constrainedData = this.constrainDataSize(job);
        const newRecord = this.toRecord(job, constrainedData, this.setRetries(job.queueName, job));
        const record = await jobRecordRepository.save(newRecord);
        return this.fromRecord(record);
    }

    /**
     * MySQL & MariaDB store job data as a "text" type which has a limit of 64kb. Going over that limit will cause the job to not be stored.
     * In order to try to prevent that, this method will truncate any strings in the `data` object over 2kb in size.
     */
    private constrainDataSize<Data extends JobData<Data> = object>(job: Job<Data>): Data | undefined {
        const type = this.rawConnection && getDatabaseType(this.rawConnection);
        if (type === 'mysql' || type === 'mariadb') {
            const stringified = JSON.stringify(job.data);
            if (64 * 1024 <= stringified.length) {
                const truncatedKeys: Array<{ key: string; size: number }> = [];
                const reduced = JSON.parse(stringified, (key, value) => {
                    if (typeof value === 'string' && 2048 < value.length) {
                        truncatedKeys.push({ key, size: value.length });
                        return `[truncated - originally ${value.length} bytes]`;
                    }
                    return value;
                });
                Logger.warn(
                    `Job data for "${
                        job.queueName
                    }" is too long to store with the ${type} driver (${Math.round(
                        stringified.length / 1024,
                    )}kb).\nThe following keys were truncated: ${truncatedKeys
                        .map(({ key, size }) => `${key} (${size} bytes)`)
                        .join(', ')}`,
                );
                return reduced;
            }
        }
    }

    /**
     * Under REPEATABLE READ, the MySQL and MariaDB default, a locking range query also locks the gaps
     * around the range, which makes concurrent workers deadlock. So the lookups take no locks, and
     * only the chosen job is locked, by its id. See https://github.com/vendurehq/vendure/issues/5495.
     *
     * MariaDB raises ER_CHECKREAD (error 1020) when `innodb_snapshot_isolation` is on and a
     * transaction locks a row that changed after the transaction's first plain read. The setting is
     * on by default from MariaDB 11.6.2. So the lookups run outside the transaction, and the lock is
     * its first statement.
     *
     * The lookups use a query runner on the primary, because TypeORM sends a read without a query
     * runner to a replica when replication is configured.
     */
    async next(queueName: string): Promise<Job | undefined> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const connection = this.rawConnection;
        const connectionType = getDatabaseType(this.rawConnection);
        const isSQLite =
            connectionType === 'sqlite' || connectionType === 'sqljs' || connectionType === 'better-sqlite3';

        const skipLocked = !isSQLite && (await this.supportsSkipLocked(connection));

        const queryRunner = connection.createQueryRunner('master');
        try {
            const skippedJobIds: ID[] = [];
            for (;;) {
                const candidate = await this.findNextRecord(queryRunner.manager, queueName, skippedJobIds);
                if (!candidate) {
                    return;
                }
                let job: Job | undefined;
                if (isSQLite) {
                    // SQLite driver does not support concurrent transactions. See https://github.com/typeorm/typeorm/issues/1884
                    job = await this.setAsRunning(queryRunner.manager, candidate);
                } else {
                    job = await queryRunner.manager.transaction(async manager => {
                        const record = await this.lockRecord(manager, queueName, candidate, skipLocked);
                        return record ? this.setAsRunning(manager, record) : undefined;
                    });
                }
                if (job) {
                    return job;
                }
                skippedJobIds.push(candidate.id);
            }
        } finally {
            await queryRunner.release();
        }
    }

    private async setAsRunning(manager: EntityManager, record: JobRecord): Promise<Job> {
        const job = this.fromRecord(record);
        job.start();
        record.state = JobState.RUNNING;
        await manager.getRepository(JobRecord).save(record, { reload: false });
        return job;
    }

    /**
     * Returns the oldest PENDING job, or an older RETRYING job which is not within its backoff
     * delay. The ids of RETRYING jobs within their backoff delay are added to `skippedJobIds`.
     */
    private async findNextRecord(
        manager: EntityManager,
        queueName: string,
        skippedJobIds: ID[],
    ): Promise<JobRecord | undefined> {
        const pending = await this.findOldestRecord(manager, queueName, JobState.PENDING, skippedJobIds);
        for (;;) {
            const retrying = await this.findOldestRecord(
                manager,
                queueName,
                JobState.RETRYING,
                skippedJobIds,
            );
            if (!retrying || (pending && +pending.createdAt <= +retrying.createdAt)) {
                return pending ?? undefined;
            }
            if (!this.isWithinBackoff(queueName, retrying)) {
                return retrying;
            }
            skippedJobIds.push(retrying.id);
        }
    }

    private findOldestRecord(
        manager: EntityManager,
        queueName: string,
        state: JobState,
        excludeIds: ID[],
    ): Promise<JobRecord | null> {
        const qb = manager
            .getRepository(JobRecord)
            .createQueryBuilder('record')
            .where('record.queueName = :queueName', { queueName })
            .andWhere('record.state = :state', { state })
            .orderBy('record.createdAt', 'ASC')
            .limit(1);
        if (excludeIds.length) {
            qb.andWhere('record.id NOT IN (:...excludeIds)', { excludeIds });
        }
        return qb.getOne();
    }

    /**
     * Locks the row of the given job, unless another worker has taken the job in the meantime.
     */
    private async lockRecord(
        manager: EntityManager,
        queueName: string,
        candidate: JobRecord,
        skipLocked: boolean,
    ): Promise<JobRecord | undefined> {
        const qb = manager
            .getRepository(JobRecord)
            .createQueryBuilder('record')
            .where('record.id = :id', { id: candidate.id })
            .andWhere('record.state = :state', { state: candidate.state })
            .setLock('pessimistic_write');
        if (skipLocked) {
            // A job which is locked is being taken by another worker, so there is no point in
            // waiting for it.
            qb.setOnLocked('skip_locked');
        }
        const record = await qb.getOne();
        if (!record || (record.state === JobState.RETRYING && this.isWithinBackoff(queueName, record))) {
            return;
        }
        return record;
    }

    private isWithinBackoff(queueName: string, record: JobRecord): boolean {
        if (typeof this.backOffStrategy !== 'function') {
            return false;
        }
        const msSinceLastFailure = Date.now() - +record.updatedAt;
        const backOffDelayMs = this.backOffStrategy(queueName, record.attempts, this.fromRecord(record));
        return msSinceLastFailure < backOffDelayMs;
    }

    /**
     * `FOR UPDATE SKIP LOCKED` is supported by PostgreSQL, MySQL 8.0+ and MariaDB 10.6+. On older
     * MySQL and MariaDB versions it is a syntax error, so the server version is checked once.
     */
    private async supportsSkipLocked(connection: DataSource): Promise<boolean> {
        if (this.skipLockedSupported === undefined) {
            this.skipLockedSupported = await this.detectSkipLockedSupport(connection);
        }
        return this.skipLockedSupported;
    }

    private async detectSkipLockedSupport(connection: DataSource): Promise<boolean> {
        const type = getDatabaseType(connection);
        if (type === 'postgres') {
            return true;
        }
        if (type !== 'mysql' && type !== 'mariadb') {
            return false;
        }
        // The raw version string is used rather than the TypeORM driver's `version`, because
        // the driver strips the "-MariaDB" suffix, and a MariaDB server can also be used via
        // the "mysql" driver.
        const result: Array<{ version: string }> = await connection.query('SELECT VERSION() AS version');
        return serverSupportsSkipLocked(String(result[0]?.version ?? ''));
    }

    async update(job: Job<any>): Promise<void> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const connection = this.rawConnection;
        // Take the snapshot at request time, not when the write runs.
        const record = this.toRecord(job);
        // The progress listener does not await its update, so it can overlap with the write for
        // a failure or completion. Applying the writes of one job in order means that the
        // fallback of an older write can not replace a state stored by a newer one.
        const previous = this.pendingUpdates.get(String(job.id)) ?? Promise.resolve();
        const run = previous.then(() => this.saveRecord(connection, job, record));
        const tail = run.catch(() => undefined);
        this.pendingUpdates.set(String(job.id), tail);
        try {
            await run;
        } finally {
            if (this.pendingUpdates.get(String(job.id)) === tail) {
                this.pendingUpdates.delete(String(job.id));
            }
        }
    }

    private async saveRecord(connection: DataSource, job: Job<any>, record: Partial<JobRecord>) {
        const save = (values: Partial<JobRecord>) =>
            connection
                .getRepository(JobRecord)
                .createQueryBuilder('job')
                .update()
                .set(values)
                .where('id = :id', { id: job.id })
                .andWhere('settledAt IS NULL')
                .execute();
        try {
            await save(record);
        } catch (e: any) {
            // If the full update is refused (for example a result which does not fit its
            // column), the job would stay RUNNING forever and its worker slot would never be
            // reported as settled. Record the state change on its own so that the job at least
            // ends up in the state it really has. Only if that fails too is the error thrown.
            Logger.warn(
                `Could not save the full update of job ${String(job.id)} [${job.queueName}], saving its state only: ${String(
                    e?.message,
                )}`,
            );
            await save({
                state: record.state,
                progress: record.progress,
                error: record.error,
                startedAt: record.startedAt,
                settledAt: record.settledAt,
                isSettled: record.isSettled,
                retries: record.retries,
                attempts: record.attempts,
            });
        }
    }

    /**
     * MySQL and MariaDB map the `error` column to VARCHAR(255) and, in strict mode, reject a longer
     * value instead of cutting it. A failed job's error is the message of whatever was thrown
     * (a bulk error can run to thousands of characters), so it is cut to fit before saving.
     */
    private truncateError(message: string | undefined): string | undefined {
        if (message == null) {
            return undefined;
        }
        if (!this.rawConnection || !this.usesFixedLengthError(this.rawConnection)) {
            return message;
        }
        // A job can throw an object whose `message` is not a string, and `Job.fail()` stores it as is.
        const text = String(message);
        return text.length <= JOB_ERROR_MAX_LENGTH ? text : text.slice(0, JOB_ERROR_MAX_LENGTH - 3) + '...';
    }

    private usesFixedLengthError(connection: DataSource): boolean {
        const type = getDatabaseType(connection);
        return type === 'mysql' || type === 'mariadb';
    }

    /**
     * Reads the job from the primary before and after the update. A replica may not have a new
     * job yet, nor the cancellation. `update()` writes nothing to a settled job, for example one
     * that completed after the first read, so the second read returns the stored state.
     */
    async cancelJob(jobId: ID): Promise<Job | undefined> {
        const record = await this.findRecordOnPrimary(jobId);
        if (!record) {
            return;
        }
        const job = this.fromRecord(record);
        job.cancel();
        await this.update(job);
        const stored = await this.findRecordOnPrimary(jobId);
        return stored ? this.fromRecord(stored) : undefined;
    }

    /**
     * Releases the query runner before it returns, so that a caller does not hold a connection
     * while `update()` takes another one from the pool.
     */
    private async findRecordOnPrimary(id: ID): Promise<JobRecord | null> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const queryRunner = this.rawConnection.createQueryRunner('master');
        try {
            return await queryRunner.manager.getRepository(JobRecord).findOne({ where: { id } });
        } finally {
            await queryRunner.release();
        }
    }

    async findMany(options?: JobListOptions): Promise<PaginatedList<Job>> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        return this.listQueryBuilder
            .build(JobRecord, options)
            .getManyAndCount()
            .then(([items, totalItems]) => ({
                items: items.map(this.fromRecord),
                totalItems,
            }));
    }

    async findOne(id: ID): Promise<Job | undefined> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const record = await this.rawConnection.getRepository(JobRecord).findOne({ where: { id } });
        if (record) {
            return this.fromRecord(record);
        }
    }

    async findManyById(ids: ID[]): Promise<Job[]> {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        return this.rawConnection
            .getRepository(JobRecord)
            .find({ where: { id: In(ids) } })
            .then(records => records.map(this.fromRecord));
    }

    async removeSettledJobs(queueNames: string[] = [], olderThan?: Date) {
        if (!this.connectionAvailable(this.rawConnection)) {
            throw new Error('Connection not available');
        }
        const findOptions: FindOptionsWhere<JobRecord> = {
            ...(0 < queueNames.length ? { queueName: In(queueNames) } : {}),
            isSettled: true,
            settledAt: LessThan(olderThan || new Date()),
        };
        const toDelete = await this.rawConnection.getRepository(JobRecord).find({ where: findOptions });
        const deleteCount = await this.rawConnection.getRepository(JobRecord).count({ where: findOptions });
        await this.rawConnection.getRepository(JobRecord).delete(findOptions);
        return deleteCount;
    }

    private connectionAvailable(connection: DataSource | undefined): connection is DataSource {
        return !!this.rawConnection && this.rawConnection.isInitialized;
    }

    private toRecord(job: Job<any>, data?: any, retries?: number): JobRecord {
        return new JobRecord({
            id: job.id || undefined,
            queueName: job.queueName,
            data: data ?? job.data,
            state: job.state,
            progress: job.progress,
            result: job.result,
            error: this.truncateError(job.error),
            startedAt: job.startedAt,
            settledAt: job.settledAt,
            isSettled: job.isSettled,
            retries: retries ?? job.retries,
            attempts: job.attempts,
        });
    }

    private fromRecord(this: void, jobRecord: JobRecord): Job<any> {
        return new Job<any>(jobRecord);
    }
}

/**
 * Whether a MySQL or MariaDB server with the given `SELECT VERSION()` string supports
 * `SELECT ... FOR UPDATE SKIP LOCKED` (MySQL 8.0+, MariaDB 10.6+).
 */
export function serverSupportsSkipLocked(versionString: string): boolean {
    const match = versionString.match(/^(\d+)\.(\d+)/);
    if (!match) {
        return false;
    }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (/mariadb/i.test(versionString)) {
        return major > 10 || (major === 10 && minor >= 6);
    }
    return major >= 8;
}
