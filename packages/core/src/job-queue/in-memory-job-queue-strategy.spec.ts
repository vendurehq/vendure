/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { JobListOptions, JobState, LogicalOperator, SortOrder } from '@vendure/common/lib/generated-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InMemoryJobQueueStrategy } from './in-memory-job-queue-strategy';
import { Job } from './job';

describe('InMemoryJobQueueStrategy', () => {
    let strategy: InMemoryJobQueueStrategy;
    beforeEach(() => {
        strategy = new InMemoryJobQueueStrategy();
        // init with mock injector & ProcessContext
        strategy.init({
            get() {
                return { isWorker: false };
            },
        } as any);
    });

    afterEach(async () => {
        strategy.destroy();
    });

    describe('findMany options', () => {
        beforeEach(async () => {
            await strategy.add(
                new Job({
                    id: 'video-1',
                    queueName: 'video',
                    data: {},
                    createdAt: new Date('2020-04-03T10:00:00.000Z'),
                }),
            );
            await strategy.add(
                new Job({
                    id: 'video-2',
                    queueName: 'video',
                    data: {},
                    createdAt: new Date('2020-04-03T10:01:00.000Z'),
                }),
            );
            await strategy.add(
                new Job({
                    id: 'email-1',
                    queueName: 'email',
                    data: {},
                    createdAt: new Date('2020-04-03T10:02:00.000Z'),
                }),
            );
            await strategy.add(
                new Job({
                    id: 'video-3',
                    queueName: 'video',
                    data: {},
                    createdAt: new Date('2020-04-03T10:03:00.000Z'),
                }),
            );
            await strategy.add(
                new Job({
                    id: 'email-2',
                    queueName: 'email',
                    data: {},
                    createdAt: new Date('2020-04-03T10:04:00.000Z'),
                }),
            );
        });

        async function getIdResultsFor(options: JobListOptions): Promise<string[]> {
            const result = await strategy.findMany(options);
            return result.items.map(j => j.id as string);
        }

        it('take & skip', async () => {
            expect(await getIdResultsFor({ take: 1 })).toEqual(['video-1']);
            expect(await getIdResultsFor({ take: 1, skip: 1 })).toEqual(['video-2']);
            expect(await getIdResultsFor({ take: 10, skip: 2 })).toEqual(['email-1', 'video-3', 'email-2']);
        });

        it('totalItems counts all matches, not the returned page', async () => {
            expect(await strategy.findMany({ take: 1 })).toMatchObject({ totalItems: 5 });
            expect(await strategy.findMany({ take: 1, skip: 1 })).toMatchObject({ totalItems: 5 });
            expect(await strategy.findMany({ take: 2, skip: 4 })).toMatchObject({ totalItems: 5 });
        });

        it('totalItems counts matches after filtering', async () => {
            const result = await strategy.findMany({
                take: 1,
                filter: { queueName: { eq: 'video' } },
            });
            expect(result.items.length).toBe(1);
            expect(result.totalItems).toBe(3);
        });

        it('sort createdAt', async () => {
            expect(await getIdResultsFor({ sort: { createdAt: SortOrder.DESC } })).toEqual([
                'email-2',
                'video-3',
                'email-1',
                'video-2',
                'video-1',
            ]);
            expect(await getIdResultsFor({ sort: { createdAt: SortOrder.ASC } })).toEqual([
                'video-1',
                'video-2',
                'email-1',
                'video-3',
                'email-2',
            ]);
        });

        it('sort id', async () => {
            expect(await getIdResultsFor({ sort: { id: SortOrder.DESC } })).toEqual([
                'video-3',
                'video-2',
                'video-1',
                'email-2',
                'email-1',
            ]);
            expect(await getIdResultsFor({ sort: { id: SortOrder.ASC } })).toEqual([
                'email-1',
                'email-2',
                'video-1',
                'video-2',
                'video-3',
            ]);
        });

        it('filter queueName', async () => {
            expect(await getIdResultsFor({ filter: { queueName: { eq: 'video' } } })).toEqual([
                'video-1',
                'video-2',
                'video-3',
            ]);

            expect(await getIdResultsFor({ filter: { queueName: { contains: 'vid' } } })).toEqual([
                'video-1',
                'video-2',
                'video-3',
            ]);
        });

        it('filter isSettled', async () => {
            const video1 = await strategy.findOne('video-1');
            video1?.complete();
            await strategy.update(video1!);

            expect(await getIdResultsFor({ filter: { isSettled: { eq: true } } })).toEqual(['video-1']);
        });
    });

    // The operators must give the same results as the list query builder, which the SQL-based
    // strategies use.
    describe('findMany operator semantics', () => {
        beforeEach(async () => {
            const jobs = [
                { id: 'job-0', queueName: 'a', progress: 0, createdAt: new Date(1000) },
                { id: 'job-1', queueName: 'b', progress: 1, createdAt: new Date(1001) },
                { id: 'job-2', queueName: 'b', progress: 2, createdAt: new Date(1002) },
            ];
            for (const job of jobs) {
                await strategy.add(new Job({ ...job, data: {} }));
            }
        });

        async function getIdResultsFor(options: JobListOptions): Promise<string[]> {
            const result = await strategy.findMany(options);
            return result.items.map(j => j.id as string);
        }

        it('number comparisons with a zero operand', async () => {
            expect(await getIdResultsFor({ filter: { progress: { gt: 0 } } })).toEqual(['job-1', 'job-2']);
            expect(await getIdResultsFor({ filter: { progress: { gte: 0 } } })).toEqual([
                'job-0',
                'job-1',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { progress: { lt: 0 } } })).toEqual([]);
            expect(await getIdResultsFor({ filter: { progress: { lte: 0 } } })).toEqual(['job-0']);
            expect(await getIdResultsFor({ filter: { progress: { eq: 0 } } })).toEqual(['job-0']);
        });

        it('between includes both endpoints', async () => {
            expect(
                await getIdResultsFor({ filter: { progress: { between: { start: 0, end: 2 } } } }),
            ).toEqual(['job-0', 'job-1', 'job-2']);
            expect(
                await getIdResultsFor({ filter: { progress: { between: { start: 1, end: 1 } } } }),
            ).toEqual(['job-1']);
            expect(
                await getIdResultsFor({
                    filter: { createdAt: { between: { start: new Date(1000), end: new Date(1002) } } },
                }),
            ).toEqual(['job-0', 'job-1', 'job-2']);
        });

        it('before and after exclude an equal date', async () => {
            expect(await getIdResultsFor({ filter: { createdAt: { before: new Date(1001) } } })).toEqual([
                'job-0',
            ]);
            expect(await getIdResultsFor({ filter: { createdAt: { after: new Date(1001) } } })).toEqual([
                'job-2',
            ]);
        });

        it('filterOperator OR', async () => {
            const filter = { queueName: { eq: 'a' }, progress: { eq: 2 } };
            expect(await getIdResultsFor({ filter })).toEqual([]);
            expect(await getIdResultsFor({ filter, filterOperator: LogicalOperator.AND })).toEqual([]);
            expect(await getIdResultsFor({ filter, filterOperator: LogicalOperator.OR })).toEqual([
                'job-0',
                'job-2',
            ]);
        });

        it('nested _and and _or', async () => {
            expect(
                await getIdResultsFor({
                    filter: { _or: [{ queueName: { eq: 'a' } }, { progress: { eq: 2 } }] },
                }),
            ).toEqual(['job-0', 'job-2']);
            expect(
                await getIdResultsFor({
                    filter: { _and: [{ queueName: { eq: 'b' } }, { progress: { gt: 1 } }] },
                }),
            ).toEqual(['job-2']);
            expect(
                await getIdResultsFor({
                    filter: {
                        queueName: { eq: 'b' },
                        _or: [
                            { progress: { eq: 0 } },
                            { _and: [{ progress: { gte: 1 } }, { progress: { lt: 2 } }] },
                        ],
                    },
                }),
            ).toEqual(['job-1']);
            expect(
                await getIdResultsFor({
                    filter: { queueName: { eq: 'a' }, _and: [{ progress: { gt: 1 } }] },
                    filterOperator: LogicalOperator.OR,
                }),
            ).toEqual(['job-0', 'job-2']);
        });

        // The GraphQL schema allows `_and` and `_or` to be null.
        it('ignores a null or undefined _and and _or', async () => {
            for (const group of [null, undefined]) {
                for (const key of ['_and', '_or'] as const) {
                    const topLevel = await strategy.findMany({
                        filter: { [key]: group, queueName: { eq: 'a' } },
                    });
                    expect(topLevel.items.map(j => j.id)).toEqual(['job-0']);
                    expect(topLevel.totalItems).toBe(1);

                    const nested = await strategy.findMany({
                        filter: {
                            queueName: { eq: 'b' },
                            _and: [{ [key]: group, progress: { gt: 1 } }],
                        },
                    });
                    expect(nested.items.map(j => j.id)).toEqual(['job-2']);
                    expect(nested.totalItems).toBe(1);

                    const onlyNull = await strategy.findMany({ filter: { [key]: group }, take: 1 });
                    expect(onlyNull.items.map(j => j.id)).toEqual(['job-0']);
                    expect(onlyNull.totalItems).toBe(3);
                }
            }
            expect(
                await getIdResultsFor({
                    filter: {
                        _and: null as any,
                        _or: [{ queueName: { eq: 'a' } }, { _and: null as any, progress: { eq: 2 } }],
                    },
                }),
            ).toEqual(['job-0', 'job-2']);
        });

        it('queueName notEq, in, notIn and notContains', async () => {
            expect(await getIdResultsFor({ filter: { queueName: { notEq: 'a' } } })).toEqual([
                'job-1',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { queueName: { in: ['a'] } } })).toEqual(['job-0']);
            expect(await getIdResultsFor({ filter: { queueName: { in: [] } } })).toEqual([]);
            expect(await getIdResultsFor({ filter: { queueName: { notIn: ['a'] } } })).toEqual([
                'job-1',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { queueName: { notIn: [] } } })).toEqual([
                'job-0',
                'job-1',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { queueName: { notContains: 'a' } } })).toEqual([
                'job-1',
                'job-2',
            ]);
        });

        it('filters before paging and counts totalItems before paging', async () => {
            const result = await strategy.findMany({
                filter: { queueName: { eq: 'b' } },
                skip: 1,
                take: 1,
            });
            expect(result.items.map(j => j.id)).toEqual(['job-2']);
            expect(result.totalItems).toBe(2);
        });

        it('ignores a take of zero', async () => {
            expect(await getIdResultsFor({ take: 0 })).toEqual(['job-0', 'job-1', 'job-2']);
            const skipped = await strategy.findMany({ skip: 1, take: 0 });
            expect(skipped.items.map(j => j.id)).toEqual(['job-1', 'job-2']);
            expect(skipped.totalItems).toBe(3);
            expect(await getIdResultsFor({ skip: 1, take: 1 })).toEqual(['job-1']);
        });

        // In SQL, a comparison with NULL matches no rows. `in: null` and `notIn: null` become
        // `1 = 0` and `1 = 1`, and `isNull: null` becomes `IS NOT NULL`.
        it('explicit null operands', async () => {
            const none = { ids: [], totalItems: 0 };
            const all = { ids: ['job-0', 'job-1', 'job-2'], totalItems: 3 };
            // The generated input types do not include null, which a GraphQL client can send.
            const resultsFor = async (options: any) => {
                const result = await strategy.findMany(options);
                return { ids: result.items.map(j => j.id), totalItems: result.totalItems };
            };

            expect(await resultsFor({ filter: { _or: [{ queueName: { notEq: null } }] } })).toEqual(none);
            expect(
                await resultsFor({
                    filter: { _and: [{ queueName: { notEq: null } }, { queueName: { eq: 'a' } }] },
                }),
            ).toEqual(none);
            expect(await resultsFor({ filter: { _or: [{ progress: { gte: null } }] } })).toEqual(none);
            for (const operator of ['eq', 'notEq', 'gt', 'gte', 'lt', 'lte']) {
                expect(await resultsFor({ filter: { progress: { [operator]: null } } })).toEqual(none);
            }
            for (const operator of ['eq', 'before', 'after']) {
                expect(await resultsFor({ filter: { createdAt: { [operator]: null } } })).toEqual(none);
            }
            expect(await resultsFor({ filter: { queueName: { in: null } } })).toEqual(none);
            expect(await resultsFor({ filter: { queueName: { notIn: null } } })).toEqual(all);
            expect(await resultsFor({ filter: { progress: { isNull: null } } })).toEqual(all);
            expect(await resultsFor({ filter: { settledAt: { isNull: null } } })).toEqual(none);

            // A matching sibling in an OR still matches.
            expect(
                await resultsFor({
                    filter: { _or: [{ queueName: { notEq: null } }, { queueName: { eq: 'a' } }] },
                }),
            ).toEqual({ ids: ['job-0'], totalItems: 1 });
            expect(
                await resultsFor({
                    filter: { progress: { gt: null }, queueName: { eq: 'b' } },
                    filterOperator: LogicalOperator.OR,
                    take: 1,
                }),
            ).toEqual({ ids: ['job-1'], totalItems: 2 });

            // The strategy still ignores a null operand for these operators, and an undefined one.
            for (const operators of [
                { contains: null },
                { notContains: null },
                { regex: null },
                { notEq: undefined },
            ]) {
                expect(await resultsFor({ filter: { queueName: operators } })).toEqual(all);
            }
            expect(await resultsFor({ filter: { progress: { between: null } } })).toEqual(all);
        });

        it('treats a negative skip or take as 0', async () => {
            const negativeSkip = await strategy.findMany({ skip: -1 });
            expect(negativeSkip.items.map(j => j.id)).toEqual(['job-0', 'job-1', 'job-2']);
            expect(negativeSkip.totalItems).toBe(3);
            expect(await getIdResultsFor({ take: -1 })).toEqual(['job-0', 'job-1', 'job-2']);
            expect(await getIdResultsFor({ skip: -1, take: 1 })).toEqual(['job-0']);
            expect(await getIdResultsFor({ skip: 1, take: -1 })).toEqual(['job-1', 'job-2']);
        });

        it('contains and notContains ignore case and surrounding whitespace', async () => {
            expect(await getIdResultsFor({ filter: { queueName: { contains: 'A' } } })).toEqual(['job-0']);
            expect(await getIdResultsFor({ filter: { queueName: { contains: ' a ' } } })).toEqual(['job-0']);
            expect(await getIdResultsFor({ filter: { queueName: { notContains: 'B' } } })).toEqual(['job-0']);
            expect(await getIdResultsFor({ filter: { queueName: { notContains: ' b' } } })).toEqual([
                'job-0',
            ]);
        });

        it('eq compares dates by value', async () => {
            expect(await getIdResultsFor({ filter: { createdAt: { eq: new Date(1001) } } })).toEqual([
                'job-1',
            ]);
            expect(
                await getIdResultsFor({
                    filter: {
                        _or: [{ createdAt: { eq: new Date(1000) } }, { queueName: { eq: 'missing' } }],
                    },
                }),
            ).toEqual(['job-0']);
            // As in SQL, where `= NULL` matches no rows.
            expect(await getIdResultsFor({ filter: { settledAt: { eq: null } } })).toEqual([]);
        });

        it('id and state operators', async () => {
            const job1 = await strategy.findOne('job-1');
            job1!.complete();
            await strategy.update(job1!);

            expect(await getIdResultsFor({ filter: { id: { notEq: 'job-1' } } })).toEqual(['job-0', 'job-2']);
            expect(await getIdResultsFor({ filter: { id: { in: ['job-0', 'job-2'] } } })).toEqual([
                'job-0',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { id: { notIn: ['job-0', 'job-2'] } } })).toEqual([
                'job-1',
            ]);
            expect(await getIdResultsFor({ filter: { state: { eq: JobState.COMPLETED } } })).toEqual([
                'job-1',
            ]);
            expect(await getIdResultsFor({ filter: { state: { notEq: JobState.PENDING } } })).toEqual([
                'job-1',
            ]);
            expect(await getIdResultsFor({ filter: { state: { in: [JobState.COMPLETED] } } })).toEqual([
                'job-1',
            ]);
            expect(await getIdResultsFor({ filter: { state: { notIn: [JobState.COMPLETED] } } })).toEqual([
                'job-0',
                'job-2',
            ]);
            expect(await getIdResultsFor({ filter: { state: { contains: 'pend' } } })).toEqual([
                'job-0',
                'job-2',
            ]);
        });
    });

    // As in SQL, `isNull: true` matches a missing value and `isNull: false` matches a present one.
    describe('findMany isNull', () => {
        beforeEach(async () => {
            const jobs = [
                { id: 'job-0', queueName: 'a', state: JobState.PENDING, progress: 0 },
                {
                    id: 'job-1',
                    queueName: 'b',
                    state: JobState.COMPLETED,
                    progress: 100,
                    settledAt: new Date(2000),
                },
                {
                    id: 'job-2',
                    queueName: 'a',
                    state: JobState.COMPLETED,
                    progress: 100,
                    settledAt: new Date(2001),
                },
            ];
            for (const job of jobs) {
                await strategy.add(new Job({ ...job, data: {} }));
            }
        });

        async function getResultsFor(options: JobListOptions) {
            const result = await strategy.findMany(options);
            return { ids: result.items.map(j => j.id), totalItems: result.totalItems };
        }

        it('top-level isNull true and false', async () => {
            expect(await getResultsFor({ filter: { settledAt: { isNull: true } } })).toEqual({
                ids: ['job-0'],
                totalItems: 1,
            });
            expect(await getResultsFor({ filter: { settledAt: { isNull: false } } })).toEqual({
                ids: ['job-1', 'job-2'],
                totalItems: 2,
            });
        });

        it('isNull inside _or and nested groups', async () => {
            expect(
                await getResultsFor({
                    filter: { _or: [{ settledAt: { isNull: true } }, { queueName: { eq: 'b' } }] },
                }),
            ).toEqual({ ids: ['job-0', 'job-1'], totalItems: 2 });
            expect(
                await getResultsFor({
                    filter: {
                        queueName: { eq: 'a' },
                        _and: [{ _or: [{ settledAt: { isNull: false } }, { progress: { eq: 0 } }] }],
                    },
                }),
            ).toEqual({ ids: ['job-0', 'job-2'], totalItems: 2 });
        });

        it('counts totalItems before paging', async () => {
            expect(await getResultsFor({ filter: { settledAt: { isNull: false } }, take: 1 })).toEqual({
                ids: ['job-1'],
                totalItems: 2,
            });
            expect(
                await getResultsFor({ filter: { settledAt: { isNull: false } }, skip: 1, take: 1 }),
            ).toEqual({ ids: ['job-2'], totalItems: 2 });
        });

        // In SQL, a comparison with a NULL column value matches no rows, also for `!=`.
        it('comparisons do not match a missing value', async () => {
            expect(await getResultsFor({ filter: { settledAt: { eq: new Date(2000) } } })).toEqual({
                ids: ['job-1'],
                totalItems: 1,
            });
            expect(await getResultsFor({ filter: { settledAt: { notEq: new Date(2000) } as any } })).toEqual({
                ids: ['job-2'],
                totalItems: 1,
            });
            expect(await getResultsFor({ filter: { settledAt: { before: new Date(3000) } } })).toEqual({
                ids: ['job-1', 'job-2'],
                totalItems: 2,
            });
            expect(await getResultsFor({ filter: { settledAt: { after: new Date(0) } } })).toEqual({
                ids: ['job-1', 'job-2'],
                totalItems: 2,
            });
            expect(
                await getResultsFor({
                    filter: { settledAt: { between: { start: new Date(0), end: new Date(3000) } } },
                }),
            ).toEqual({ ids: ['job-1', 'job-2'], totalItems: 2 });
            expect(
                await getResultsFor({
                    filter: {
                        _or: [{ settledAt: { notEq: new Date(2000) } as any }, { queueName: { eq: 'b' } }],
                    },
                }),
            ).toEqual({ ids: ['job-1', 'job-2'], totalItems: 2 });
        });

        it('treats false and 0 as present values', async () => {
            expect(await getResultsFor({ filter: { progress: { isNull: true } } })).toEqual({
                ids: [],
                totalItems: 0,
            });
            expect(await getResultsFor({ filter: { progress: { isNull: false } } })).toEqual({
                ids: ['job-0', 'job-1', 'job-2'],
                totalItems: 3,
            });
            expect(await getResultsFor({ filter: { isSettled: { isNull: true } } })).toEqual({
                ids: [],
                totalItems: 0,
            });
            expect(
                await getResultsFor({ filter: { isSettled: { isNull: false }, progress: { eq: 0 } } }),
            ).toEqual({ ids: ['job-0'], totalItems: 1 });
        });
    });

    describe('returns snapshots rather than the stored Job instances', () => {
        beforeEach(async () => {
            await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: { foo: 'bar' } }));
        });

        it('findOne returns a new instance on each call', async () => {
            const a = await strategy.findOne('job-1');
            const b = await strategy.findOne('job-1');

            expect(a).toBeDefined();
            expect(b).toBeDefined();
            expect(a).not.toBe(b);
        });

        it('findOne result does not change state after the stored job is started', async () => {
            const beforeStart = await strategy.findOne('job-1');
            expect(beforeStart?.state).toBe(JobState.PENDING);

            const running = await strategy.next('test');
            await strategy.update(running!);

            // The previously-returned job must still describe the state at the time it was read...
            expect(beforeStart?.state).toBe(JobState.PENDING);
            // ...while a fresh read reflects the new state.
            const afterStart = await strategy.findOne('job-1');
            expect(afterStart?.state).toBe(JobState.RUNNING);
            expect(afterStart).not.toBe(beforeStart);
        });

        it('findOne result does not change when the stored job progresses and completes', async () => {
            const running = await strategy.next('test');
            await strategy.update(running!);

            const atStart = await strategy.findOne('job-1');
            expect(atStart?.progress).toBe(0);

            running!.setProgress(50);
            await strategy.update(running!);
            const midway = await strategy.findOne('job-1');

            running!.complete('all done');
            await strategy.update(running!);
            const settled = await strategy.findOne('job-1');

            expect(atStart?.progress).toBe(0);
            expect(atStart?.state).toBe(JobState.RUNNING);
            expect(midway?.progress).toBe(50);
            expect(midway?.state).toBe(JobState.RUNNING);
            expect(settled?.progress).toBe(100);
            expect(settled?.state).toBe(JobState.COMPLETED);
            expect(settled?.result).toBe('all done');
        });

        it('snapshot preserves all job fields', async () => {
            const createdAt = new Date('2021-03-04T05:06:07.000Z');
            // A dedicated job, so that every field differs from the value the Job constructor
            // would fall back to if `snapshot()` dropped it.
            await strategy.add(
                new Job({ id: 'job-2', queueName: 'other', data: { foo: 'bar' }, retries: 3, createdAt }),
            );

            const running = await strategy.next('other');
            running!.setProgress(25);
            await strategy.update(running!);

            const snapshot = await strategy.findOne('job-2');

            expect(snapshot?.id).toBe('job-2');
            expect(snapshot?.queueName).toBe('other');
            expect(snapshot?.data).toEqual({ foo: 'bar' });
            expect(snapshot?.retries).toBe(3);
            expect(snapshot?.attempts).toBe(1);
            expect(snapshot?.state).toBe(JobState.RUNNING);
            expect(snapshot?.progress).toBe(25);
            expect(snapshot?.createdAt).toEqual(createdAt);
            expect(snapshot?.startedAt).toEqual(running!.startedAt);
            expect(snapshot?.settledAt).toBeUndefined();
            expect(snapshot?.error).toBeUndefined();
        });

        it('snapshot preserves settledAt of a completed job', async () => {
            const running = await strategy.next('test');
            running!.complete('all done');
            await strategy.update(running!);

            const snapshot = await strategy.findOne('job-1');

            expect(snapshot?.state).toBe(JobState.COMPLETED);
            expect(snapshot?.result).toBe('all done');
            expect(snapshot?.settledAt).toBeInstanceOf(Date);
            expect(snapshot?.settledAt).toEqual(running!.settledAt);
            // `isSettled` is derived from settledAt, and `removeSettledJobs()` filters on it,
            // so a snapshot which lost settledAt would silently never be considered settled.
            expect(snapshot?.isSettled).toBe(true);
        });

        it('snapshot preserves settledAt and error of a failed job', async () => {
            const running = await strategy.next('test');
            running!.fail(new Error('it broke'));
            await strategy.update(running!);

            const snapshot = await strategy.findOne('job-1');

            expect(snapshot?.state).toBe(JobState.FAILED);
            expect(snapshot?.error).toBe('it broke');
            expect(snapshot?.settledAt).toBeInstanceOf(Date);
            expect(snapshot?.settledAt).toEqual(running!.settledAt);
            expect(snapshot?.isSettled).toBe(true);
        });

        it('findMany and findManyById return new instances', async () => {
            const fromFindMany = (await strategy.findMany()).items.find(j => j.id === 'job-1');
            const fromFindManyById = (await strategy.findManyById(['job-1']))[0];
            const fromFindOne = await strategy.findOne('job-1');

            expect(fromFindMany).toBeDefined();
            expect(fromFindManyById).toBeDefined();
            expect(fromFindMany).not.toBe(fromFindManyById);
            expect(fromFindMany).not.toBe(fromFindOne);
            expect(fromFindManyById).not.toBe(fromFindOne);
        });

        it('mutating a returned job does not affect the stored job', async () => {
            const snapshot = await strategy.findOne('job-1');
            snapshot!.complete('not persisted');

            expect((await strategy.findOne('job-1'))?.state).toBe(JobState.PENDING);
        });

        it('cancelling a job which is still PENDING prevents it from being run', async () => {
            const job = await strategy.findOne('job-1');
            job!.cancel();
            await strategy.update(job!);

            expect((await strategy.findOne('job-1'))?.state).toBe(JobState.CANCELLED);
            expect(await strategy.next('test')).toBeUndefined();
            expect((await strategy.findOne('job-1'))?.state).toBe(JobState.CANCELLED);
        });

        it('updating a PENDING job twice does not duplicate its queue entry', async () => {
            const job = await strategy.findOne('job-1');
            await strategy.update(job!);
            await strategy.update(job!);

            expect(await strategy.next('test')).toBeDefined();
            expect(await strategy.next('test')).toBeUndefined();
        });
    });

    describe('cancelJob', () => {
        beforeEach(async () => {
            await strategy.add(new Job({ id: 'job-1', queueName: 'test', data: {} }));
        });

        it('cancels the live instance held by the processing loop', async () => {
            const running = await strategy.next('test');
            await strategy.update(running!);

            const cancelled = await strategy.cancelJob('job-1');

            // `ActiveQueue` holds the instance returned by `next()` for the duration of the run,
            // so the cancellation has to reach that instance and not just the store.
            expect(running!.state).toBe(JobState.CANCELLED);
            expect(cancelled?.state).toBe(JobState.CANCELLED);
            // The returned value is still a snapshot, not the live instance.
            expect(cancelled).not.toBe(running);
            expect((await strategy.findOne('job-1'))?.state).toBe(JobState.CANCELLED);
        });

        it('is not overwritten by a subsequent progress update from the running job', async () => {
            const running = await strategy.next('test');
            await strategy.update(running!);
            // This is the listener `ActiveQueue` registers on the live job for the duration of
            // the run: every `setProgress()` writes the live job back into the store.
            running!.on('progress', job => void strategy.update(job));

            await strategy.cancelJob('job-1');
            running!.setProgress(50);

            expect((await strategy.findOne('job-1'))?.state).toBe(JobState.CANCELLED);
        });

        it('is not run again when the cancelled job then fails with retries left', async () => {
            await strategy.add(new Job({ id: 'job-2', queueName: 'retry', data: {}, retries: 1 }));
            const running = await strategy.next('retry');
            await strategy.update(running!);

            await strategy.cancelJob('job-2');
            // The process function of the cancelled job rejects, and `ActiveQueue` settles it.
            running!.fail(new Error('boom'));
            await strategy.update(running!);

            expect(await strategy.next('retry')).toBeUndefined();
            expect(running!.attempts).toBe(1);
            expect((await strategy.findOne('job-2'))?.state).toBe(JobState.CANCELLED);
        });

        it('returns undefined for an unknown job', async () => {
            expect(await strategy.cancelJob('no-such-job')).toBeUndefined();
        });
    });

    // The Admin API decodes job ids to numbers before they reach the strategy.
    describe('lookups by a numeric id', () => {
        let jobId: string;
        let numericId: number;
        beforeEach(async () => {
            const job = await strategy.add(new Job({ queueName: 'test', data: {} }));
            jobId = String(job.id);
            numericId = Number(job.id);
        });

        it('findOne', async () => {
            expect((await strategy.findOne(numericId))?.id).toBe(jobId);
        });

        it('findManyById', async () => {
            expect((await strategy.findManyById([numericId])).map(j => j.id)).toEqual([jobId]);
        });

        it('findMany filtered by id', async () => {
            const result = await strategy.findMany({
                filter: { id: { eq: numericId as unknown as string } },
            });
            expect(result.items.map(j => j.id)).toEqual([jobId]);
        });

        it('findMany filtered by id with notEq, in and notIn', async () => {
            await strategy.add(new Job({ id: '42', queueName: 'test', data: {} }));
            const idsFor = async (id: object) =>
                (await strategy.findMany({ filter: { id } })).items.map(j => j.id);

            expect(await idsFor({ notEq: numericId })).toEqual(['42']);
            expect(await idsFor({ in: [numericId] })).toEqual([jobId]);
            expect(await idsFor({ notIn: [numericId] })).toEqual(['42']);
            expect(await idsFor({ in: [42, jobId] })).toEqual([jobId, '42']);
            expect(await idsFor({ notIn: [42, jobId] })).toEqual([]);
        });

        it('cancelJob', async () => {
            expect((await strategy.cancelJob(numericId))?.state).toBe(JobState.CANCELLED);
            expect((await strategy.findOne(jobId))?.state).toBe(JobState.CANCELLED);
        });
    });
});
