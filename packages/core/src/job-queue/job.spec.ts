import { describe, expect, it } from 'vitest';

import { Job } from './job';

describe('Job class', () => {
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

    describe('fail()', () => {
        it('does not retry a job that was cancelled while running', () => {
            const job = new Job({
                queueName: 'test',
                data: {},
                retries: 1,
            });

            job.start();
            job.cancel();
            job.fail(new Error('boom'));
            expect(job.state).toBe('CANCELLED');
            expect(job.settledAt).toBeDefined();

            job.start();
            expect(job.state).toBe('CANCELLED');
        });
    });
});
