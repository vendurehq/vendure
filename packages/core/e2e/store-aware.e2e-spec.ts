// this file relies on definitions that are only available at runtime, therefore we use gql here.
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ChangeChannelEvent,
    EntityNotFoundError,
    EventBus,
    ID,
    ListQueryBuilder,
    mergeConfig,
    Product,
    RequestContext,
    RequestContextService,
    Store,
    StoreAssignmentEvent,
    StoreAssignmentService,
    TaxCategory,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    TestBrand,
    TestStoreAwarePlugin,
    TestStoreTicket,
} from './fixtures/test-plugins/store-aware-test-plugin';

const SECOND_CHANNEL_TOKEN = 'store-aware-second';

/**
 * The plugin API for entities scoped to Stores: StoreAware entities, which are assigned to any
 * number of Stores, and Store records, which belong to one.
 */
describe('StoreAware and StoreRecord entities', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TestStoreAwarePlugin],
            customFields: {
                Product: [
                    {
                        name: 'brand',
                        type: 'relation',
                        entity: TestBrand,
                        graphQLType: 'TestBrand',
                        public: false,
                    },
                ],
            },
        }),
    );

    let connection: TransactionalConnection;
    let storeAssignmentService: StoreAssignmentService;
    let defaultCtx: RequestContext;
    let secondCtx: RequestContext;
    let defaultStoreId: ID;
    let secondStoreId: ID;
    let sharedBrand: TestBrand;
    let secondOnlyBrand: TestBrand;
    let events: StoreAssignmentEvent[] = [];
    let channelEvents: Array<ChangeChannelEvent<any>> = [];

    async function inChannel<T>(token: string, fn: () => Promise<T>) {
        adminClient.setChannelToken(token);
        try {
            return await fn();
        } finally {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        const { createChannel } = await adminClient.query(
            gql`
                mutation ($input: CreateChannelInput!) {
                    createChannel(input: $input) {
                        ... on Channel {
                            id
                        }
                    }
                }
            `,
            {
                input: {
                    code: 'store-aware-second',
                    token: SECOND_CHANNEL_TOKEN,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            },
        );
        expect(createChannel.id).toBeDefined();

        connection = server.app.get(TransactionalConnection);
        storeAssignmentService = server.app.get(StoreAssignmentService);
        const requestContextService = server.app.get(RequestContextService);
        defaultCtx = await requestContextService.create({ apiType: 'admin' });
        secondCtx = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: SECOND_CHANNEL_TOKEN,
        });
        defaultStoreId = defaultCtx.storeId;
        secondStoreId = secondCtx.storeId;

        const brands = connection.rawConnection.getRepository(TestBrand);
        sharedBrand = await brands.save(
            new TestBrand({ name: 'shared', stores: [{ id: defaultStoreId }, { id: secondStoreId }] as any }),
        );
        secondOnlyBrand = await brands.save(
            new TestBrand({ name: 'second only', stores: [{ id: secondStoreId }] as any }),
        );
        await connection.rawConnection
            .getRepository(TestStoreTicket)
            .save([
                new TestStoreTicket({ name: 'default ticket', storeId: defaultStoreId }),
                new TestStoreTicket({ name: 'second ticket', storeId: secondStoreId }),
            ]);

        const eventBus = server.app.get(EventBus);
        eventBus.ofType(StoreAssignmentEvent).subscribe(event => events.push(event));
        eventBus.ofType(ChangeChannelEvent).subscribe(event => channelEvents.push(event));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        events = [];
        channelEvents = [];
    });

    // Events are published after the transaction commits, so wait for the event loop to deliver them
    const flushEvents = () => new Promise(resolve => setTimeout(resolve, 50));

    describe('TransactionalConnection', () => {
        it('findOneInStore() finds a StoreAware entity only in the Stores it is assigned to', async () => {
            const inSecond = await connection.findOneInStore(
                secondCtx,
                TestBrand,
                secondOnlyBrand.id,
                secondStoreId,
            );
            const inDefault = await connection.findOneInStore(
                defaultCtx,
                TestBrand,
                secondOnlyBrand.id,
                defaultStoreId,
            );
            expect(inSecond?.name).toBe('second only');
            expect(inDefault).toBeUndefined();
        });

        it('findOneInStore() loads relations in full, not limited to the Store', async () => {
            const brand = await connection.findOneInStore(
                secondCtx,
                TestBrand,
                sharedBrand.id,
                secondStoreId,
                {
                    relations: ['stores'],
                },
            );
            expect(brand?.stores.map(s => s.id).sort()).toEqual([defaultStoreId, secondStoreId].sort());
        });

        it('findInStore() returns the StoreAware entities of the Store', async () => {
            const inDefault = await connection.findInStore(defaultCtx, TestBrand, defaultStoreId);
            const inSecond = await connection.findInStore(secondCtx, TestBrand, secondStoreId, {
                order: { name: 'ASC' },
            });
            expect(inDefault.map(b => b.name)).toEqual(['shared']);
            expect(inSecond.map(b => b.name)).toEqual(['second only', 'shared']);
        });

        it('findOneInStore() and findInStore() limit Store records to their Store', async () => {
            const tickets = await connection.findInStore(secondCtx, TestStoreTicket, secondStoreId);
            expect(tickets.map(t => t.name)).toEqual(['second ticket']);
            const other = await connection.findOneInStore(
                secondCtx,
                TestStoreTicket,
                (await connection.findInStore(defaultCtx, TestStoreTicket, defaultStoreId))[0].id,
                secondStoreId,
            );
            expect(other).toBeUndefined();
        });

        it('findOneInStore() finds a Product through its Store-keyed assignment rows', async () => {
            const product = await connection.findOneInStore(defaultCtx, Product, 1, defaultStoreId);
            const notInSecond = await connection.findOneInStore(secondCtx, Product, 1, secondStoreId);
            expect(product?.id).toBe(1);
            expect(notInSecond).toBeUndefined();
        });

        it('getEntityOrThrow() takes a storeId', async () => {
            await expect(
                connection.getEntityOrThrow(defaultCtx, TestBrand, secondOnlyBrand.id, {
                    storeId: defaultStoreId,
                }),
            ).rejects.toThrow(EntityNotFoundError);
            const brand = await connection.getEntityOrThrow(secondCtx, TestBrand, secondOnlyBrand.id, {
                storeId: secondStoreId,
            });
            expect(brand.name).toBe('second only');
        });

        it('getEntityOrThrow() refuses storeId together with channelId', async () => {
            await expect(
                connection.getEntityOrThrow(defaultCtx, TestBrand, sharedBrand.id, {
                    storeId: defaultStoreId,
                    channelId: defaultStoreId,
                }),
            ).rejects.toThrow('only one of owners, channelId and storeId');
        });

        it('findOneInStore() throws for an entity which is not scoped to Stores', async () => {
            await expect(
                connection.findOneInStore(defaultCtx, TaxCategory, 1, defaultStoreId),
            ).rejects.toThrow('TaxCategory is not scoped to Stores');
        });
    });

    describe('ListQueryBuilder', () => {
        it('lists StoreAware entities with the storeId option', async () => {
            const [items, total] = await server.app
                .get(ListQueryBuilder)
                .build(
                    TestBrand,
                    { sort: { name: 'ASC' } as any },
                    { ctx: secondCtx, storeId: secondStoreId },
                )
                .getManyAndCount();
            expect(items.map(b => b.name)).toEqual(['second only', 'shared']);
            expect(total).toBe(2);
        });

        it('lists Store records with the storeId option', async () => {
            const items = await server.app
                .get(ListQueryBuilder)
                .build(TestStoreTicket, {}, { ctx: defaultCtx, storeId: defaultStoreId })
                .getMany();
            expect(items.map(t => t.name)).toEqual(['default ticket']);
        });

        it('lists Products with the storeId option as with channelId', async () => {
            const lqb = server.app.get(ListQueryBuilder);
            const byStore = await lqb
                .build(Product, {}, { ctx: secondCtx, storeId: secondStoreId })
                .getCount();
            const byChannel = await lqb
                .build(Product, {}, { ctx: secondCtx, channelId: secondCtx.channelId })
                .getCount();
            expect(byStore).toBe(byChannel);
        });

        it('refuses storeId for an entity which is not scoped to Stores', () => {
            expect(() =>
                server.app
                    .get(ListQueryBuilder)
                    .build(TaxCategory, {}, { ctx: defaultCtx, storeId: defaultStoreId }),
            ).toThrow();
        });
    });

    describe('StoreAssignmentService', () => {
        it('assignToStores() assigns and publishes a StoreAssignmentEvent with the new Stores', async () => {
            await storeAssignmentService.assignToStores(defaultCtx, TestBrand, secondOnlyBrand.id, [
                defaultStoreId,
                secondStoreId,
            ]);
            await flushEvents();
            expect(
                await connection.findOneInStore(defaultCtx, TestBrand, secondOnlyBrand.id, defaultStoreId),
            ).toBeDefined();
            expect(events).toHaveLength(1);
            expect(events[0].type).toBe('assigned');
            expect(events[0].entityType).toBe(TestBrand);
            expect(events[0].entity.id).toBe(secondOnlyBrand.id);
            expect(events[0].storeIds).toEqual([defaultStoreId]);
        });

        it('assignToStores() publishes nothing when nothing changes', async () => {
            await storeAssignmentService.assignToStores(defaultCtx, TestBrand, secondOnlyBrand.id, [
                defaultStoreId,
            ]);
            await flushEvents();
            expect(events).toHaveLength(0);
        });

        it('assignToStores() throws for an unknown Store, and writes nothing', async () => {
            const brand = await connection.rawConnection
                .getRepository(TestBrand)
                .save(new TestBrand({ name: 'unassigned', stores: [] }));
            await expect(
                storeAssignmentService.assignToStores(defaultCtx, TestBrand, brand.id, [
                    defaultStoreId,
                    9999,
                ]),
            ).rejects.toThrow(EntityNotFoundError);
            expect(
                await connection.findOneInStore(defaultCtx, TestBrand, brand.id, defaultStoreId),
            ).toBeUndefined();
        });

        it('removeFromStores() removes and publishes a StoreAssignmentEvent with the removed Stores', async () => {
            const result = await storeAssignmentService.removeFromStores(
                defaultCtx,
                TestBrand,
                secondOnlyBrand.id,
                [defaultStoreId, 9999],
            );
            await flushEvents();
            expect(result?.id).toBe(secondOnlyBrand.id);
            expect(
                await connection.findOneInStore(defaultCtx, TestBrand, secondOnlyBrand.id, defaultStoreId),
            ).toBeUndefined();
            expect(events.map(e => [e.type, e.storeIds])).toEqual([['removed', [defaultStoreId]]]);
        });

        it('removeFromStores() returns undefined when the entity is in none of the Stores', async () => {
            const result = await storeAssignmentService.removeFromStores(
                defaultCtx,
                TestBrand,
                secondOnlyBrand.id,
                [defaultStoreId],
            );
            await flushEvents();
            expect(result).toBeUndefined();
            expect(events).toHaveLength(0);
        });

        it('assignToStore() adds the Store of the context to a new entity', async () => {
            const brand = storeAssignmentService.assignToStore(secondCtx, new TestBrand({ name: 'new' }));
            const saved = await connection.rawConnection.getRepository(TestBrand).save(brand);
            expect(
                await connection.findOneInStore(secondCtx, TestBrand, saved.id, secondStoreId),
            ).toBeDefined();
            expect(
                await connection.findOneInStore(defaultCtx, TestBrand, saved.id, defaultStoreId),
            ).toBeUndefined();
        });

        it('throws for a Store record, which is not assigned', async () => {
            await expect(
                storeAssignmentService.assignToStores(defaultCtx, TestStoreTicket, 1, [secondStoreId]),
            ).rejects.toThrow('belongs to one Store');
        });

        it('assigns a Product through ChannelService, which publishes both events', async () => {
            await storeAssignmentService.assignToStores(defaultCtx, Product, 1, [secondStoreId]);
            await flushEvents();
            expect(await connection.findOneInStore(secondCtx, Product, 1, secondStoreId)).toBeDefined();
            expect(events.map(e => [e.type, e.entityType, e.storeIds])).toEqual([
                ['assigned', Product, [secondStoreId]],
            ]);
            expect(channelEvents).toHaveLength(1);

            await storeAssignmentService.removeFromStores(defaultCtx, Product, 1, [secondStoreId]);
            await flushEvents();
            expect(events.map(e => e.type)).toEqual(['assigned', 'removed']);
        });
    });

    describe('relation custom fields to a StoreAware entity', () => {
        const updateBrand = (brandId: ID) =>
            adminClient.query(
                gql`
                    mutation ($input: UpdateProductInput!) {
                        updateProduct(input: $input) {
                            id
                            customFields {
                                brand {
                                    id
                                    name
                                }
                            }
                        }
                    }
                `,
                { input: { id: 'T_1', customFields: { brandId } } },
            );
        const readBrand = async () => {
            const { product } = await adminClient.query(gql`
                query {
                    product(id: "T_1") {
                        customFields {
                            brand {
                                id
                                name
                            }
                        }
                    }
                }
            `);
            return product.customFields.brand;
        };

        beforeAll(async () => {
            // The Product is also in the second Store for these cases
            await storeAssignmentService.assignToStores(defaultCtx, Product, 1, [secondStoreId]);
            // `secondOnlyBrand` was removed from the default Store above
        });

        it('rejects a brand which is not in the active Store', async () => {
            const brand = await connection.rawConnection
                .getRepository(TestBrand)
                .save(new TestBrand({ name: 'default only', stores: [{ id: defaultStoreId }] as any }));
            await expect(inChannel(SECOND_CHANNEL_TOKEN, () => updateBrand(`T_${brand.id}`))).rejects.toThrow(
                /No TestBrand with the id/,
            );
        });

        it('accepts a brand in the active Store, and reads it there', async () => {
            const result = await inChannel(SECOND_CHANNEL_TOKEN, () =>
                updateBrand(`T_${secondOnlyBrand.id}`),
            );
            expect(result.updateProduct.customFields.brand.name).toBe('second only');
            expect(await inChannel(SECOND_CHANNEL_TOKEN, readBrand)).toEqual({
                id: `T_${secondOnlyBrand.id}`,
                name: 'second only',
            });
        });

        it('a global admin context reads the brand of any Store', async () => {
            // The default Channel stands for the global scope, and the brand is not in its Store
            expect(await readBrand()).toEqual({ id: `T_${secondOnlyBrand.id}`, name: 'second only' });
        });
    });

    describe('StoreRecordColumn', () => {
        it('stops a Store with records from being deleted', async () => {
            const { createChannel } = await adminClient.query(
                gql`
                    mutation ($input: CreateChannelInput!) {
                        createChannel(input: $input) {
                            ... on Channel {
                                id
                            }
                        }
                    }
                `,
                {
                    input: {
                        code: 'store-aware-third',
                        token: 'store-aware-third',
                        defaultLanguageCode: LanguageCode.en,
                        defaultCurrencyCode: CurrencyCode.USD,
                        pricesIncludeTax: true,
                        defaultShippingZoneId: 'T_1',
                        defaultTaxZoneId: 'T_1',
                    },
                },
            );
            const thirdStoreId = Number(createChannel.id.replace('T_', ''));
            const tickets = connection.rawConnection.getRepository(TestStoreTicket);
            const ticket = await tickets.save(
                new TestStoreTicket({ name: 'third ticket', storeId: thirdStoreId }),
            );
            const deleteChannel = () =>
                adminClient.query(
                    gql`
                        mutation ($id: ID!) {
                            deleteChannel(id: $id) {
                                result
                            }
                        }
                    `,
                    { id: createChannel.id },
                );

            await expect(deleteChannel()).rejects.toThrow();
            expect(
                await connection.rawConnection.getRepository(Store).findOneBy({ id: thirdStoreId }),
            ).not.toBeNull();

            await tickets.delete(ticket.id);
            const { deleteChannel: result } = await deleteChannel();
            expect(result.result).toBe('DELETED');
        });
    });
});
