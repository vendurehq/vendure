// this file relies on definitions that are only available at runtime, therefore we use gql here.
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Asset,
    AssetService,
    Customer,
    EntityNotFoundError,
    EventBus,
    ID,
    ListQueryBuilder,
    mergeConfig,
    Product,
    RequestContext,
    RequestContextService,
    StockLocation,
    Store,
    StoreAssignmentEvent,
    StoreAssignmentService,
    TaxCategory,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
    TestBrand,
    TestStoreAwarePlugin,
    TestStoreTicket,
} from './fixtures/test-plugins/store-aware-test-plugin';
import { listProductsInStores } from './utils/store-catalog-listing';

const SECOND_STORE_TOKEN = 'store-aware-second';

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

    async function inStore<T>(token: string, fn: () => Promise<T>) {
        adminClient.setSalesChannelToken(token);
        try {
            return await fn();
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        const secondStore = await createStore(adminClient, {
            code: 'store-aware-second',
            token: SECOND_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        expect(secondStore.storeId).toBeDefined();

        connection = server.app.get(TransactionalConnection);
        storeAssignmentService = server.app.get(StoreAssignmentService);
        const requestContextService = server.app.get(RequestContextService);
        defaultCtx = await requestContextService.create({
            apiType: 'admin',
            salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
        });
        secondCtx = await requestContextService.create({
            apiType: 'admin',
            salesChannelToken: SECOND_STORE_TOKEN,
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
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        events = [];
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

        it('getEntityOrThrow() refuses storeId together with owners', async () => {
            await expect(
                connection.getEntityOrThrow(defaultCtx, TestBrand, sharedBrand.id, {
                    storeId: defaultStoreId,
                    owners: [{ kind: 'store', storeId: defaultStoreId }],
                }),
            ).rejects.toThrow('only one of owners and storeId');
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

        it('lists Products with the storeId option', async () => {
            const lqb = server.app.get(ListQueryBuilder);
            const byStore = await lqb
                .build(Product, {}, { ctx: defaultCtx, storeId: defaultStoreId })
                .getCount();
            const inSecond = await lqb
                .build(Product, {}, { ctx: secondCtx, storeId: secondStoreId })
                .getCount();
            // The fixture has one Product, in the default Store
            expect(byStore).toBe(1);
            expect(inSecond).toBe(0);
        });

        it('refuses storeId for an entity which is not scoped to Stores', () => {
            expect(() =>
                server.app
                    .get(ListQueryBuilder)
                    .build(TaxCategory, {}, { ctx: defaultCtx, storeId: defaultStoreId }),
            ).toThrow('TaxCategory is not scoped to Stores, so it cannot be listed with storeId');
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

        it('removeFromStores() throws an EntityNotFoundError for an unknown entity', async () => {
            await expect(
                storeAssignmentService.removeFromStores(defaultCtx, TestBrand, 9999, [defaultStoreId]),
            ).rejects.toThrow(EntityNotFoundError);
            await flushEvents();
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

        // One service assigns every entity: an entity with a Store assignment entity, such as a
        // StockLocation, is assigned by its rows, and publishes the same event
        it('assigns and removes an entity with a Store assignment entity by its rows', async () => {
            const location = await connection.rawConnection
                .getRepository(StockLocation)
                .save(new StockLocation({ name: 'rows location', description: '' }));
            await storeAssignmentService.assignToStores(defaultCtx, StockLocation, location.id, [
                secondStoreId,
            ]);
            expect(
                await storeAssignmentService.getScopeIdsOfRows(defaultCtx, StockLocation, location.id),
            ).toEqual([secondStoreId]);
            await storeAssignmentService.removeFromStores(defaultCtx, StockLocation, location.id, [
                secondStoreId,
            ]);
            await flushEvents();
            expect(
                await storeAssignmentService.getScopeIdsOfRows(defaultCtx, StockLocation, location.id),
            ).toEqual([]);
            expect(events.map(e => [e.entityType, e.type, e.storeIds])).toEqual([
                [StockLocation, 'assigned', [secondStoreId]],
                [StockLocation, 'removed', [secondStoreId]],
            ]);
        });

        // The rows path checks the Store ids as the StoreAware path does
        it('assigns rows once for a repeated Store id, and writes nothing for an unknown Store', async () => {
            const location = await connection.rawConnection
                .getRepository(StockLocation)
                .save(new StockLocation({ name: 'checked location', description: '' }));
            await expect(
                storeAssignmentService.assignToStores(defaultCtx, StockLocation, location.id, [
                    secondStoreId,
                    9999,
                ]),
            ).rejects.toThrow(EntityNotFoundError);
            expect(
                await storeAssignmentService.getScopeIdsOfRows(defaultCtx, StockLocation, location.id),
            ).toEqual([]);
            await storeAssignmentService.assignToStores(defaultCtx, StockLocation, location.id, [
                secondStoreId,
                secondStoreId,
            ]);
            await flushEvents();
            expect(
                await storeAssignmentService.getScopeIdsOfRows(defaultCtx, StockLocation, location.id),
            ).toEqual([secondStoreId]);
            expect(events.map(e => [e.type, e.storeIds])).toEqual([['assigned', [secondStoreId]]]);
        });

        it('removeFromStores() throws an EntityNotFoundError for an unknown entity with rows', async () => {
            await expect(
                storeAssignmentService.removeFromStores(defaultCtx, StockLocation, 9999, [secondStoreId]),
            ).rejects.toThrow(EntityNotFoundError);
        });

        // Listing a Product also assigns its variants and checks its slug, which a row alone does not
        it('throws for a Product, which is listed in a Store rather than assigned', async () => {
            await expect(
                storeAssignmentService.assignToStores(defaultCtx, Product, 1, [secondStoreId]),
            ).rejects.toThrow(
                "Product is listed in a Store's catalog, not assigned to it: use the StoreListingService",
            );
            await expect(
                storeAssignmentService.removeFromStores(defaultCtx, Product, 1, [defaultStoreId]),
            ).rejects.toThrow("Product is listed in a Store's catalog, not assigned to it");
        });

        it('throws for a Customer, which is linked to Stores rather than assigned', async () => {
            await expect(
                storeAssignmentService.assignToStores(defaultCtx, Customer, 1, [secondStoreId]),
            ).rejects.toThrow('Customer is linked to Stores, not assigned: use the StoreLinkService');
        });

        it('refuses assignment data for a StoreAware entity', async () => {
            await expect(
                storeAssignmentService.assignToStores(
                    defaultCtx,
                    TestBrand,
                    sharedBrand.id,
                    [secondStoreId],
                    {
                        enabled: false,
                    },
                ),
            ).rejects.toThrow('TestBrand is StoreAware, so it has no per-Store data to assign');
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
            await listProductsInStores(adminClient, ['T_1'], [`T_${secondStoreId}`]);
        });

        it('rejects a brand which is not in the active Store', async () => {
            const brand = await connection.rawConnection
                .getRepository(TestBrand)
                .save(new TestBrand({ name: 'default only', stores: [{ id: defaultStoreId }] as any }));
            await expect(inStore(SECOND_STORE_TOKEN, () => updateBrand(`T_${brand.id}`))).rejects.toThrow(
                /No TestBrand with the id/,
            );
        });

        it('accepts a brand in the active Store, and reads it there', async () => {
            const result = await inStore(SECOND_STORE_TOKEN, () => updateBrand(`T_${secondOnlyBrand.id}`));
            expect(result.updateProduct.customFields.brand.name).toBe('second only');
            expect(await inStore(SECOND_STORE_TOKEN, readBrand)).toEqual({
                id: `T_${secondOnlyBrand.id}`,
                name: 'second only',
            });
        });

        it('a global admin context reads the brand of any Store', async () => {
            // A global context reads the brand, which is not in the default Store
            adminClient.setSalesChannelToken(null);
            expect(await readBrand()).toEqual({ id: `T_${secondOnlyBrand.id}`, name: 'second only' });
        });
    });

    describe('reads which follow the Store of the context', () => {
        const duplicateBrand = (brandId: ID) =>
            adminClient.query(
                gql`
                    mutation ($input: DuplicateEntityInput!) {
                        duplicateEntity(input: $input) {
                            ... on DuplicateEntitySuccess {
                                newEntityId
                            }
                            ... on DuplicateEntityError {
                                duplicationError
                            }
                        }
                    }
                `,
                {
                    input: {
                        entityName: 'TestBrand',
                        entityId: `T_${brandId}`,
                        duplicatorInput: { code: 'test-brand-duplicator', arguments: [] },
                    },
                },
            );
        let defaultOnlyBrand: TestBrand;

        beforeAll(async () => {
            const asset = await connection.rawConnection.getRepository(Asset).findOneByOrFail({ id: 1 });
            defaultOnlyBrand = await connection.rawConnection.getRepository(TestBrand).save(
                new TestBrand({
                    name: 'a default only',
                    stores: [{ id: defaultStoreId }] as any,
                    featuredAsset: asset,
                }),
            );
            await connection.rawConnection
                .getRepository(TestBrand)
                .update({ id: secondOnlyBrand.id }, { featuredAsset: asset });
        });

        it('the entity duplicator refuses a source which is not in the active Store', async () => {
            const { duplicateEntity } = await inStore(SECOND_STORE_TOKEN, () =>
                duplicateBrand(defaultOnlyBrand.id),
            );
            expect(duplicateEntity.duplicationError).toBe('error.entity-with-id-not-found');
        });

        it('the entity duplicator copies a source in the active Store', async () => {
            const { duplicateEntity } = await inStore(SECOND_STORE_TOKEN, () =>
                duplicateBrand(secondOnlyBrand.id),
            );
            expect(duplicateEntity.newEntityId).toBeDefined();
            const copyId = String(duplicateEntity.newEntityId).replace('T_', '');
            const copy = await connection.findOneInStore(secondCtx, TestBrand, copyId, secondStoreId);
            expect(copy?.name).toBe('second only (copy)');
            expect(
                await connection.findOneInStore(defaultCtx, TestBrand, copyId, defaultStoreId),
            ).toBeUndefined();
        });

        it('getFeaturedAsset() reads the entity in the active Store only', async () => {
            const assetService = server.app.get(AssetService);
            expect(await assetService.getFeaturedAsset(secondCtx, defaultOnlyBrand)).toBeUndefined();
            expect((await assetService.getFeaturedAsset(defaultCtx, defaultOnlyBrand))?.id).toBe(1);
            const shopCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN });
            // The default SalesChannel's shop is the default Store's, so it does not see the second Store's
            expect(await assetService.getFeaturedAsset(shopCtx, secondOnlyBrand)).toBeUndefined();
        });

        it('getFeaturedAsset() reads the entity of any Store in a global admin context', async () => {
            // The brand is not in the default Store, and the global context has no Store
            const globalCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', isGlobal: true });
            const asset = await server.app.get(AssetService).getFeaturedAsset(globalCtx, secondOnlyBrand);
            expect(asset?.id).toBe(1);
        });

        it('a plugin resolver lists the brands of the active Store', async () => {
            const { testBrandsInStore } = await inStore(SECOND_STORE_TOKEN, () =>
                adminClient.query(gql`
                    query {
                        testBrandsInStore {
                            name
                        }
                    }
                `),
            );
            expect(testBrandsInStore.map((b: { name: string }) => b.name).sort()).toEqual([
                // Saved in the second Store by the assignToStore() test
                'new',
                'second only',
                'second only (copy)',
                'shared',
            ]);
        });
    });

    describe('StoreRecordColumns', () => {
        it('stops a Store with records from being deleted', async () => {
            const { storeId: thirdStoreGqlId } = await createStore(adminClient, {
                code: 'store-aware-third',
                token: 'store-aware-third',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            const thirdStoreId = Number(thirdStoreGqlId.replace('T_', ''));
            const tickets = connection.rawConnection.getRepository(TestStoreTicket);
            const ticket = await tickets.save(
                new TestStoreTicket({ name: 'third ticket', storeId: thirdStoreId }),
            );
            const deleteStore = () =>
                adminClient.query(
                    gql`
                        mutation ($id: ID!) {
                            deleteStore(id: $id) {
                                result
                                message
                            }
                        }
                    `,
                    { id: thirdStoreGqlId },
                );

            const { deleteStore: refused } = await deleteStore();
            expect(refused).toEqual({
                result: 'NOT_DELETED',
                message: `The Store cannot be deleted because its Store still has records in ${
                    connection.rawConnection.getMetadata(TestStoreTicket).tableName
                }`,
            });
            expect(
                await connection.rawConnection.getRepository(Store).findOneBy({ id: thirdStoreId }),
            ).not.toBeNull();

            await tickets.delete(ticket.id);
            const { deleteStore: result } = await deleteStore();
            expect(result.result).toBe('DELETED');
        });
    });
});
