import { describe, expect, it } from 'vitest';

import { Job } from './job';

describe('Job class', () => {
    describe('setProgress()', () => {
        function startedJob() {
            const job = new Job({ queueName: 'test', data: {} });
            job.start();
            return job;
        }

        it.each([
            ['a negative value', -1, 0],
            ['a large negative value', -1000, 0],
            ['the lower bound', 0, 0],
            ['a fractional value', 33.5, 33.5],
            ['a small fractional value', 0.1, 0.1],
            ['the upper bound', 100, 100],
            ['a value above the upper bound', 101, 100],
            ['a large value above the upper bound', 1000, 100],
            ['a fractional value above the upper bound', 100.5, 100],
        ])('stores %s', (_label, input, expected) => {
            const job = startedJob();

            job.setProgress(input);

            expect(job.progress).toBe(expected);
        });

        it('stores NaN as 0', () => {
            const job = startedJob();
            job.setProgress(50);

            job.setProgress(NaN);

            expect(job.progress).toBe(0);
        });

        it('fires a progress event with the clamped value', () => {
            const job = startedJob();
            const seen: number[] = [];
            job.on('progress', j => seen.push(j.progress));

            job.setProgress(-1);
            job.setProgress(42.5);
            job.setProgress(150);

            expect(seen).toEqual([0, 42.5, 100]);
        });
    });

    describe('ensuring job data is serializable', () => {
        it('getters are converted to plain properties', () => {
            class Order {
                code = 123;
                get totalPrice() {
                    return 42;
                }
            }

            const job = new Job({
                queueName: 'test',
                data: new Order(),
            });

            expect(job.data).toEqual({
                code: 123,
                totalPrice: 42,
            });
        });

        it('getters are converted to plain properties (nested)', () => {
            class Order {
                code = 123;
                get totalPrice() {
                    return 42;
                }
            }

            const data: any = {
                order: new Order(),
            };

            const job = new Job({
                queueName: 'test',
                data,
            });

            expect(job.data).toEqual({
                order: {
                    code: 123,
                    totalPrice: 42,
                },
            });
        });

        it('getters are converted to plain properties (nested array)', () => {
            class Order {
                code = 123;
                get totalPrice() {
                    return 42;
                }
            }

            const data: any = {
                orders: [new Order()],
            };

            const job = new Job({
                queueName: 'test',
                data,
            });

            expect(job.data).toEqual({
                orders: [
                    {
                        code: 123,
                        totalPrice: 42,
                    },
                ],
            });
        });

        it('handles dates', () => {
            const date = new Date('2020-03-01T10:00:00Z');

            const job = new Job({
                queueName: 'test',
                data: date as any,
            });

            expect(job.data).toEqual(date.toISOString());
        });

        it('handles dates (nested)', () => {
            const date = new Date('2020-03-01T10:00:00Z');

            const job = new Job({
                queueName: 'test',
                data: { createdAt: date as any },
            });

            expect(job.data).toEqual({ createdAt: date.toISOString() });
        });

        it('handles objects with cycles', () => {
            const parent = {
                name: 'parent',
                child: {
                    name: 'child',
                    parent: {} as any,
                },
            };
            parent.child.parent = parent;

            const job = new Job({
                queueName: 'test',
                data: parent,
            });

            expect(job.data).toEqual({
                name: 'parent',
                child: {
                    name: 'child',
                    parent: '[circular *child.parent]',
                },
            });
        });

        it('handles objects with deep cycles', () => {
            const parent = {
                name: 'parent',
                child1: {
                    name: 'child1',
                    child2: {
                        name: 'child2',
                        child3: {
                            name: 'child3',
                            child4: {
                                name: 'child4',
                                parent: {} as any,
                            },
                        },
                    },
                },
            };
            parent.child1.child2.child3.child4.parent = parent;

            const job = new Job({
                queueName: 'test',
                data: parent,
            });

            expect(job.data).toEqual({
                name: 'parent',
                child1: {
                    name: 'child1',
                    child2: {
                        name: 'child2',
                        child3: {
                            name: 'child3',
                            child4: {
                                name: 'child4',
                                parent: '[circular *child1.child2.child3.child4.parent]',
                            },
                        },
                    },
                },
            });
        });

        it('handles class instances with cycles', async () => {
            class Parent {
                name = 'parent';
                child = new Child();
            }

            class Child {
                name = 'child';
                parent = undefined as Parent | undefined;
            }

            const parent = new Parent();
            const child = parent.child;
            child.parent = parent;

            const job = new Job({
                queueName: 'test',
                data: parent as any,
            });

            expect(job.data).toEqual({
                name: 'parent',
                child: {
                    name: 'child',
                    parent: '[circular *child.parent]',
                },
            });
        });

        describe('shared references', () => {
            it('keeps an object that is referenced from two places', () => {
                const item = { sku: 'A' };

                const job = new Job({
                    queueName: 'test',
                    data: { item, box: { item } },
                });

                expect(job.data).toEqual({ item: { sku: 'A' }, box: { item: { sku: 'A' } } });
                expect(JSON.stringify(job.data)).toBe('{"item":{"sku":"A"},"box":{"item":{"sku":"A"}}}');
            });

            it('keeps a shared object regardless of key order', () => {
                const item = { sku: 'A' };

                const job = new Job({
                    queueName: 'test',
                    data: { box: { item }, item },
                });

                expect(job.data).toEqual({ box: { item: { sku: 'A' } }, item: { sku: 'A' } });
            });

            it('keeps a shared object at the same depth', () => {
                const item = { sku: 'A' };

                const job = new Job({
                    queueName: 'test',
                    data: { first: { item }, second: { item } },
                });

                expect(job.data).toEqual({ first: { item: { sku: 'A' } }, second: { item: { sku: 'A' } } });
            });

            it('keeps a shared object at mixed depths', () => {
                const item = { sku: 'A' };

                const expected = {
                    a: { b: { c: { item: { sku: 'A' } } } },
                    b: { item: { sku: 'A' } },
                    item: { sku: 'A' },
                };

                const shallowFirst = new Job({
                    queueName: 'test',
                    data: { item, b: { item }, a: { b: { c: { item } } } },
                });
                const deepFirst = new Job({
                    queueName: 'test',
                    data: { a: { b: { c: { item } } }, b: { item }, item },
                });

                expect(shallowFirst.data).toEqual(expected);
                expect(deepFirst.data).toEqual(expected);
            });

            it('keeps a shared object inside arrays', () => {
                const item = { sku: 'A' };

                const job = new Job({
                    queueName: 'test',
                    data: { items: [item, item], nested: [[item], { item }], item },
                });

                expect(job.data).toEqual({
                    items: [{ sku: 'A' }, { sku: 'A' }],
                    nested: [[{ sku: 'A' }], { item: { sku: 'A' } }],
                    item: { sku: 'A' },
                });
            });

            it('keeps a shared class instance with getters', () => {
                class Item {
                    get sku() {
                        return 'A';
                    }
                }
                const item = new Item();

                const job = new Job({
                    queueName: 'test',
                    data: { item, box: { item } } as any,
                });

                expect(job.data).toEqual({ item: { sku: 'A' }, box: { item: { sku: 'A' } } });
            });

            it('duplicates a widely shared graph at every reference', () => {
                const channel = { code: 'default' };
                const product = { sku: 'A', channel };
                const lines = [1, 2, 3, 4].map(id => ({ id, product, channel }));

                const job = new Job({
                    queueName: 'test',
                    data: { product, channel, lines, summary: { product, firstLine: lines[0] } },
                });

                const expectedProduct = { sku: 'A', channel: { code: 'default' } };
                expect(job.data).toEqual({
                    product: expectedProduct,
                    channel: { code: 'default' },
                    lines: [1, 2, 3, 4].map(id => ({
                        id,
                        product: expectedProduct,
                        channel: { code: 'default' },
                    })),
                    summary: {
                        product: expectedProduct,
                        firstLine: { id: 1, product: expectedProduct, channel: { code: 'default' } },
                    },
                });
                // The product is reachable from 7 places: directly, from each of the 4 lines,
                // from the summary and from the summary's line. The channel is reachable from
                // 1 direct reference, 4 lines, 7 products and the summary's line = 13 places.
                const json = JSON.stringify(job.data);
                expect(json.match(/"sku":"A"/g)).toHaveLength(7);
                expect(json.match(/"code":"default"/g)).toHaveLength(13);
            });

            it('marks a real cycle in each place a shared object is reached', () => {
                const shared: any = { name: 'shared' };
                shared.self = shared;

                const job = new Job({
                    queueName: 'test',
                    data: { a: shared, b: { shared } },
                });

                expect(job.data).toEqual({
                    a: { name: 'shared', self: '[circular *a.self]' },
                    b: { shared: { name: 'shared', self: '[circular *b.shared.self]' } },
                });
            });

            it('marks a cycle that points to an ancestor of a shared object', () => {
                const item: any = { sku: 'A' };
                const box: any = { item };
                item.box = box;

                const job = new Job({
                    queueName: 'test',
                    data: { item, box },
                });

                expect(job.data).toEqual({
                    item: { sku: 'A', box: { item: '[circular *item.box.item]' } },
                    box: { item: { sku: 'A', box: '[circular *box.item.box]' } },
                });
            });

            it('marks a cycle back to the root while keeping shared siblings', () => {
                const item = { sku: 'A' };
                const root: any = { item, box: { item } };
                root.box.root = root;

                const job = new Job({
                    queueName: 'test',
                    data: root,
                });

                expect(job.data).toEqual({
                    item: { sku: 'A' },
                    box: { item: { sku: 'A' }, root: '[circular *box.root]' },
                });
            });

            describe('depth limit', () => {
                const wrap = (value: any, levels: number) => {
                    let node = value;
                    for (let i = 0; i < levels; i++) {
                        node = { next: node };
                    }
                    return node;
                };
                const unwrap = (value: any, levels: number) => {
                    let node = value;
                    for (let i = 0; i < levels; i++) {
                        node = node.next;
                    }
                    return node;
                };

                it('keeps a shared object that is within the depth limit', () => {
                    const item = { sku: 'A' };

                    const job = new Job({
                        queueName: 'test',
                        data: { item, deep: wrap(item, 8) },
                    });

                    expect(job.data.item).toEqual({ sku: 'A' });
                    expect(unwrap(job.data.deep, 8)).toEqual({ sku: 'A' });
                });

                it('stops at the depth limit without dropping the shallow copy', () => {
                    const item = { sku: 'A' };

                    const job = new Job({
                        queueName: 'test',
                        data: { item, deep: wrap(item, 10) },
                    });

                    expect(job.data.item).toEqual({ sku: 'A' });
                    expect(unwrap(job.data.deep, 10)).toBe('[max depth reached]');
                });
            });
        });
    });

    describe('fail()', () => {
        it('sets a job with retries left to RETRYING, and to FAILED on its last attempt', () => {
            const job = new Job({ queueName: 'test', data: {}, retries: 1 });

            job.start();
            job.fail(new Error('boom'));
            expect(job.state).toBe('RETRYING');
            expect(job.isSettled).toBe(false);

            job.start();
            expect(job.attempts).toBe(2);
            job.fail(new Error('boom'));
            expect(job.state).toBe('FAILED');
            expect(job.isSettled).toBe(true);
        });

        it('keeps a job which was cancelled while running CANCELLED when it has retries left', () => {
            const job = new Job({ queueName: 'test', data: {}, retries: 1 });

            job.start();
            job.setProgress(50);
            job.cancel();
            job.fail(new Error('boom'));
            expect(job.state).toBe('CANCELLED');
            expect(job.isSettled).toBe(true);
            expect(job.error).toBe('boom');
            expect(job.progress).toBe(0);

            job.start();
            expect(job.state).toBe('CANCELLED');
            expect(job.attempts).toBe(1);
        });

        it('keeps a job which was cancelled while running CANCELLED on its last attempt', () => {
            const job = new Job({ queueName: 'test', data: {} });

            job.start();
            job.cancel();
            job.fail(new Error('boom'));
            expect(job.state).toBe('CANCELLED');
            expect(job.isSettled).toBe(true);
            expect(job.error).toBe('boom');
        });
    });

    describe('defer()', () => {
        it('keeps earlier failed attempts when a retried job is deferred', () => {
            const job = new Job({
                queueName: 'test',
                data: {},
                retries: 1,
            });

            job.start();
            job.fail(new Error('boom'));
            expect(job.attempts).toBe(1);

            job.start();
            expect(job.attempts).toBe(2);
            job.defer();
            expect(job.attempts).toBe(1);

            job.start();
            job.fail(new Error('boom'));
            expect(job.state).toBe('FAILED');
        });
    });
});
