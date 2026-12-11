import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Customer,
    CustomerGroup,
    CustomerPoolEvent,
    CustomerStore,
    EventBus,
    Order,
    PriceList,
    PriceListTarget,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { writeStoreMirror } from '@vendure/core/dist/service/helpers/store-mirror/store-mirror';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    createCustomerDocument,
    setOrderCustomerDocument,
    updateChannelDocument,
} from './graphql/shared-definitions';

const getPoolsDocument = graphql(`
    query GetCustomerPools($options: CustomerPoolListOptions) {
        customerPools(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

const getPoolDocument = graphql(`
    query GetCustomerPool($id: ID!) {
        customerPool(id: $id) {
            id
            code
        }
    }
`);

const createPoolDocument = graphql(`
    mutation CreateCustomerPool($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
            code
        }
    }
`);

const updatePoolDocument = graphql(`
    mutation UpdateCustomerPool($input: UpdateCustomerPoolInput!) {
        updateCustomerPool(input: $input) {
            id
            code
        }
    }
`);

const deletePoolDocument = graphql(`
    mutation DeleteCustomerPool($id: ID!) {
        deleteCustomerPool(id: $id) {
            result
            message
        }
    }
`);

const createDraftOrderDocument = graphql(`
    mutation CustomerPoolDraftOrder {
        createDraftOrder {
            id
        }
    }
`);

const createCustomerGroupDocument = graphql(`
    mutation CreatePoolCustomerGroup($input: CreateCustomerGroupInput!) {
        createCustomerGroup(input: $input) {
            id
        }
    }
`);

const forbidden = 'You are not currently authorized to perform this action';
const heldMessage =
    'The CustomerPool cannot be deleted while it holds Customers, CustomerGroups or other accounts (1)';

function decodeId(id: string): number {
    return Number(id.replace('T_', ''));
}

describe('CustomerPool Admin API', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const events: CustomerPoolEvent[] = [];
    let defaultPoolId: string;
    let poolId: string;
    let pooledChannelId: string;
    let customerChannelId: string;
    let orderChannelId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        server.app
            .get(EventBus)
            .ofType(CustomerPoolEvent)
            .subscribe(event => events.push(event));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    function channelInput(code: string, customerPoolId?: string) {
        return {
            code,
            token: code,
            defaultLanguageCode: LanguageCode.en,
            defaultCurrencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
            customerPoolId,
        };
    }

    async function addStore(code: string, customerPoolId?: string): Promise<string> {
        const { defaultCurrencyCode, ...input } = channelInput(code, customerPoolId);
        const { storeId } = await createStore(adminClient, { ...input, currencyCode: defaultCurrencyCode });
        return storeId;
    }

    /** The code of the pool of the Store which mirrors the Channel. */
    async function storePoolCode(channelId: string): Promise<string> {
        const store = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Store)
            .findOneOrFail({ where: { id: decodeId(channelId) }, relations: { pool: true } });
        return store.pool.code;
    }

    async function inChannel<T>(token: string, work: () => Promise<T>): Promise<T> {
        adminClient.setChannelToken(token);
        try {
            return await work();
        } finally {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    }

    it('lists the default pool', async () => {
        const { customerPools } = await adminClient.query(getPoolsDocument);
        expect(customerPools.items.map(p => p.code)).toEqual(['default']);
        defaultPoolId = customerPools.items[0].id;
    });

    it('creates, reads and updates a pool, publishing events', async () => {
        const { createCustomerPool } = await adminClient.query(createPoolDocument, {
            input: { code: 'retail' },
        });
        poolId = createCustomerPool.id;
        const { updateCustomerPool } = await adminClient.query(updatePoolDocument, {
            input: { id: poolId, code: 'wholesale' },
        });
        expect(updateCustomerPool.code).toBe('wholesale');
        const { customerPool } = await adminClient.query(getPoolDocument, { id: poolId });
        expect(customerPool?.code).toBe('wholesale');
        const { customerPools } = await adminClient.query(getPoolsDocument, {
            options: { filter: { code: { eq: 'wholesale' } } },
        });
        expect(customerPools.totalItems).toBe(1);
        await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(['created', 'updated']));
    });

    it('refuses a duplicate or blank code', async () => {
        await expect(adminClient.query(createPoolDocument, { input: { code: 'wholesale' } })).rejects.toThrow(
            'A CustomerPool with the code "wholesale" already exists',
        );
        await expect(
            adminClient.query(updatePoolDocument, { input: { id: poolId, code: 'default' } }),
        ).rejects.toThrow('A CustomerPool with the code "default" already exists');
        await expect(adminClient.query(createPoolDocument, { input: { code: '  ' } })).rejects.toThrow(
            'The code of a CustomerPool cannot be blank',
        );
    });

    it('trims codes, and compares them regardless of case', async () => {
        await expect(
            adminClient.query(createPoolDocument, { input: { code: ' Wholesale ' } }),
        ).rejects.toThrow('A CustomerPool with the code "Wholesale" already exists');
        const { updateCustomerPool } = await adminClient.query(updatePoolDocument, {
            input: { id: poolId, code: ' Wholesale ' },
        });
        expect(updateCustomerPool.code).toBe('Wholesale');
        await adminClient.query(updatePoolDocument, { input: { id: poolId, code: 'wholesale' } });
    });

    it('does not rename or delete the default pool', async () => {
        await expect(
            adminClient.query(updatePoolDocument, { input: { id: defaultPoolId, code: 'other' } }),
        ).rejects.toThrow('The code of the default CustomerPool cannot be changed');
        const { deleteCustomerPool } = await adminClient.query(deletePoolDocument, { id: defaultPoolId });
        expect(deleteCustomerPool).toEqual({
            result: 'NOT_DELETED',
            message: 'The default CustomerPool cannot be deleted',
        });
    });

    it('puts the Store of a new Channel on the given pool, and keeps it there', async () => {
        pooledChannelId = await addStore('pooled', poolId);
        expect(await storePoolCode(pooledChannelId)).toBe('wholesale');
        const unpooledChannelId = await addStore('unpooled');
        expect(await storePoolCode(unpooledChannelId)).toBe('default');

        // Neither an update of mirrored fields nor a later mirror pass moves the Store
        await adminClient.query(updateChannelDocument, {
            input: { id: pooledChannelId, pricesIncludeTax: false },
        });
        await writeStoreMirror(server.app.get(TransactionalConnection).rawConnection.manager);
        expect(await storePoolCode(pooledChannelId)).toBe('wholesale');
    });

    it('refuses an unknown pool without writing a Store', async () => {
        const stores = server.app.get(TransactionalConnection).rawConnection.getRepository(Store);
        const storeCount = await stores.count();
        const notFound = 'No CustomerPool with the id "999" could be found';
        await expect(addStore('unknown-pool', 'T_999')).rejects.toThrow(notFound);
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: pooledChannelId, customerPoolId: 'T_999' },
            }),
        ).rejects.toThrow(notFound);
        expect(await stores.count()).toBe(storeCount);
        expect(await storePoolCode(pooledChannelId)).toBe('wholesale');
    });

    it('does not delete a pool which a Store uses', async () => {
        const { deleteCustomerPool } = await adminClient.query(deletePoolDocument, { id: poolId });
        expect(deleteCustomerPool).toEqual({
            result: 'NOT_DELETED',
            message: 'The CustomerPool cannot be deleted because it is used by the Stores: pooled',
        });
    });

    it('is only available in a global context', async () => {
        await inChannel('pooled', async () => {
            await expect(adminClient.query(getPoolsDocument)).rejects.toThrow(forbidden);
            await expect(adminClient.query(getPoolDocument, { id: poolId })).rejects.toThrow(forbidden);
            await expect(adminClient.query(createPoolDocument, { input: { code: 'x' } })).rejects.toThrow(
                forbidden,
            );
            await expect(
                adminClient.query(updatePoolDocument, { input: { id: poolId, code: 'x' } }),
            ).rejects.toThrow(forbidden);
            await expect(adminClient.query(deletePoolDocument, { id: poolId })).rejects.toThrow(forbidden);
            await expect(addStore('refused', poolId)).rejects.toThrow(forbidden);
            await expect(
                adminClient.query(updateChannelDocument, {
                    input: { id: pooledChannelId, customerPoolId: defaultPoolId },
                }),
            ).rejects.toThrow(forbidden);
        });
        expect(await storePoolCode(pooledChannelId)).toBe('wholesale');
    });

    it('moves the Store of a Channel without Customers or Orders to another pool', async () => {
        await adminClient.query(updateChannelDocument, {
            input: { id: pooledChannelId, customerPoolId: defaultPoolId },
        });
        expect(await storePoolCode(pooledChannelId)).toBe('default');
        await adminClient.query(updateChannelDocument, {
            input: { id: pooledChannelId, customerPoolId: poolId },
        });
        expect(await storePoolCode(pooledChannelId)).toBe('wholesale');
    });

    it('refuses a pool change once the Store has a Customer', async () => {
        customerChannelId = await addStore('with-customer');
        await inChannel('with-customer', () =>
            adminClient.query(createCustomerDocument, {
                input: { firstName: 'Pat', lastName: 'Pool', emailAddress: 'pat@example.com' },
            }),
        );
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: customerChannelId, customerPoolId: poolId },
            }),
        ).rejects.toThrow('the Store has 1 Customer and 0 Orders');
        // Naming the pool the Store is already on is not a change
        await adminClient.query(updateChannelDocument, {
            input: { id: customerChannelId, customerPoolId: defaultPoolId },
        });
        expect(await storePoolCode(customerChannelId)).toBe('default');
    });

    it('refuses a pool change once the Store has an Order', async () => {
        orderChannelId = await addStore('with-order');
        await inChannel('with-order', () => adminClient.query(createDraftOrderDocument));
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: orderChannelId, customerPoolId: poolId },
            }),
        ).rejects.toThrow('the Store has 0 Customers and 1 Order');
    });

    // An Order which belongs to the Store by its storeId alone, such as one whose Channel rows are gone
    it('refuses a pool change once the Store has an Order outside its Channel', async () => {
        const storeId = await addStore('with-store-order');
        const { createDraftOrder } = await inChannel('with-store-order', () =>
            adminClient.query(createDraftOrderDocument),
        );
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .relation(Order, 'channels')
            .of(decodeId(createDraftOrder.id))
            .remove(decodeId(storeId));
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: storeId, customerPoolId: poolId },
            }),
        ).rejects.toThrow('the Store has 0 Customers and 1 Order');
    });

    it('refuses a pool change once a PriceList of the Store targets accounts of its pool', async () => {
        const storeId = await addStore('with-price-list');
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        const priceList = await rawConnection.getRepository(PriceList).save(
            new PriceList({
                name: 'Members',
                code: 'members',
                currencyCode: CurrencyCode.USD,
                ownerStoreId: decodeId(storeId),
            }),
        );
        await rawConnection
            .getRepository(PriceListTarget)
            .save(new PriceListTarget({ priceListId: priceList.id, type: 'customerGroup', targetId: '1' }));
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: storeId, customerPoolId: poolId },
            }),
        ).rejects.toThrow(
            'the Store still references accounts of its current CustomerPool in: price_list_target',
        );
    });

    it('counts a soft-deleted Customer for a pool change', async () => {
        const { createCustomer } = await inChannel('with-customer', () =>
            adminClient.query(createCustomerDocument, {
                input: { firstName: 'Sam', lastName: 'Soft', emailAddress: 'sam@example.com' },
            }),
        );
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        const links = await rawConnection.getRepository(CustomerStore).find({
            where: { storeId: decodeId(customerChannelId) },
        });
        const inStore = links.map(link => String(link.customerId));
        expect(inStore).toContain(String(decodeId((createCustomer as { id: string }).id)));
        await rawConnection.getRepository(Customer).update(inStore, { deletedAt: new Date() });
        await expect(
            adminClient.query(updateChannelDocument, {
                input: { id: customerChannelId, customerPoolId: poolId },
            }),
        ).rejects.toThrow('the Store has 2 Customers and 0 Orders');
    });

    it('does not delete a pool which holds only a soft-deleted Customer', async () => {
        const { createCustomerPool } = await adminClient.query(createPoolDocument, {
            input: { code: 'held-customer' },
        });
        const customers = server.app.get(TransactionalConnection).rawConnection.getRepository(Customer);
        const customer = await customers.save(
            new Customer({
                firstName: 'Del',
                lastName: 'Eted',
                emailAddress: 'deleted@example.com',
                poolId: decodeId(createCustomerPool.id),
                deletedAt: new Date(),
            }),
        );
        const { deleteCustomerPool } = await adminClient.query(deletePoolDocument, {
            id: createCustomerPool.id,
        });
        expect(deleteCustomerPool).toEqual({ result: 'NOT_DELETED', message: heldMessage });

        await customers.delete(customer.id);
        const { deleteCustomerPool: afterwards } = await adminClient.query(deletePoolDocument, {
            id: createCustomerPool.id,
        });
        expect(afterwards.result).toBe('DELETED');
    });

    it('does not delete a pool which holds only a CustomerGroup', async () => {
        const { createCustomerPool } = await adminClient.query(createPoolDocument, {
            input: { code: 'held-group' },
        });
        const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'Pool group', poolId: createCustomerPool.id },
        });
        const { deleteCustomerPool } = await adminClient.query(deletePoolDocument, {
            id: createCustomerPool.id,
        });
        expect(deleteCustomerPool).toEqual({ result: 'NOT_DELETED', message: heldMessage });

        const groups = server.app.get(TransactionalConnection).rawConnection.getRepository(CustomerGroup);
        await groups.delete(decodeId(createCustomerGroup.id));
        const { deleteCustomerPool: afterwards } = await adminClient.query(deletePoolDocument, {
            id: createCustomerPool.id,
        });
        expect(afterwards.result).toBe('DELETED');
    });

    it('deletes a pool which no Store uses', async () => {
        const { createCustomerPool } = await adminClient.query(createPoolDocument, {
            input: { code: 'unused' },
        });
        const { deleteCustomerPool } = await adminClient.query(deletePoolDocument, {
            id: createCustomerPool.id,
        });
        expect(deleteCustomerPool.result).toBe('DELETED');
        await vi.waitFor(() =>
            expect(events.filter(e => e.entity.code === 'unused').map(e => e.type)).toEqual([
                'created',
                'deleted',
            ]),
        );
        const { customerPool } = await adminClient.query(getPoolDocument, { id: createCustomerPool.id });
        expect(customerPool).toBeNull();
    });

    // The order is in its Store's Channel and in the default Channel, whose Store is in another pool
    it("sets an order's Customer from the pool of the order's own Store", async () => {
        const { createCustomerPool } = await adminClient.query(createPoolDocument, {
            input: { code: 'orders' },
        });
        // A Store in another pool, created first, so that its Channel has the lower id
        const decoyStoreId = await addStore('decoy-store');
        await addStore('orders-store', createCustomerPool.id);
        const { createCustomer } = await inChannel('orders-store', () =>
            adminClient.query(createCustomerDocument, {
                input: { firstName: 'Ord', lastName: 'Er', emailAddress: 'order@example.com' },
            }),
        );
        const { createDraftOrder } = await inChannel('orders-store', () =>
            adminClient.query(createDraftOrderDocument),
        );

        const { setOrderCustomer } = await inChannel('orders-store', () =>
            adminClient.query(setOrderCustomerDocument, {
                input: { orderId: createDraftOrder.id, customerId: (createCustomer as { id: string }).id },
            }),
        );
        expect(setOrderCustomer?.customer?.id).toBe((createCustomer as { id: string }).id);

        // A Customer of the default pool is refused
        await expect(
            adminClient.query(setOrderCustomerDocument, {
                input: { orderId: createDraftOrder.id, customerId: 'T_1' },
            }),
        ).rejects.toThrow('is not in the customer pool of the Store');

        // The Order's Store decides, not its Channels: a Channel of a Store in another pool,
        // with a lower id, does not
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .insert()
            .into('order_channels_channel')
            .values({ orderId: decodeId(createDraftOrder.id), channelId: decodeId(decoyStoreId) })
            .execute();
        const { createCustomer: other } = await inChannel('orders-store', () =>
            adminClient.query(createCustomerDocument, {
                input: { firstName: 'Ot', lastName: 'Her', emailAddress: 'order-other@example.com' },
            }),
        );
        const { setOrderCustomer: changed } = await inChannel('orders-store', () =>
            adminClient.query(setOrderCustomerDocument, {
                input: { orderId: createDraftOrder.id, customerId: (other as { id: string }).id },
            }),
        );
        expect(changed?.customer?.id).toBe((other as { id: string }).id);

        // An order without a Store is checked against the default Channel's Store, whose pool
        // the Customer is not in
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .update('order')
            .set({ storeId: null })
            .where('id = :id', { id: decodeId(createDraftOrder.id) })
            .execute();
        await expect(
            adminClient.query(setOrderCustomerDocument, {
                input: { orderId: createDraftOrder.id, customerId: (createCustomer as { id: string }).id },
            }),
        ).rejects.toThrow('is not in the customer pool of the Store');
    });
});
