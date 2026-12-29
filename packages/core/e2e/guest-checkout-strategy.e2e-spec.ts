import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CreateCustomerInput, SetCustomerForOrderResult } from '@vendure/common/lib/generated-shop-types';
import {
    Customer,
    CustomerService,
    CustomerStoreLinkService,
    ErrorResultUnion,
    getActivePoolId,
    GuestCheckoutError,
    GuestCheckoutStrategy,
    Injector,
    Order,
    OrderService,
    Product,
    RequestContext,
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

import { AlreadyLoggedInError } from '../src/common/error/generated-graphql-shop-errors';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { ResultOf } from './graphql/graphql-admin';
import { ResultOf as ResultOfShop } from './graphql/graphql-shop';
import { getCustomerListDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveOrderCustomerUserDocument,
    setCustomerDocument,
} from './graphql/shop-definitions';
import { createShopClient } from './utils/clients';
import { proceedToArrangingPayment } from './utils/test-order-utils';

class TestGuestCheckoutStrategy implements GuestCheckoutStrategy {
    static allowGuestCheckout = true;
    static allowGuestCheckoutForRegisteredCustomers = true;
    static createNewCustomerOnEmailAddressConflict = false;

    private customerService: CustomerService;
    private connection: TransactionalConnection;
    private customerStoreLinkService: CustomerStoreLinkService;

    init(injector: Injector) {
        this.customerService = injector.get(CustomerService);
        this.connection = injector.get(TransactionalConnection);
        this.customerStoreLinkService = injector.get(CustomerStoreLinkService);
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
                where: {
                    emailAddress: input.emailAddress,
                    deletedAt: IsNull(),
                },
            });
            if (existing) {
                const newCustomer = new Customer({
                    ...input,
                    poolId: await getActivePoolId(ctx, this.connection),
                });
                const saved = await this.connection.getRepository(ctx, Customer).save(newCustomer);
                await this.customerStoreLinkService.linkToStore(ctx, saved.id);
                return saved;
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
                { name: 'staffNote', type: 'string' as const, nullable: true, public: false },
                { name: 'tier', type: 'string' as const, nullable: true, readonly: true },
                { name: 'storeNote', type: 'string' as const, nullable: true, scope: 'store' as const },
                { name: 'favorite', type: 'relation' as const, entity: Product, nullable: true },
                { name: 'wishlist', type: 'relation' as const, entity: Product, list: true },
            ],
        },
        orderOptions: {
            guestCheckoutStrategy: new TestGuestCheckoutStrategy(),
            // Other signed-in customers can read an order too, for example colleagues in a company
            orderByCodeAccessStrategy: { canAccessOrder: () => true },
        },
        paymentOptions: {
            paymentMethodHandlers: [testSuccessfulPaymentMethod],
        },
    };
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    let customers: ResultOf<typeof getCustomerListDocument>['customers']['items'];

    const orderResultGuard: ErrorResultGuard<
        Exclude<ResultOfShop<typeof setCustomerDocument>['setCustomerForOrder'], { errorCode: unknown }>
    > = createErrorResultGuard(input => !!input.lines);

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
            customerCount: 3,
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
        let firstClient: SimpleGraphQLClient;
        let secondClient: SimpleGraphQLClient;

        beforeEach(() => {
            TestGuestCheckoutStrategy.allowGuestCheckout = true;
            TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = false;
            TestGuestCheckoutStrategy.createNewCustomerOnEmailAddressConflict = false;
        });

        async function startGuestCheckout(input: Record<string, unknown>) {
            const client = createShopClient(config);
            await client.asAnonymousUser();
            await addItemToOrder(client);
            const { setCustomerForOrder } = await client.query(SET_CUSTOMER_DETAILS, { input });
            return { client, customer: setCustomerForOrder.customer };
        }

        it('setCustomerForOrder returns the details entered in the checkout', async () => {
            const first = await startGuestCheckout({ emailAddress, ...firstDetails });
            firstClient = first.client;
            expect(first.customer).toEqual({ emailAddress, ...firstDetails });

            const second = await startGuestCheckout({ emailAddress, ...secondDetails });
            secondClient = second.client;
            expect(second.customer).toEqual(secondCustomer);
        });

        it('activeOrder keeps the details of its own checkout', async () => {
            await startGuestCheckout({ emailAddress, ...laterDetails });

            const { activeOrder: firstOrder } = await firstClient.query(GET_ACTIVE_ORDER_DETAILS);
            expect(firstOrder.customer).toEqual({ emailAddress, ...firstDetails });
            const { activeOrder: secondOrder } = await secondClient.query(GET_ACTIVE_ORDER_DETAILS);
            expect(secondOrder.customer).toEqual(secondCustomer);
        });

        it('a guest cannot read the orders and addresses of the customer', async () => {
            const { activeOrder } = await secondClient.query(gql`
                query {
                    activeOrder {
                        customer {
                            addresses {
                                id
                            }
                            orders {
                                totalItems
                            }
                        }
                    }
                }
            `);
            expect(activeOrder.customer).toEqual({ addresses: [], orders: { totalItems: 0 } });
        });

        it('addPaymentToOrder and orderByCode return the details of the checkout', async () => {
            await proceedToArrangingPayment(secondClient);
            const { addPaymentToOrder: paidOrder } = await secondClient.query(ADD_PAYMENT_DETAILS, {
                input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
            });
            expect(paidOrder.customer).toEqual(secondCustomer);
            await startGuestCheckout({ emailAddress, ...laterDetails });

            const { orderByCode } = await secondClient.query(GET_ORDER_BY_CODE_DETAILS, {
                code: paidOrder.code,
            });
            expect(orderByCode.customer).toEqual(secondCustomer);
        });

        it('all orders of the email address belong to one customer', async () => {
            const sharedEmailAddress = 'two-checkouts@test.com';
            await startGuestCheckout({ emailAddress: sharedEmailAddress, ...firstDetails });
            await startGuestCheckout({ emailAddress: sharedEmailAddress, ...secondDetails });
            const { customers: result } = await adminClient.query(
                gql`
                    query ($emailAddress: String!) {
                        customers(options: { filter: { emailAddress: { eq: $emailAddress } } }) {
                            items {
                                orders {
                                    totalItems
                                }
                            }
                        }
                    }
                `,
                { emailAddress: sharedEmailAddress },
            );
            expect(result.items).toEqual([{ orders: { totalItems: 2 } }]);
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

        it('setGuestCustomerDetails() on an order loaded earlier keeps the newer totals', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const orderRepository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Order);
            const where = { code: activeOrder.code };
            const loadedEarlier = await orderRepository.findOneOrFail({
                where,
                relations: { lines: true, shippingLines: true, surcharges: true },
            });
            await addItemToOrder(client);
            const newer = await orderRepository.findOneByOrFail(where);
            expect(newer.subTotal).toBeGreaterThan(loadedEarlier.subTotal);

            const result = await server.app
                .get(OrderService)
                .setGuestCustomerDetails(RequestContext.empty(), loadedEarlier, {
                    emailAddress,
                    ...secondDetails,
                });

            expect(result.guestCustomerDetails).toMatchObject(secondDetails);
            const stored = await orderRepository.findOneByOrFail(where);
            expect(stored.guestCustomerDetails).toMatchObject(secondDetails);
            expect(stored.subTotal).toBe(newer.subTotal);
        });

        it('returns the id of the customer, the dates of the order and only entered custom fields', async () => {
            const guest = 'custom-fields-guest@test.com';
            const { client } = await startGuestCheckout({ emailAddress: guest, ...firstDetails });
            const { customers: found } = await adminClient.query(GET_CUSTOMER_RECORD, {
                emailAddress: guest,
            });
            const customFields = {
                nickname: 'staff nickname',
                staffNote: 'note',
                storeNote: 'store note',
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
                            customFields {
                                nickname
                                tier
                                storeNote
                                favoriteId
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
                customFields: {
                    nickname: 'one',
                    tier: null,
                    storeNote: null,
                    favoriteId: null,
                    favorite: null,
                    wishlist: [],
                },
            });

            const { customers: record } = await adminClient.query(GET_CUSTOMER_RECORD, {
                emailAddress: guest,
            });
            const expectedRecord = {
                id: found.items[0].id,
                phoneNumber: '555555',
                customFields: {
                    nickname: 'staff nickname',
                    staffNote: 'note',
                    storeNote: 'store note',
                    favorite: { id: 'T_1' },
                    wishlist: [{ id: 'T_1' }],
                },
            };
            expect(record.items[0]).toEqual({
                ...expectedRecord,
                orders: { items: [{ id: expect.any(String), customer: expectedRecord }] },
            });
        });

        it('signing in to another account does not keep the guest cart active', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder: guestOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            await client.asUserWithCredentials(customers[0].emailAddress, 'test');

            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(activeOrder?.code).not.toBe(guestOrder.code);
        });

        it('clears the details when staff assign another customer', async () => {
            const { client } = await startGuestCheckout({ emailAddress, ...firstDetails });
            const { activeOrder: before } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const { setOrderCustomer } = await adminClient.query(
                gql`
                    mutation ($input: SetOrderCustomerInput!) {
                        setOrderCustomer(input: $input) {
                            customer {
                                id
                                firstName
                            }
                        }
                    }
                `,
                { input: { orderId: before.id, customerId: customers[0].id } },
            );
            expect(setOrderCustomer.customer.id).toBe(customers[0].id);

            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            expect(activeOrder.id).toBe(before.id);
            expect(activeOrder.customer).toBeNull();
        });

        it('orderByCode returns no customer to a guest if no details were entered', async () => {
            const client = createShopClient(config);
            await client.asUserWithCredentials(customers[2].emailAddress, 'test');
            await addItemToOrder(client);
            await proceedToArrangingPayment(client);
            const { addPaymentToOrder: paidOrder } = await client.query(ADD_PAYMENT_DETAILS, {
                input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
            });
            expect(paidOrder.customer.emailAddress).toBe(customers[2].emailAddress);

            const guestClient = createShopClient(config);
            await guestClient.asAnonymousUser();
            const { orderByCode } = await guestClient.query(GET_ORDER_BY_CODE_DETAILS, {
                code: paidOrder.code,
            });
            expect(orderByCode.code).toBe(paidOrder.code);
            expect(orderByCode.customer).toBeNull();

            // Another signed-in customer reads the customer record
            await guestClient.asUserWithCredentials(customers[0].emailAddress, 'test');
            const { orderByCode: asColleague } = await guestClient.query(GET_ORDER_BY_CODE_DETAILS, {
                code: paidOrder.code,
            });
            expect(asColleague.customer).toEqual(paidOrder.customer);
        });

        it('another signed-in customer reads the entered details', async () => {
            TestGuestCheckoutStrategy.allowGuestCheckoutForRegisteredCustomers = true;
            const { client } = await startGuestCheckout({
                emailAddress: customers[2].emailAddress,
                ...firstDetails,
            });
            const { activeOrder } = await client.query(GET_ACTIVE_ORDER_DETAILS);
            const otherClient = createShopClient(config);
            await otherClient.asUserWithCredentials(customers[0].emailAddress, 'test');

            const { orderByCode } = await otherClient.query(
                gql`
                    query ($code: String!) {
                        orderByCode(code: $code) {
                            customer {
                                firstName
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
                            }
                        }
                    }
                `,
                { code: activeOrder.code },
            );
            expect(orderByCode.customer).toEqual({
                firstName: 'First',
                phoneNumber: '111111',
                user: null,
                addresses: [],
                orders: { totalItems: 0 },
            });
        });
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

const customerRecordFragment = gql`
    fragment CustomerRecord on Customer {
        id
        phoneNumber
        customFields {
            nickname
            staffNote
            storeNote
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
                        id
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

const UPDATE_CUSTOMER = gql`
    mutation ($input: UpdateCustomerInput!) {
        updateCustomer(input: $input) {
            ... on Customer {
                id
            }
        }
    }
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
