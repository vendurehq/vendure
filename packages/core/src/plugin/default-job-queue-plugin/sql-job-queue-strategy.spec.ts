import { JobState } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../config/entity/auto-increment-id-strategy';
import { setEntityIdStrategy } from '../../entity/set-entity-id-strategy';
import { Job } from '../../job-queue/job';

import { JobRecord } from './job-record.entity';
import { serverSupportsSkipLocked, SqlJobQueueStrategy } from './sql-job-queue-strategy';

interface RecordedQuery {
    params: Record<string, any>;
    limit?: number;
    lockMode?: string;
    onLocked?: string;
}

function createStrategy(
    type: string,
    version: string,
    records: Array<Partial<JobRecord>>,
    idsTakenByAnotherWorker: number[] = [],
) {
    const queries: RecordedQuery[] = [];
    const queriesByManager: string[] = [];
    const createQueryBuilder = (managerName: string) => {
        const query: RecordedQuery = { params: {} };
        const qb: any = {
            where: (_: string, params: object) => (Object.assign(query.params, params), qb),
            andWhere: (_: string, params: object) => (Object.assign(query.params, params), qb),
            orderBy: () => qb,
            limit: (limit: number) => ((query.limit = limit), qb),
            setLock: (lockMode: string) => ((query.lockMode = lockMode), qb),
            setOnLocked: (onLocked: string) => ((query.onLocked = onLocked), qb),
            getOne: () => {
                queries.push(query);
                const { id, queueName, state } = query.params;
                queriesByManager.push(
                    query.lockMode ? `${managerName}: lock ${id}` : `${managerName}: find ${state}`,
                );
                const excludeIds: any[] = query.params.excludeIds ?? [];
                if (query.lockMode && idsTakenByAnotherWorker.includes(id)) {
                    return Promise.resolve(null);
                }
                const matching = records
                    .filter(
                        r =>
                            (id === undefined || r.id === id) &&
                            (queueName === undefined || r.queueName === queueName) &&
                            r.state === state &&
                            !excludeIds.includes(r.id),
                    )
                    .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
                return Promise.resolve(matching[0] ?? null);
            },
        };
        return qb;
    };
    const createManager = (managerName: string) => ({
        getRepository: () => ({
            createQueryBuilder: () => createQueryBuilder(managerName),
            save: (saved: any) => {
                queriesByManager.push(`${managerName}: save ${saved.id as number}`);
                return Promise.resolve(saved);
            },
        }),
    });
    let transactionCount = 0;
    const queryRunner = {
        manager: {
            ...createManager('primary'),
            transaction: vi.fn(async (work: (m: any) => Promise<any>) => {
                transactionCount++;
                return work(createManager(`primary transaction ${transactionCount}`));
            }),
        },
        release: vi.fn(() => Promise.resolve()),
    };
    const rawConnection = {
        isInitialized: true,
        options: { type },
        createQueryRunner: vi.fn(() => queryRunner),
        query: vi.fn(() => Promise.resolve([{ version }])),
    };
    const strategy = new SqlJobQueueStrategy({ backoffStrategy: () => 1000 });
    strategy.init({ get: () => ({ rawConnection }) } as any);
    return { strategy, queries, queriesByManager, rawConnection, queryRunner };
}

function record(id: number, state: JobState, createdAt: string, updatedAgoMs = 60_000): Partial<JobRecord> {
    return {
        id,
        queueName: 'test',
        state,
        data: {},
        attempts: state === JobState.RETRYING ? 1 : 0,
        retries: 3,
        createdAt: new Date(createdAt),
        updatedAt: new Date(Date.now() - updatedAgoMs),
    };
}

describe('SqlJobQueueStrategy', () => {
    describe('next()', () => {
        it('looks up each state with a LIMIT 1 query, then locks the picked job by its id', async () => {
            const { strategy, queries } = createStrategy('postgres', '', [
                record(1, JobState.PENDING, '2020-01-01T00:00:01Z'),
            ]);
            const job = await strategy.next('test');

            expect(job?.id).toBe(1);
            expect(job?.state).toBe(JobState.RUNNING);
            expect(queries).toEqual([
                { params: { queueName: 'test', state: JobState.PENDING }, limit: 1 },
                { params: { queueName: 'test', state: JobState.RETRYING }, limit: 1 },
                {
                    params: { id: 1, state: JobState.PENDING },
                    lockMode: 'pessimistic_write',
                    onLocked: 'skip_locked',
                },
            ]);
        });

        it('opens a new transaction for each job it tries to lock', async () => {
            const { strategy, queriesByManager } = createStrategy(
                'postgres',
                '',
                [
                    record(1, JobState.PENDING, '2020-01-01T00:00:01Z'),
                    record(2, JobState.PENDING, '2020-01-01T00:00:02Z'),
                ],
                [1],
            );
            const job = await strategy.next('test');

            expect(job?.id).toBe(2);
            expect(queriesByManager).toEqual([
                'primary: find PENDING',
                'primary: find RETRYING',
                'primary transaction 1: lock 1',
                'primary: find PENDING',
                'primary: find RETRYING',
                'primary transaction 2: lock 2',
                'primary transaction 2: save 2',
            ]);
        });

        it('looks up and claims jobs on one query runner on the primary, and releases it', async () => {
            const { strategy, queriesByManager, rawConnection, queryRunner } = createStrategy(
                'postgres',
                '',
                [record(1, JobState.PENDING, '2020-01-01T00:00:01Z')],
            );
            await strategy.next('test');

            expect(rawConnection.createQueryRunner.mock.calls).toEqual([['master']]);
            expect(queriesByManager).toEqual([
                'primary: find PENDING',
                'primary: find RETRYING',
                'primary transaction 1: lock 1',
                'primary transaction 1: save 1',
            ]);
            expect(queryRunner.release).toHaveBeenCalledTimes(1);
        });

        it('releases the query runner when a claim throws', async () => {
            const { strategy, queryRunner } = createStrategy('postgres', '', [
                record(1, JobState.PENDING, '2020-01-01T00:00:01Z'),
            ]);
            queryRunner.manager.transaction.mockRejectedValueOnce(new Error('connection lost'));

            await expect(strategy.next('test')).rejects.toThrow('connection lost');
            expect(queryRunner.release).toHaveBeenCalledTimes(1);
        });

        it('picks a RETRYING job when it is older than the oldest PENDING job', async () => {
            const { strategy } = createStrategy('postgres', '', [
                record(1, JobState.PENDING, '2020-01-01T00:00:02Z'),
                record(2, JobState.RETRYING, '2020-01-01T00:00:01Z'),
            ]);
            expect((await strategy.next('test'))?.id).toBe(2);
        });

        it('skips RETRYING jobs which are within their backoff delay', async () => {
            const { strategy, queries } = createStrategy('postgres', '', [
                record(1, JobState.RETRYING, '2020-01-01T00:00:01Z', 0),
                record(2, JobState.RETRYING, '2020-01-01T00:00:02Z'),
                record(3, JobState.PENDING, '2020-01-01T00:00:03Z'),
            ]);
            expect((await strategy.next('test'))?.id).toBe(2);
            expect(queries[2].params).toEqual({
                queueName: 'test',
                state: JobState.RETRYING,
                excludeIds: [1],
            });
        });

        it('stops checking RETRYING jobs once they are newer than the oldest PENDING job', async () => {
            const { strategy, queries } = createStrategy('postgres', '', [
                record(1, JobState.RETRYING, '2020-01-01T00:00:01Z', 0),
                record(2, JobState.PENDING, '2020-01-01T00:00:02Z'),
                record(3, JobState.RETRYING, '2020-01-01T00:00:03Z'),
            ]);
            expect((await strategy.next('test'))?.id).toBe(2);
            // PENDING, RETRYING (job 1, in backoff), RETRYING (job 3, newer), then the lock
            expect(queries.length).toBe(4);
        });

        it('returns undefined when there is no job', async () => {
            const { strategy } = createStrategy('postgres', '', [
                record(1, JobState.RUNNING, '2020-01-01T00:00:01Z'),
                record(2, JobState.COMPLETED, '2020-01-01T00:00:02Z'),
            ]);
            expect(await strategy.next('test')).toBeUndefined();
        });

        it.each([
            ['postgres', '', 'skip_locked'],
            ['mariadb', '10.6.12-MariaDB', 'skip_locked'],
            ['mariadb', '10.5.27-MariaDB', undefined],
            ['mysql', '8.0.36', 'skip_locked'],
            ['mysql', '5.7.44', undefined],
            // MariaDB server used via the "mysql" driver
            ['mysql', '10.3.39-MariaDB', undefined],
        ])('on %s %s locks the job with onLocked = %s', async (type, version, expected) => {
            const { strategy, queries } = createStrategy(type, version, [
                record(1, JobState.PENDING, '2020-01-01T00:00:01Z'),
            ]);
            await strategy.next('test');
            const lockQueries = queries.filter(q => q.lockMode);
            expect(lockQueries.length).toBe(1);
            expect(lockQueries[0].lockMode).toBe('pessimistic_write');
            expect(lockQueries[0].onLocked).toBe(expected);
        });

        it('checks the server version only once', async () => {
            const { strategy, rawConnection } = createStrategy('mariadb', '11.4.10-MariaDB', []);
            await strategy.next('test');
            await strategy.next('test');
            expect(rawConnection.query).toHaveBeenCalledTimes(1);
        });

        it('does not lock rows, check the version or open a transaction on SQLite', async () => {
            const { strategy, queries, rawConnection, queryRunner } = createStrategy('sqljs', '', [
                record(1, JobState.PENDING, '2020-01-01T00:00:01Z'),
            ]);
            expect((await strategy.next('test'))?.id).toBe(1);
            expect(queries.length).toBe(2);
            expect(queries.every(q => q.lockMode === undefined)).toBe(true);
            expect(rawConnection.query).not.toHaveBeenCalled();
            expect(queryRunner.manager.transaction).not.toHaveBeenCalled();
        });
    });

    describe('cancelJob()', () => {
        let dataSource: DataSource;
        let strategy: SqlJobQueueStrategy;

        beforeAll(async () => {
            await ensureConfigLoaded();
            setEntityIdStrategy(new AutoIncrementIdStrategy(), [JobRecord]);
            dataSource = new DataSource({ type: 'sqljs', entities: [JobRecord], synchronize: true });
            await dataSource.initialize();
            strategy = new SqlJobQueueStrategy();
            strategy.init({ get: () => ({ rawConnection: dataSource }) } as any);
        });

        afterAll(async () => {
            await dataSource.destroy();
        });

        // Each test uses its own queue, so a job left behind by one test is not claimed by another.
        let queueCount = 0;
        const newQueueName = () => `cancel-test-${++queueCount}`;

        /** Adds a job and claims it, as a worker does. Returns the id and the claimed job. */
        async function addRunningJob(): Promise<{ id: ID; running: Job }> {
            const queueName = newQueueName();
            const added = await strategy.add(new Job({ queueName, data: {} }));
            const running = await strategy.next(queueName);
            if (!added.id || running?.id !== added.id) {
                throw new Error('The added job was not claimed');
            }
            return { id: added.id, running };
        }

        it('cancels a job which has not settled', async () => {
            const { id } = await addRunningJob();

            const cancelled = await strategy.cancelJob(id);

            expect(cancelled?.state).toBe(JobState.CANCELLED);
            expect((await strategy.findOne(id))?.state).toBe(JobState.CANCELLED);
        });

        it('cancels a job which only the primary has, as when a replica lags', async () => {
            const added = await strategy.add(new Job({ queueName: newQueueName(), data: {} }));
            // findOne() may read from a replica, which does not have the new job yet.
            const findOne = vi.spyOn(strategy, 'findOne').mockResolvedValue(undefined);

            try {
                const cancelled = await strategy.cancelJob(added.id as ID);

                expect(cancelled?.state).toBe(JobState.CANCELLED);
            } finally {
                findOne.mockRestore();
            }
            expect((await strategy.findOne(added.id as ID))?.state).toBe(JobState.CANCELLED);
        });

        it('returns the stored job when the job completed before it was cancelled', async () => {
            const { id, running } = await addRunningJob();
            running.complete('done');
            await strategy.update(running);

            const result = await strategy.cancelJob(id);

            expect(result?.state).toBe(JobState.COMPLETED);
            expect(result?.result).toBe('done');
            expect((await strategy.findOne(id))?.state).toBe(JobState.COMPLETED);
        });

        it('returns the stored job when the job completes between the read and the write', async () => {
            const { id, running } = await addRunningJob();
            const originalUpdate = strategy.update.bind(strategy);
            const update = vi.spyOn(strategy, 'update').mockImplementationOnce(async cancelled => {
                // The worker settles the job after cancelJob() has read it.
                running.complete('done');
                await originalUpdate(running);
                await originalUpdate(cancelled);
            });

            try {
                const result = await strategy.cancelJob(id);

                expect(result?.state).toBe(JobState.COMPLETED);
                expect((await strategy.findOne(id))?.state).toBe(JobState.COMPLETED);
            } finally {
                update.mockRestore();
            }
        });

        it('keeps a stored cancellation when the worker then fails the job with retries left', async () => {
            const queueName = newQueueName();
            const added = await strategy.add(new Job({ queueName, data: {}, retries: 1 }));
            const running = await strategy.next(queueName);
            if (!running || running.id !== added.id) {
                throw new Error('The added job was not claimed');
            }

            // The worker's job instance is not cancelled, because the cancellation poll has not
            // run yet, so it goes to RETRYING. The update writes nothing to the settled record.
            await strategy.cancelJob(running.id as ID);
            running.fail(new Error('boom'));
            expect(running.state).toBe(JobState.RETRYING);
            await strategy.update(running);

            expect((await strategy.findOne(running.id as ID))?.state).toBe(JobState.CANCELLED);
            expect(await strategy.next(queueName)).toBeUndefined();
        });

        it('reads on the primary and holds no query runner while it updates', async () => {
            const { id } = await addRunningJob();
            const openPrimaryRunners = new Set<unknown>();
            const events: string[] = [];
            const originalCreateQueryRunner = dataSource.createQueryRunner.bind(dataSource);
            const createQueryRunner = vi.spyOn(dataSource, 'createQueryRunner').mockImplementation(mode => {
                const queryRunner = originalCreateQueryRunner(mode);
                if (mode === 'master') {
                    events.push('read on primary');
                    openPrimaryRunners.add(queryRunner);
                    const release = queryRunner.release.bind(queryRunner);
                    queryRunner.release = () => (openPrimaryRunners.delete(queryRunner), release());
                }
                return queryRunner;
            });
            const originalUpdate = strategy.update.bind(strategy);
            const update = vi.spyOn(strategy, 'update').mockImplementation(job => {
                events.push(`update with ${openPrimaryRunners.size} open runners`);
                return originalUpdate(job);
            });

            try {
                await strategy.cancelJob(id);
                await strategy.cancelJob(99999);
            } finally {
                createQueryRunner.mockRestore();
                update.mockRestore();
            }

            expect(events).toEqual([
                'read on primary',
                'update with 0 open runners',
                'read on primary',
                // The unknown job
                'read on primary',
            ]);
            expect(openPrimaryRunners.size).toBe(0);
        });

        it('releases the query runner when the read fails', async () => {
            const { id } = await addRunningJob();
            const released = vi.fn();
            const originalCreateQueryRunner = dataSource.createQueryRunner.bind(dataSource);
            const createQueryRunner = vi
                .spyOn(dataSource, 'createQueryRunner')
                .mockImplementationOnce(mode => {
                    const queryRunner = originalCreateQueryRunner(mode);
                    vi.spyOn(queryRunner.manager, 'getRepository').mockImplementation(() => {
                        throw new Error('read failed');
                    });
                    const release = queryRunner.release.bind(queryRunner);
                    queryRunner.release = () => (released(), release());
                    return queryRunner;
                });

            try {
                await expect(strategy.cancelJob(id)).rejects.toThrow('read failed');
            } finally {
                createQueryRunner.mockRestore();
            }
            expect(released).toHaveBeenCalledTimes(1);
            expect((await strategy.findOne(id))?.state).toBe(JobState.RUNNING);
        });

        it('returns undefined for an unknown job', async () => {
            expect(await strategy.cancelJob(99999)).toBeUndefined();
        });
    });

    describe('serverSupportsSkipLocked()', () => {
        it.each([
            ['8.0.36', true],
            ['8.4.3-standard', true],
            ['9.1.0', true],
            ['8.0.mysql_aurora.3.05.2', true],
            ['5.7.44-log', false],
            ['5.7.mysql_aurora.2.11.2', false],
            ['10.6.12-MariaDB-1:10.6.12+maria~ubu2004', true],
            ['10.11.6-MariaDB', true],
            ['11.4.10-MariaDB-ubu2204', true],
            ['10.5.27-MariaDB', false],
            ['10.3.39-MariaDB-0+deb10u1', false],
            ['', false],
        ])('%s: %s', (version, expected) => {
            expect(serverSupportsSkipLocked(version)).toBe(expected);
        });
    });
});
