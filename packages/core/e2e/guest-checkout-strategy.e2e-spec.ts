import { CreateCustomerInput, SetCustomerForOrderResult } from '@vendure/common/lib/generated-shop-types';
import {
    ChannelService,
    Customer,
    CustomerService,
    ErrorResultUnion,
    GuestCheckoutError,
    GuestCheckoutStrategy,
    Injector,
    Order,
    OrderService,
    Product,
    RequestContext,
    SettingsStoreEntry,
    SettingsStoreService,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    ErrorResultGuard,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { IsNull } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { AlreadyLoggedInError } from '../src/common/error/generated-graphql-shop-errors';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { ResultOf } from './graphql/graphql-admin';
import { FragmentOf } from './graphql/graphql-shop';
import { getCustomerListDocument } from './graphql/shared-definitions';
import {
    activeOrderCustomerDocument,
    addItemToOrderDocument,
    getActiveOrderCustomerUserDocument,
    setCustomerDocument,
} from './graphql/shop-definitions';
import { proceedToArrangingPayment } from './utils/test-order-utils';

class TestGuestCheckoutStrategy implements GuestCheckoutStrategy {
    static allowGuestCheckout = true;
    static allowGuestCheckoutForRegisteredCustomers = true;
    static createNewCustomerOnEmailAddressConflict = false;

    private customerService: CustomerService;
    private connection: TransactionalConnection;
    private channelService: ChannelService;

    init(injector: Injector) {
        this.customerService = injector.get(CustomerService);
        this.connection = injector.get(TransactionalConnection);
        this.channelService = injector.get(ChannelService);
    }

    async setCustomerForOrder(
        ctx: RequestContext,
        order: Order,
        input: CreateCustomerInput,
    ): Promise<ErrorResultUnion<SetCustomerForOrderResult, Customer>> {
        if (TestGuestCheckoutStrategy.allowGuestCheckout === false) {
            return new GuestCheckoutError({ errorDetail: 'Guest orders are disabled' });
        }
        if (ctx.activeUserId) {
            return new AlreadyLoggedInError();
        }
        if (TestGuestCheckoutStrategy.createNewCustomerOnEmailAddressConflict === true) {
            const existing = await this.connection.getRepository(ctx, Customer).findOne({
                relations: { channels: true },
                where: {
                    emailAddress: input.emailAddress,
                    deletedAt: IsNull(),
                },
            });
            if (existing) {
                const newCustomer = new Customer(input);
                await this.channelService.assignToCurrentChannel(newCustomer, ctx);
                return this.connection.getRepository(ctx, Customer).save(newCustomer);
            }
        }
        const errorOnExistingUser = !TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers;
        const customer = await this.customerService.createOrUpdate(ctx, input, errorOnExistingUser);
        return customer;
    }
}

describe('GuestCheckoutStrategy', () => {
    const config = {
        ...testConfig(),
        customFields: {
            Customer: [
                { name: 'nickname', type: 'string' as const, nullable: true },
                { name: 'segment', type: 'string' as const, nullable: false, defaultValue: 'none' },
                { name: 'tier', type: 'string' as const, nullable: true, readonly: true },
                { name: 'staffNote', type: 'string' as const, nullable: true, public: false },
                { name: 'favorite', type: 'relation' as const, entity: Product, nullable: true },
                { name: 'wishlist', type: 'relation' as const, entity: Product, list: true },
            ],
        },
        orderOptions: {
            guestCheckoutStrategy: new TestGuestCheckoutStrategy(),
        },
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
    };
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    let customers: ResultOf<typeof getCustomerListDocument>['customers']['items'];

    const orderResultGuard: ErrorResultGuard<FragmentOf<typeof activeOrderCustomerDocument>> =
        createErrorResultGuard(input => !!input.lines);

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();
        const result = await adminClient.query(getCustomerListDocument);
        customers = result.customers.items;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('with guest checkout disabled', async () => {
        TestGuestCheckoutStrategy.allowGuestCheckout = false;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: 'guest@test.com',
                firstName: 'Guest',
                lastName: 'User',
            },
        });

        orderResultGuard.assertErrorResult(setCustomerForOrder);
        expect(setCustomerForOrder.errorCode).toBe('GUEST_CHECKOUT_ERROR');
        expect((setCustomerForOrder as any).errorDetail).toBe('Guest orders are disabled');
    });

    it('with guest checkout enabled', async () => {
        TestGuestCheckoutStrategy.allowGuestCheckout = true;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: 'guest@test.com',
                firstName: 'Guest',
                lastName: 'User',
            },
        });

        orderResultGuard.assertSuccess(setCustomerForOrder);
        expect(setCustomerForOrder.customer?.emailAddress).toBe('guest@test.com');
    });

    it('with guest checkout for registered customers disabled', async () => {
        TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = false;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: customers[0].emailAddress,
                firstName: customers[0].firstName,
                lastName: customers[0].lastName,
            },
        });

        orderResultGuard.assertErrorResult(setCustomerForOrder);
        expect(setCustomerForOrder.errorCode).toBe('EMAIL_ADDRESS_CONFLICT_ERROR');
    });

    it('with guest checkout for registered customers enabled', async () => {
        TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = true;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: customers[0].emailAddress,
                firstName: customers[0].firstName,
                lastName: customers[0].lastName,
            },
        });

        orderResultGuard.assertSuccess(setCustomerForOrder);
        expect(setCustomerForOrder.customer?.emailAddress).toBe(customers[0].emailAddress);
        expect(setCustomerForOrder.customer?.id).toBe(customers[0].id);
    });

    it('create new customer on email address conflict', async () => {
        TestGuestCheckoutStrategy.createNewCustomerOnEmailAddressConflict = true;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: customers[0].emailAddress,
                firstName: customers[0].firstName,
                lastName: customers[0].lastName,
            },
        });

        orderResultGuard.assertSuccess(setCustomerForOrder);
        expect(setCustomerForOrder.customer?.emailAddress).toBe(customers[0].emailAddress);
        expect(setCustomerForOrder.customer?.id).not.toBe(customers[0].id);
    });

    // https://github.com/vendurehq/vendure/issues/4026
    it('guest customer with same email as registered customer should not show as verified', async () => {
        TestGuestCheckoutStrategy.createNewCustomerOnEmailAddressConflict = true;

        await shopClient.asAnonymousUser();
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: customers[0].emailAddress,
                firstName: 'Guest',
                lastName: 'Shared Email',
            },
        });

        orderResultGuard.assertSuccess(setCustomerForOrder);
        expect(setCustomerForOrder.customer?.id).not.toBe(customers[0].id);

        const { activeOrder } = await shopClient.query(getActiveOrderCustomerUserDocument);
        expect(activeOrder?.customer?.id).toBe(setCustomerForOrder.customer?.id);
        expect(activeOrder?.customer?.user).toBeNull();
    });

    it('when already logged in', async () => {
        await shopClient.asUserWithCredentials(customers[0].emailAddress, 'test');
        await addItemToOrder(shopClient);

        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: {
                emailAddress: customers[0].emailAddress,
                firstName: customers[0].firstName,
                lastName: customers[0].lastName,
            },
        });

        orderResultGuard.assertErrorResult(setCustomerForOrder);
        expect(setCustomerForOrder.errorCode).toBe('ALREADY_LOGGED_IN_ERROR');
    });

    describe('customer details of a guest checkout', () => {
        const emailAddress = 'returning-guest@test.com';
        const firstDetails = {
            title: 'Dr',
            firstName: 'First',
            lastName: 'Checkout',
            phoneNumber: '111111',
            customFields: { nickname: 'one' },
        };
        const laterDetails = {
            title: 'Prof',
            firstName: 'Later',
            lastName: 'Checkout',
            phoneNumber: '333333',
            customFields: { nickname: 'three' },
        };
        const secondDetails = { firstName: 'Second', lastName: 'Checkout' };
        const secondCustomer = {
            ...secondDetails,
            emailAddress,
            title: null,
            phoneNumber: null,
            customFields: { nickname: null },
        };

        beforeEach(() => {
            TestGuestCheckoutStrategy.allowGuestCheckout = true;
            TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = false;
            TestGuestCheckoutStrategy.createNewCustomerOnEmailAddressConflict = false;
        });

        function createShopClient() {
            const { port, shopApiPath } = config.apiOptions;
            return new SimpleGraphQLClient(config, `http://localhost:${String(port)}/${String(shopApiPath)}`);
        }

        async function startGuestCheckout(input: Record<string, unknown>) {
            const client = createShopClient();
            await client.asAnonymousUser();
            await addItemToOrder(client);
            const { setCustomerForOrder } = await client.query(SET_CUSTOMER_DETAILS, { input });
            return { client, customer: setCustomerForOrder.customer };
        }

        it('setCustomerForOrder returns the details entered in the checkout', async () => {
            const first = await startGuestCheckout({ emailAddress, ...firstDetails });
            expect(first.customer).toEqual({ emailAddress, ...firstDetails });

            const second = await startGuestCheckout({ emailAddress, ...secondDetails });
            expect(second.customer).toEqual(secondCustomer);
        });

        it('activeOrder keeps the details of its own checkout', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...secondDetails });
            await startGuestCheckout({ emailAddress, ...laterDetails });

            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(activeOrder.customer).toEqual(secondCustomer);
        });

        it('orderByCode returns the details of the checkout after payment', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...secondDetails });
            await proceedToArrangingPayment(client);
            const { addPaymentToOrder: paidOrder } = await client.query(ADD_PAYMENT_DETAILS, {
                input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
            });
            expect(paidOrder.customer).toEqual(secondCustomer);
            await startGuestCheckout({ emailAddress, ...laterDetails });

            const { orderByCode } = await client.query(GET_ORDER_BY_CODE_DETAILS, { code: paidOrder.code });
            expect(orderByCode.customer).toEqual(secondCustomer);
        });

        it('a second setCustomerForOrder with the same email address adds to the details', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { setCustomerForOrder: same } = await client.query(SET_CUSTOMER_DETAILS, {
                input: { emailAddress, ...secondDetails },
            });
            expect(same.customer).toEqual({ emailAddress, ...firstDetails, ...secondDetails });

            const { setCustomerForOrder: other } = await client.query(SET_CUSTOMER_DETAILS, {
                input: { emailAddress: 'other-guest@test.com', ...secondDetails },
            });
            expect(other.customer).toEqual({ ...secondCustomer, emailAddress: 'other-guest@test.com' });
        });

        it('returns the id of the customer, the dates of the order and only entered custom fields', async () => {
            const guest = 'custom-fields-guest@test.com';
            const { client } = await startGuestCheckout({ emailAddress: guest, ...firstDetails });
            const { customers: found } = await adminClient.query(GET_CUSTOMER_RECORD, {
                emailAddress: guest,
            });
            const customFields = {
                nickname: 'staff nickname',
                segment: 'staff segment',
                staffNote: 'note',
                favoriteId: 'T_1',
                wishlistIds: ['T_1'],
            };
            await adminClient.query(UPDATE_CUSTOMER, {
                input: { id: found.items[0].id, phoneNumber: '555555', customFields },
            });

            const { activeOrder } = await client.query(gql`
                query {
                    activeOrder {
                        createdAt
                        updatedAt
                        customer {
                            id
                            createdAt
                            updatedAt
                            phoneNumber
                            user {
                                id
                            }
                            addresses {
                                id
                            }
                            orders {
                                totalItems
                            }
                            customFields {
                                nickname
                                segment
                                tier
                                favorite {
                                    id
                                }
                                wishlist {
                                    id
                                }
                            }
                        }
                    }
                }
            `);
            expect(activeOrder.customer).toEqual({
                id: found.items[0].id,
                createdAt: activeOrder.createdAt,
                updatedAt: activeOrder.updatedAt,
                phoneNumber: firstDetails.phoneNumber,
                user: null,
                addresses: [],
                orders: { totalItems: 0 },
                customFields: {
                    nickname: 'one',
                    segment: null,
                    tier: null,
                    favorite: null,
                    wishlist: [],
                },
            });

            const { customers: record } = await adminClient.query(GET_CUSTOMER_RECORD, {
                emailAddress: guest,
            });
            const expectedRecord = {
                id: found.items[0].id,
                firstName: 'First',
                phoneNumber: '555555',
                customFields: {
                    nickname: 'staff nickname',
                    segment: 'staff segment',
                    staffNote: 'note',
                    favorite: { id: 'T_1' },
                    wishlist: [{ id: 'T_1' }],
                },
            };
            expect(record.items).toEqual([
                { ...expectedRecord, orders: { items: [{ customer: expectedRecord }] } },
            ]);
        });

        it('returns only the entered details when the email address has an account', async () => {
            TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = true;
            const account = customers[1];
            await adminClient.query(UPDATE_CUSTOMER, {
                input: { id: account.id, phoneNumber: '444444', customFields: { nickname: 'four' } },
            });

            const { client, customer } = await startGuestCheckout({
                emailAddress: account.emailAddress,
                ...secondDetails,
            });
            expect(customer).toEqual({ ...secondCustomer, emailAddress: account.emailAddress });
            const { activeOrder } = await client.query(getActiveOrderCustomerUserDocument);
            expect(activeOrder?.customer?.user).toBeNull();

            // The signed-in customer still reads the customer record
            await client.asUserWithCredentials(account.emailAddress, 'test');
            const { activeOrder: ownOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(ownOrder.customer.phoneNumber).toBe('444444');
            expect(ownOrder.customer.customFields).toEqual({ nickname: 'four' });
        });

        it('signing in to another account does not keep the guest cart active', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder: guestOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            await client.asUserWithCredentials(customers[0].emailAddress, 'test');

            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(activeOrder?.code).not.toBe(guestOrder.code);
        });

        it('an order without entered details returns empty names', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder: before } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const emptyCustomer = {
                emailAddress,
                title: null,
                firstName: '',
                lastName: '',
                phoneNumber: null,
                customFields: { nickname: null },
            };

            // As for an order from before the details were stored
            await getEntryRepository().delete({ scope: await getStoredOrderId(before.code) });
            const { activeOrder: withoutDetails } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(withoutDetails.customer).toEqual(emptyCustomer);

            await client.query(SET_CUSTOMER_DETAILS, { input: { emailAddress, ...firstDetails } });
            await adminClient.query(
                gql`
                    mutation ($input: SetOrderCustomerInput!) {
                        setOrderCustomer(input: $input) {
                            id
                        }
                    }
                `,
                { input: { orderId: before.id, customerId: customers[0].id } },
            );
            const { activeOrder: reassigned } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(reassigned.code).toBe(before.code);
            expect(reassigned.customer).toEqual({ ...emptyCustomer, emailAddress: '' });
        });

        it('simultaneous and repeated setCustomerForOrder calls store one entry', async () => {
            const client = createShopClient();
            await client.asAnonymousUser();
            await addItemToOrder(client);
            // The customer exists, so that the calls only compete for the entry
            await startGuestCheckout({ emailAddress, ...firstDetails });

            const setCustomer = () =>
                client.query(SET_CUSTOMER_DETAILS, { input: { emailAddress, ...secondDetails } });
            const results = await Promise.all([setCustomer(), setCustomer()]);
            // The same details again, after the first ones are stored
            results.push(await setCustomer());

            expect(results.map(r => r.setCustomerForOrder.customer)).toEqual([
                secondCustomer,
                secondCustomer,
                secondCustomer,
            ]);
            const { code } = results[0].setCustomerForOrder;
            const scope = await getStoredOrderId(code);
            expect(await getEntryRepository().countBy({ scope })).toBe(1);
        });

        it('the settings queries of the Admin API do not return the details', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const scope = await getStoredOrderId(activeOrder.code);
            const { key } = await getEntryRepository().findOneByOrFail({ scope });

            const { settingsStoreFieldDefinitions } = await adminClient.query(gql`
                query {
                    settingsStoreFieldDefinitions {
                        key
                    }
                }
            `);
            expect(settingsStoreFieldDefinitions.map((field: any) => field.key)).not.toContain(key);
            await expect(
                adminClient.query(
                    gql`
                        query ($key: String!) {
                            getSettingsStoreValue(key: $key)
                        }
                    `,
                    { key },
                ),
            ).rejects.toThrow('Settings store field not registered');
            await expect(
                adminClient.query(
                    gql`
                        query ($keys: [String!]!) {
                            getSettingsStoreValues(keys: $keys)
                        }
                    `,
                    { keys: [key] },
                ),
            ).rejects.toThrow('Settings store field not registered');
        });

        it('keeps the details until the order is deleted', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const scope = await getStoredOrderId(activeOrder.code);
            await getEntryRepository().update({ scope }, { updatedAt: new Date('2020-01-01') });

            await server.app.get(SettingsStoreService).cleanupOrphanedEntries();
            expect(await getEntryRepository().countBy({ scope })).toBe(1);

            await server.app.get(OrderService).deleteOrder(RequestContext.empty(), scope);
            expect(await getEntryRepository().countBy({ scope })).toBe(0);
        });

        function getEntryRepository() {
            return server.app.get(TransactionalConnection).rawConnection.getRepository(SettingsStoreEntry);
        }

        async function getStoredOrderId(code: string): Promise<string> {
            const order = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order)
                .findOneByOrFail({ code });
            return String(order.id);
        }
    });
});

const customerDetailsFragment = gql`
    fragment CustomerDetails on Order {
        id
        code
        customer {
            emailAddress
            title
            firstName
            lastName
            phoneNumber
            customFields {
                nickname
            }
        }
    }
`;

const SET_CUSTOMER_DETAILS = gql`
    mutation ($input: CreateCustomerInput!) {
        setCustomerForOrder(input: $input) {
            ...CustomerDetails
        }
    }
    ${customerDetailsFragment}
`;

const GET_ACTIVE_ORDER_DETAILS = gql`
    query {
        activeOrder {
            ...CustomerDetails
        }
    }
    ${customerDetailsFragment}
`;

const ADD_PAYMENT_DETAILS = gql`
    mutation ($input: PaymentInput!) {
        addPaymentToOrder(input: $input) {
            ...CustomerDetails
        }
    }
    ${customerDetailsFragment}
`;

const GET_ORDER_BY_CODE_DETAILS = gql`
    query ($code: String!) {
        orderByCode(code: $code) {
            ...CustomerDetails
        }
    }
    ${customerDetailsFragment}
`;

async function addItemToOrder(shopClient: SimpleGraphQLClient) {
    await shopClient.query(addItemToOrderDocument, {
        productVariantId: 'T_1',
        quantity: 1,
    });
}

const UPDATE_CUSTOMER = gql`
    mutation ($input: UpdateCustomerInput!) {
        updateCustomer(input: $input) {
            ... on Customer {
                id
            }
        }
    }
`;

const customerRecordFragment = gql`
    fragment CustomerRecord on Customer {
        id
        firstName
        phoneNumber
        customFields {
            nickname
            segment
            staffNote
            favorite {
                id
            }
            wishlist {
                id
            }
        }
    }
`;

const GET_CUSTOMER_RECORD = gql`
    query ($emailAddress: String!) {
        customers(options: { filter: { emailAddress: { eq: $emailAddress } } }) {
            items {
                ...CustomerRecord
                orders {
                    items {
                        customer {
                            ...CustomerRecord
                        }
                    }
                }
            }
        }
    }
    ${customerRecordFragment}
`;
