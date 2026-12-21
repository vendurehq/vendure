import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    ErrorCode,
    HistoryEntryType,
    LanguageCode,
    OwnerKind,
    Permission,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { pick } from '@vendure/common/lib/pick';
import {
    AccountRegistrationEvent,
    AccountVerifiedEvent,
    Address,
    ConfigService,
    EventBus,
    NativeAuthenticationMethod,
    OrderService,
    PasswordResetEvent,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
} from '@vendure/testing';
import path from 'path';
import { firstValueFrom, timeout } from 'rxjs';
import { EntitySubscriberInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { requestCustomerPasswordResetDocument } from './graphql/admin-definitions';
import { graphql, ResultOf } from './graphql/graphql-admin';
import { FragmentOf as FragmentOfShop } from './graphql/graphql-shop';
import {
    addNoteToCustomerDocument,
    createAddressDocument,
    createAdministratorDocument,
    createCustomerDocument,
    createRoleDocument,
    deleteCustomerAddressDocument,
    deleteCustomerDocument,
    deleteCustomerNoteDocument,
    getCustomerDocument,
    getCustomerHistoryDocument,
    getCustomerListDocument,
    getCustomerOrdersDocument,
    getCustomerWithUserDocument,
    MeDocument,
    updateAddressDocument,
    updateCustomerDocument,
    updateCustomerNoteDocument,
    verifyCustomerAccountDocument,
} from './graphql/shared-definitions';
import {
    activeOrderCustomerDocument,
    addItemToOrderDocument,
    registerAccountDocument,
    resetPasswordDocument,
    setCustomerDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

/* eslint-disable @typescript-eslint/no-non-null-assertion */

type CustomerListItem = ResultOf<typeof getCustomerListDocument>['customers']['items'][number];
type CustomerFragment = Exclude<
    ResultOf<typeof createCustomerDocument>['createCustomer'],
    { errorCode: unknown }
>;
type UpdatedOrderFragment = FragmentOfShop<typeof updatedOrderFragment>;
type ActiveOrderCustomerFragment = FragmentOfShop<typeof activeOrderCustomerDocument>;
type CustomerOrdersResult = NonNullable<ResultOf<typeof getCustomerOrdersDocument>['customer']>;
type CustomerHistoryResult = NonNullable<ResultOf<typeof getCustomerHistoryDocument>['customer']>;

const customerErrorGuard: ErrorResultGuard<CustomerFragment> = createErrorResultGuard(
    input => !!input.emailAddress,
);
const orderResultGuard: ErrorResultGuard<UpdatedOrderFragment> = createErrorResultGuard(
    input => 'lines' in input && !!input.lines,
);
const setCustomerForOrderGuard: ErrorResultGuard<ActiveOrderCustomerFragment> = createErrorResultGuard(
    input => 'lines' in input && !!input.lines,
);
const customerOrdersGuard: ErrorResultGuard<CustomerOrdersResult> = createErrorResultGuard(
    input => !!input.orders,
);
const customerHistoryGuard: ErrorResultGuard<CustomerHistoryResult> = createErrorResultGuard(
    input => !!input.history,
);
const successErrorGuard: ErrorResultGuard<{ success: boolean }> = createErrorResultGuard(
    input => 'success' in input,
);
describe('Customer resolver', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());

    let firstCustomer: CustomerListItem;
    let secondCustomer: CustomerListItem;
    let thirdCustomer: CustomerListItem;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 5,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('customers list', async () => {
        const result = await adminClient.query(getCustomerListDocument);

        expect(result.customers.items.length).toBe(5);
        expect(result.customers.totalItems).toBe(5);
        firstCustomer = result.customers.items[0];
        secondCustomer = result.customers.items[1];
        thirdCustomer = result.customers.items[2];
    });

    it('customers list filter by postalCode', async () => {
        const result = await adminClient.query(getCustomerListDocument, {
            options: {
                filter: {
                    postalCode: {
                        eq: 'NU9 0PW',
                    },
                },
            },
        });

        expect(result.customers.items.length).toBe(1);
        expect(result.customers.items[0].emailAddress).toBe('eliezer56@yahoo.com');
    });

    it('customer resolver resolves User', async () => {
        const emailAddress = 'same-email@test.com';

        // Create an administrator with the same email first in order to ensure the right user is resolved.
        // This test also validates that a customer can be created with the same identifier
        // of an existing administrator
        const { createAdministrator } = await adminClient.query(createAdministratorDocument, {
            input: {
                emailAddress,
                firstName: 'First',
                lastName: 'Last',
                password: '123',
                roleAssignments: [{ roleId: '1', scope: { kind: OwnerKind.GLOBAL } }],
            },
        });

        expect(createAdministrator.emailAddress).toEqual(emailAddress);

        const { createCustomer } = await adminClient.query(createCustomerDocument, {
            input: {
                emailAddress,
                firstName: 'New',
                lastName: 'Customer',
            },
            password: 'test',
        });

        customerErrorGuard.assertSuccess(createCustomer);
        expect(createCustomer.emailAddress).toEqual(emailAddress);

        const { customer } = await adminClient.query(getCustomerWithUserDocument, {
            id: createCustomer.id,
        });

        expect(customer!.user).toEqual({
            id: createCustomer.user?.id,
            identifier: emailAddress,
            verified: true,
        });
    });

    describe('addresses', () => {
        let firstCustomerAddressIds: string[] = [];
        let firstCustomerThirdAddressId: string;

        it(
            'createCustomerAddress throws on invalid countryCode',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(createAddressDocument, {
                        id: firstCustomer.id,
                        input: {
                            streetLine1: 'streetLine1',
                            countryCode: 'INVALID',
                        },
                    }),
                'The countryCode "INVALID" was not recognized',
            ),
        );

        it('createCustomerAddress creates a new address', async () => {
            const result = await adminClient.query(createAddressDocument, {
                id: firstCustomer.id,
                input: {
                    fullName: 'fullName',
                    company: 'company',
                    streetLine1: 'streetLine1',
                    streetLine2: 'streetLine2',
                    city: 'city',
                    province: 'province',
                    postalCode: 'postalCode',
                    countryCode: 'GB',
                    phoneNumber: 'phoneNumber',
                    defaultShippingAddress: false,
                    defaultBillingAddress: false,
                },
            });
            expect(omit(result.createCustomerAddress, ['id'])).toEqual({
                fullName: 'fullName',
                company: 'company',
                streetLine1: 'streetLine1',
                streetLine2: 'streetLine2',
                city: 'city',
                province: 'province',
                postalCode: 'postalCode',
                country: {
                    code: 'GB',
                    name: 'United Kingdom',
                },
                phoneNumber: 'phoneNumber',
                defaultShippingAddress: false,
                defaultBillingAddress: false,
            });
        });

        it('customer query returns addresses', async () => {
            const result = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });

            expect(result.customer!.addresses!.length).toBe(2);
            firstCustomerAddressIds = result.customer!.addresses!.map(a => a.id).sort();
        });

        it('updateCustomerAddress updates the country', async () => {
            const result = await adminClient.query(updateAddressDocument, {
                input: {
                    id: firstCustomerAddressIds[0],
                    countryCode: 'AT',
                },
            });
            expect(result.updateCustomerAddress.country).toEqual({
                code: 'AT',
                name: 'Austria',
            });
        });

        it('updateCustomerAddress allows only a single default address', async () => {
            // set the first customer's second address to be default
            const result1 = await adminClient.query(updateAddressDocument, {
                input: {
                    id: firstCustomerAddressIds[1],
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                },
            });
            expect(result1.updateCustomerAddress.defaultShippingAddress).toBe(true);
            expect(result1.updateCustomerAddress.defaultBillingAddress).toBe(true);

            // assert the first customer's other address is not default
            const result2 = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });
            const otherAddress = result2.customer!.addresses!.filter(
                a => a.id !== firstCustomerAddressIds[1],
            )[0];
            expect(otherAddress.defaultShippingAddress).toBe(false);
            expect(otherAddress.defaultBillingAddress).toBe(false);

            // set the first customer's first address to be default
            const result3 = await adminClient.query(updateAddressDocument, {
                input: {
                    id: firstCustomerAddressIds[0],
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                },
            });
            expect(result3.updateCustomerAddress.defaultShippingAddress).toBe(true);
            expect(result3.updateCustomerAddress.defaultBillingAddress).toBe(true);

            // assert the first customer's second address is not default
            const result4 = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });
            const otherAddress2 = result4.customer!.addresses!.filter(
                a => a.id !== firstCustomerAddressIds[0],
            )[0];
            expect(otherAddress2.defaultShippingAddress).toBe(false);
            expect(otherAddress2.defaultBillingAddress).toBe(false);

            // get the second customer's address id
            const result5 = await adminClient.query(getCustomerDocument, {
                id: secondCustomer.id,
            });
            const secondCustomerAddressId = result5.customer!.addresses![0].id;

            // set the second customer's address to be default
            const result6 = await adminClient.query(updateAddressDocument, {
                input: {
                    id: secondCustomerAddressId,
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                },
            });
            expect(result6.updateCustomerAddress.defaultShippingAddress).toBe(true);
            expect(result6.updateCustomerAddress.defaultBillingAddress).toBe(true);

            // assets the first customer's address defaults are unchanged
            const result7 = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });
            const firstCustomerFirstAddress = result7.customer!.addresses!.find(
                a => a.id === firstCustomerAddressIds[0],
            )!;
            const firstCustomerSecondAddress = result7.customer!.addresses!.find(
                a => a.id === firstCustomerAddressIds[1],
            )!;
            expect(firstCustomerFirstAddress.defaultShippingAddress).toBe(true);
            expect(firstCustomerFirstAddress.defaultBillingAddress).toBe(true);
            expect(firstCustomerSecondAddress.defaultShippingAddress).toBe(false);
            expect(firstCustomerSecondAddress.defaultBillingAddress).toBe(false);
        });

        it('createCustomerAddress with true defaults unsets existing defaults', async () => {
            const { createCustomerAddress } = await adminClient.query(createAddressDocument, {
                id: firstCustomer.id,
                input: {
                    streetLine1: 'new default streetline',
                    countryCode: 'GB',
                    defaultShippingAddress: true,
                    defaultBillingAddress: true,
                },
            });
            expect(omit(createCustomerAddress, ['id'])).toEqual({
                fullName: '',
                company: '',
                streetLine1: 'new default streetline',
                streetLine2: '',
                city: '',
                province: '',
                postalCode: '',
                country: {
                    code: 'GB',
                    name: 'United Kingdom',
                },
                phoneNumber: '',
                defaultShippingAddress: true,
                defaultBillingAddress: true,
            });

            const { customer } = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });
            for (const address of customer!.addresses!) {
                const shouldBeDefault = address.id === createCustomerAddress.id;
                expect(address.defaultShippingAddress).toEqual(shouldBeDefault);
                expect(address.defaultBillingAddress).toEqual(shouldBeDefault);
            }

            firstCustomerThirdAddressId = createCustomerAddress.id;
        });

        it('deleteCustomerAddress on default address resets defaults', async () => {
            const { deleteCustomerAddress } = await adminClient.query(deleteCustomerAddressDocument, {
                id: firstCustomerThirdAddressId,
            });

            expect(deleteCustomerAddress.success).toBe(true);

            const { customer } = await adminClient.query(getCustomerDocument, {
                id: firstCustomer.id,
            });
            expect(customer!.addresses!.length).toBe(2);
            const defaultAddress = customer!.addresses!.filter(
                a => a.defaultBillingAddress && a.defaultShippingAddress,
            );
            const otherAddress = customer!.addresses!.filter(
                a => !a.defaultBillingAddress && !a.defaultShippingAddress,
            );
            expect(defaultAddress.length).toBe(1);
            expect(otherAddress.length).toBe(1);
        });

        // https://github.com/vendurehq/vendure/issues/5819
        // Needs READ COMMITTED with a second connection free to commit while the first
        // create is held; on SQLite the second create would wait on the held write.
        it.skipIf(process.env.DB !== 'postgres')(
            'keeps both addresses when two createCustomerAddress calls for one customer overlap',
            async () => {
                const { createCustomer } = await adminClient.query(createCustomerDocument, {
                    input: { emailAddress: 'overlap@test.com', firstName: 'Over', lastName: 'Lap' },
                });
                customerErrorGuard.assertSuccess(createCustomer);
                const dataSource = server.app.get(TransactionalConnection).rawConnection;

                // Holds the "held" create after it has read customer.addresses and inserted
                // its address, before the rest of createAddress runs.
                let reached: () => void = () => undefined;
                const paused = new Promise<void>(resolve => (reached = resolve));
                let release: () => void = () => undefined;
                const gate = new Promise<void>(resolve => (release = resolve));
                const subscriber: EntitySubscriberInterface<Address> = {
                    listenTo: () => Address,
                    afterInsert: async event => {
                        if (event.entity.streetLine1 === 'held') {
                            reached();
                            await gate;
                        }
                    },
                };
                dataSource.subscribers.push(subscriber);
                try {
                    const held = adminClient.query(createAddressDocument, {
                        id: createCustomer.id,
                        input: { streetLine1: 'held', countryCode: 'GB' },
                    });
                    // A pass is only meaningful if the race was actually set up.
                    expect(
                        await Promise.race([paused.then(() => 'paused'), held.then(() => 'finished')]),
                    ).toBe('paused');
                    await adminClient.query(createAddressDocument, {
                        id: createCustomer.id,
                        input: { streetLine1: 'overtaking', countryCode: 'GB' },
                    });
                    release();
                    await held;
                } finally {
                    release();
                    dataSource.subscribers.splice(dataSource.subscribers.indexOf(subscriber), 1);
                }

                const { customer } = await adminClient.query(getCustomerDocument, { id: createCustomer.id });
                expect(customer!.addresses!.map(a => a.streetLine1).sort()).toEqual(['held', 'overtaking']);
            },
        );
    });

    describe('orders', () => {
        it("lists that user's orders", async () => {
            // log in as first customer
            await shopClient.asUserWithCredentials(firstCustomer.emailAddress, 'test');
            // add an item to the order to create an order
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);

            const { customer } = await adminClient.query(getCustomerOrdersDocument, {
                id: firstCustomer.id,
            });

            customerOrdersGuard.assertSuccess(customer);

            expect(customer.orders.totalItems).toBe(1);
            expect(customer.orders.items[0].id).toBe(addItemToOrder.id);
        });

        // #4560 — findByCustomerId silently stripped any relation path
        // containing `productVariant`, breaking service-layer callers and
        // forcing N+1 in GraphQL. Eager loading via this method does NOT
        // filter soft-deleted variants (matching the prior `findOne`
        // behaviour) — `deletedAt` on ProductVariant is a plain nullable
        // column rather than `@DeleteDateColumn`.
        it('findByCustomerId honors explicitly requested productVariant relations', async () => {
            const orderService = server.app.get(OrderService);
            const requestContextService = server.app.get(RequestContextService);
            const configService = server.app.get(ConfigService);
            const ctx = await requestContextService.create({ apiType: 'admin' });

            // The GraphQL layer encodes IDs via the configured entityIdStrategy
            // (TestingEntityIdStrategy prefixes with "T_"). Service-layer calls
            // expect the raw DB id, so we decode here.
            const customerId = configService.entityOptions.entityIdStrategy.decodeId(firstCustomer.id);

            const result = await orderService.findByCustomerId(ctx, customerId, undefined, [
                'lines',
                'lines.productVariant',
                'lines.productVariant.product',
            ]);

            // The preceding test seeded exactly one order for firstCustomer.
            expect(result.items.length).toBe(1);
            const order = result.items[0];
            expect(order.lines.length).toBeGreaterThan(0);
            expect(order.lines[0].productVariant).toBeDefined();
            expect(order.lines[0].productVariant.id).toBeDefined();
            expect(order.lines[0].productVariant.product).toBeDefined();
        });
    });

    describe('creation', () => {
        it('triggers verification event if no password supplied', async () => {
            const sendEmailFn = vi.fn();
            let resolveFn: () => void;
            const subscription = server.app
                .get(EventBus)
                .ofType(AccountRegistrationEvent)
                .subscribe(event => {
                    sendEmailFn(event);
                    resolveFn?.();
                });
            const eventReceived = new Promise<void>(resolve => {
                resolveFn = resolve;
            });

            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'test1@test.com',
                    firstName: 'New',
                    lastName: 'Customer',
                },
            });
            customerErrorGuard.assertSuccess(createCustomer);

            expect(createCustomer.user!.verified).toBe(false);

            // Wait for the event to be received before making assertions
            await eventReceived;

            expect(sendEmailFn).toHaveBeenCalledTimes(1);
            expect(sendEmailFn.mock.calls[0][0] instanceof AccountRegistrationEvent).toBe(true);
            expect(sendEmailFn.mock.calls[0][0].user.identifier).toBe('test1@test.com');

            subscription.unsubscribe();
        });

        it('creates a verified Customer', async () => {
            const sendEmailFn = vi.fn();
            let resolveFn: () => void;
            const subscription = server.app
                .get(EventBus)
                .ofType(AccountRegistrationEvent)
                .subscribe(event => {
                    sendEmailFn(event);
                    resolveFn?.();
                });
            const eventReceived = new Promise<void>(resolve => {
                resolveFn = resolve;
            });

            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'test2@test.com',
                    firstName: 'New',
                    lastName: 'Customer',
                },
                password: 'test',
            });
            customerErrorGuard.assertSuccess(createCustomer);

            // Wait for the event to be received before making assertions
            await eventReceived;

            expect(createCustomer.user!.verified).toBe(true);
            expect(sendEmailFn).toHaveBeenCalledTimes(1);

            subscription.unsubscribe();
        });

        it('return error result when using an existing, non-deleted emailAddress', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'test2@test.com',
                    firstName: 'New',
                    lastName: 'Customer',
                },
                password: 'test',
            });
            customerErrorGuard.assertErrorResult(createCustomer);

            expect(createCustomer.message).toBe('The email address is not available.');
            expect(createCustomer.errorCode).toBe(ErrorCode.EMAIL_ADDRESS_CONFLICT_ERROR);
        });

        it('returns error result for a password which fails validation', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'weak-password@test.com',
                    firstName: 'Weak',
                    lastName: 'Password',
                },
                password: 'abc',
            });
            customerErrorGuard.assertErrorResult(createCustomer);

            expect(createCustomer.errorCode).toBe(ErrorCode.PASSWORD_VALIDATION_ERROR);
        });

        it('normalizes email address on creation', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: ' JoeSmith@test.com ',
                    firstName: 'Joe',
                    lastName: 'Smith',
                },
                password: 'test',
            });
            customerErrorGuard.assertSuccess(createCustomer);
            expect(createCustomer.emailAddress).toBe('joesmith@test.com');
        });
    });

    describe('update', () => {
        it('returns error result when emailAddress not available', async () => {
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: {
                    id: thirdCustomer.id,
                    emailAddress: firstCustomer.emailAddress,
                },
            });
            customerErrorGuard.assertErrorResult(updateCustomer);

            expect(updateCustomer.message).toBe('The email address is not available.');
            expect(updateCustomer.errorCode).toBe(ErrorCode.EMAIL_ADDRESS_CONFLICT_ERROR);
        });

        it('succeeds when emailAddress is available', async () => {
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: {
                    id: thirdCustomer.id,
                    emailAddress: 'unique-email@test.com',
                },
            });
            customerErrorGuard.assertSuccess(updateCustomer);

            expect(updateCustomer.emailAddress).toBe('unique-email@test.com');
        });

        // https://github.com/vendurehq/vendure/issues/1071
        it('updates the associated User email address', async () => {
            await shopClient.asUserWithCredentials('unique-email@test.com', 'test');
            const { me } = await shopClient.query(MeDocument);

            expect(me?.identifier).toBe('unique-email@test.com');
        });

        // https://github.com/vendurehq/vendure/issues/2449
        it('normalizes email address on update', async () => {
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: {
                    id: thirdCustomer.id,
                    emailAddress: ' Another-Address@test.com ',
                },
            });
            customerErrorGuard.assertSuccess(updateCustomer);

            expect(updateCustomer.emailAddress).toBe('another-address@test.com');

            await shopClient.asUserWithCredentials('another-address@test.com', 'test');
            const { me } = await shopClient.query(MeDocument);

            expect(me?.identifier).toBe('another-address@test.com');
        });
    });

    describe('deletion', () => {
        it('deletes a customer', async () => {
            const result = await adminClient.query(deleteCustomerDocument, { id: thirdCustomer.id });

            expect(result.deleteCustomer).toEqual({ result: DeletionResult.DELETED });
        });

        it('cannot get a deleted customer', async () => {
            const result = await adminClient.query(getCustomerDocument, {
                id: thirdCustomer.id,
            });

            expect(result.customer).toBe(null);
        });

        it('deleted customer omitted from list', async () => {
            const result = await adminClient.query(getCustomerListDocument);

            expect(result.customers.items.map(c => c.id).includes(thirdCustomer.id)).toBe(false);
        });

        it(
            'updateCustomer throws for deleted customer',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(updateCustomerDocument, {
                        input: {
                            id: thirdCustomer.id,
                            firstName: 'updated',
                        },
                    }),
                'No Customer with the id "3" could be found',
            ),
        );

        it('new Customer can be created with same emailAddress as a deleted Customer', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: thirdCustomer.emailAddress,
                    firstName: 'Reusing Email',
                    lastName: 'Customer',
                },
            });
            customerErrorGuard.assertSuccess(createCustomer);

            expect(createCustomer.emailAddress).toBe(thirdCustomer.emailAddress);
            expect(createCustomer.firstName).toBe('Reusing Email');
            expect(createCustomer.user?.identifier).toBe(thirdCustomer.emailAddress);
        });

        // https://github.com/vendurehq/vendure/issues/1960
        it('delete a guest Customer', async () => {
            const orderErrorGuard: ErrorResultGuard<ActiveOrderCustomerFragment> = createErrorResultGuard(
                input => !!input.lines,
            );

            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
                input: {
                    firstName: 'Guest',
                    lastName: 'Customer',
                    emailAddress: 'guest@test.com',
                },
            });

            orderErrorGuard.assertSuccess(setCustomerForOrder);

            const result = await adminClient.query(deleteCustomerDocument, {
                id: setCustomerForOrder.customer!.id,
            });

            expect(result.deleteCustomer).toEqual({ result: DeletionResult.DELETED });
        });
    });

    describe('customer notes', () => {
        let noteId: string;

        it('addNoteToCustomer', async () => {
            const { addNoteToCustomer } = await adminClient.query(addNoteToCustomerDocument, {
                input: {
                    id: firstCustomer.id,
                    isPublic: false,
                    note: 'Test note',
                },
            });

            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: firstCustomer.id,
                options: {
                    filter: {
                        type: {
                            eq: HistoryEntryType.CUSTOMER_NOTE,
                        },
                    },
                },
            });

            customerHistoryGuard.assertSuccess(customer);

            expect(customer.history.items.map(pick(['type', 'data']))).toEqual([
                {
                    type: HistoryEntryType.CUSTOMER_NOTE,
                    data: {
                        note: 'Test note',
                    },
                },
            ]);

            noteId = customer.history.items[0].id;
        });

        it('update note', async () => {
            const { updateCustomerNote } = await adminClient.query(updateCustomerNoteDocument, {
                input: {
                    noteId,
                    note: 'An updated note',
                },
            });

            expect(updateCustomerNote.data).toEqual({
                note: 'An updated note',
            });
        });

        it('delete note', async () => {
            const { customer: before } = await adminClient.query(getCustomerHistoryDocument, {
                id: firstCustomer.id,
            });
            const historyCount = before!.history.totalItems;

            const { deleteCustomerNote } = await adminClient.query(deleteCustomerNoteDocument, {
                id: noteId,
            });

            expect(deleteCustomerNote.result).toBe(DeletionResult.DELETED);

            const { customer: after } = await adminClient.query(getCustomerHistoryDocument, {
                id: firstCustomer.id,
            });
            expect(after?.history.totalItems).toBe(historyCount - 1);
        });
    });

    describe('verifyCustomerAccount', () => {
        let unverifiedCustomerId: string;

        async function getVerifiedHistoryEntryCount(customerId: string): Promise<number> {
            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: customerId,
                options: {
                    filter: {
                        type: {
                            eq: HistoryEntryType.CUSTOMER_VERIFIED,
                        },
                    },
                },
            });
            customerHistoryGuard.assertSuccess(customer);
            return customer.history.items.length;
        }

        function getVerificationToken(identifier: string): Promise<string | null | undefined> {
            return server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(NativeAuthenticationMethod)
                .createQueryBuilder('method')
                .innerJoin('method.user', 'user')
                .where('user.identifier = :identifier', { identifier })
                .getOne()
                .then(method => method?.verificationToken);
        }

        beforeAll(async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'unverified@test.com',
                    firstName: 'Unverified',
                    lastName: 'Customer',
                },
            });
            customerErrorGuard.assertSuccess(createCustomer);
            unverifiedCustomerId = createCustomer.id;
            expect(createCustomer.user!.verified).toBe(false);
        });

        async function expectStillUnverified(customerId: string) {
            const { customer } = await adminClient.query(getCustomerWithUserDocument, {
                id: customerId,
            });
            expect(customer!.user!.verified).toBe(false);
            expect(await getVerifiedHistoryEntryCount(customerId)).toBe(0);
        }

        it('returns MissingPasswordError when the customer has no password and none is given', async () => {
            const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                id: unverifiedCustomerId,
            });

            customerErrorGuard.assertErrorResult(verifyCustomerAccount);
            expect(verifyCustomerAccount.errorCode).toBe(ErrorCode.MISSING_PASSWORD_ERROR);
            await expectStillUnverified(unverifiedCustomerId);
        });

        it('returns PasswordValidationError when the given password fails validation', async () => {
            const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                id: unverifiedCustomerId,
                password: 'abc',
            });

            customerErrorGuard.assertErrorResult(verifyCustomerAccount);
            expect(verifyCustomerAccount.errorCode).toBe(ErrorCode.PASSWORD_VALIDATION_ERROR);
            // The dashboard prefers this over the generic `message`, since a custom
            // PasswordValidationStrategy puts the policy it enforces here.
            expect(typeof (verifyCustomerAccount as any).validationErrorMessage).toBe('string');
            await expectStillUnverified(unverifiedCustomerId);
        });

        it('verifies an unverified customer, sets the password and clears the pending token', async () => {
            expect(typeof (await getVerificationToken('unverified@test.com'))).toBe('string');

            const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                id: unverifiedCustomerId,
                password: 'test-password',
            });

            customerErrorGuard.assertSuccess(verifyCustomerAccount);
            expect(verifyCustomerAccount.user!.verified).toBe(true);

            // The pending token is what `refreshCustomerVerification` re-issues, so clearing it is
            // what ends that flow for an account verified this way.
            expect(await getVerificationToken('unverified@test.com')).toBeNull();

            const login = await shopClient.asUserWithCredentials('unverified@test.com', 'test-password');
            expect(login.identifier).toBe('unverified@test.com');
        });

        it('records a CUSTOMER_VERIFIED history entry', async () => {
            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: unverifiedCustomerId,
                options: {
                    filter: {
                        type: {
                            eq: HistoryEntryType.CUSTOMER_VERIFIED,
                        },
                    },
                },
            });

            customerHistoryGuard.assertSuccess(customer);

            expect(customer.history.items.map(pick(['type', 'data']))).toContainEqual({
                type: HistoryEntryType.CUSTOMER_VERIFIED,
                data: { strategy: 'native' },
            });
        });

        it('emits an AccountVerifiedEvent for the customer', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    emailAddress: 'unverified2@test.com',
                    firstName: 'Unverified2',
                    lastName: 'Customer',
                },
            });
            customerErrorGuard.assertSuccess(createCustomer);

            const eventFn = vi.fn();
            let resolveFn: () => void;
            const subscription = server.app
                .get(EventBus)
                .ofType(AccountVerifiedEvent)
                .subscribe(event => {
                    eventFn(event);
                    resolveFn?.();
                });
            const eventReceived = new Promise<void>(resolve => {
                resolveFn = resolve;
            });

            await adminClient.query(verifyCustomerAccountDocument, {
                id: createCustomer.id,
                password: 'test-password',
            });
            await eventReceived;

            expect(eventFn).toHaveBeenCalledTimes(1);
            const published: AccountVerifiedEvent = eventFn.mock.calls[0][0];
            expect(published.customer.emailAddress).toBe('unverified2@test.com');
            // The Customer is loaded before the User is saved, so this fails unless the saved User
            // is written back onto it.
            expect(published.customer.user!.verified).toBe(true);
            expect(published.ctx.apiType).toBe('admin');

            subscription.unsubscribe();
        });

        it('does not repeat the history entry or the event for an already-verified customer', async () => {
            const entriesBefore = await getVerifiedHistoryEntryCount(unverifiedCustomerId);
            const eventFn = vi.fn();
            const subscription = server.app.get(EventBus).ofType(AccountVerifiedEvent).subscribe(eventFn);

            const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                id: unverifiedCustomerId,
            });

            customerErrorGuard.assertSuccess(verifyCustomerAccount);
            expect(verifyCustomerAccount.user!.verified).toBe(true);
            expect(await getVerifiedHistoryEntryCount(unverifiedCustomerId)).toBe(entriesBefore);
            expect(eventFn).not.toHaveBeenCalled();

            subscription.unsubscribe();
        });

        it('is refused for a Customer in another customer pool', async () => {
            // verifyCustomerAccount loads the Customer from the active pool, so an administrator
            // on a Store with its own pool must not be able to reach it by id.
            // A customer pool and a Store of another pool are created in a global context
            adminClient.setSalesChannelToken(null);
            const { createCustomerPool } = await adminClient.query(createCustomerPoolDocument, {
                input: { code: 'verify-scope-pool' },
            });
            const { token } = await createStore(adminClient, {
                code: 'verify-scope-channel',
                customerPoolId: createCustomerPool.id,
                token: 'verify-scope-channel-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            expect(token).toBe('verify-scope-channel-token');

            adminClient.setChannelToken('verify-scope-channel-token');
            try {
                await expect(
                    adminClient.query(verifyCustomerAccountDocument, { id: unverifiedCustomerId }),
                ).rejects.toThrow('No Customer with the id');
            } finally {
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            }
        });

        it('is refused without the UpdateCustomer permission', async () => {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'read-only-customers',
                    description: 'Read-only customers',
                    permissions: [Permission.ReadCustomer],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'read-only-admin@test.com',
                    firstName: 'Read',
                    lastName: 'Only',
                    password: 'test-password',
                    roleAssignments: [
                        { roleId: createRole.id, scope: { kind: OwnerKind.STORE, storeId: 'T_1' } },
                    ],
                },
            });

            await adminClient.asUserWithCredentials('read-only-admin@test.com', 'test-password');
            try {
                await expect(
                    adminClient.query(verifyCustomerAccountDocument, {
                        id: unverifiedCustomerId,
                        password: 'other-password',
                    }),
                ).rejects.toThrow('You are not currently authorized to perform this action');
            } finally {
                await adminClient.asSuperAdmin();
            }
        });

        it(
            'throws for a Customer with no User',
            assertThrowsWithMessage(async () => {
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
                    input: {
                        firstName: 'Guest',
                        lastName: 'ToVerify',
                        emailAddress: 'guest-to-verify@test.com',
                    },
                });
                setCustomerForOrderGuard.assertSuccess(setCustomerForOrder);

                await adminClient.query(verifyCustomerAccountDocument, {
                    id: setCustomerForOrder.customer!.id,
                });
            }, 'This Customer has no user account'),
        );

        describe('customer who registered with a password', () => {
            const emailAddress = 'self-registered@test.com';
            let selfRegisteredCustomerId: string;

            beforeAll(async () => {
                await shopClient.asAnonymousUser();
                const { registerCustomerAccount } = await shopClient.query(registerAccountDocument, {
                    input: {
                        emailAddress,
                        firstName: 'Self',
                        lastName: 'Registered',
                        password: 'test-password',
                    },
                });
                successErrorGuard.assertSuccess(registerCustomerAccount);
                expect(registerCustomerAccount.success).toBe(true);

                const { customers } = await adminClient.query(getCustomerListDocument, {
                    options: { filter: { emailAddress: { eq: emailAddress } } },
                });
                selfRegisteredCustomerId = customers.items[0].id;
            });

            it('returns PasswordAlreadySetError when a password is given', async () => {
                const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                    id: selfRegisteredCustomerId,
                    password: 'other-password',
                });

                customerErrorGuard.assertErrorResult(verifyCustomerAccount);
                expect(verifyCustomerAccount.errorCode).toBe(ErrorCode.PASSWORD_ALREADY_SET_ERROR);
            });

            it('verifies without a password, keeping the one chosen at registration', async () => {
                const { verifyCustomerAccount } = await adminClient.query(verifyCustomerAccountDocument, {
                    id: selfRegisteredCustomerId,
                });

                customerErrorGuard.assertSuccess(verifyCustomerAccount);
                expect(verifyCustomerAccount.user!.verified).toBe(true);

                const login = await shopClient.asUserWithCredentials(emailAddress, 'test-password');
                expect(login.identifier).toBe(emailAddress);
            });
        });
    });

    describe('requestCustomerPasswordReset', () => {
        function nextPasswordResetEvent(): Promise<PasswordResetEvent> {
            return firstValueFrom(server.app.get(EventBus).ofType(PasswordResetEvent).pipe(timeout(5000)));
        }

        async function createCustomer(emailAddress: string, password?: string): Promise<string> {
            const { createCustomer: customer } = await adminClient.query(createCustomerDocument, {
                input: { emailAddress, firstName: 'Reset', lastName: 'Customer' },
                password,
            });
            customerErrorGuard.assertSuccess(customer);
            return customer.id;
        }

        it('sends a reset email to a verified Customer and records the administrator', async () => {
            const emailAddress = 'verified-admin-reset@test.com';
            const customerId = await createCustomer(emailAddress, 'test-password');
            const eventPromise = nextPasswordResetEvent();

            const { requestCustomerPasswordReset } = await adminClient.query(
                requestCustomerPasswordResetDocument,
                { id: customerId },
            );

            expect(requestCustomerPasswordReset.success).toBe(true);
            const event = await eventPromise;
            expect(event.user.identifier).toBe(emailAddress);
            expect(event.user.getNativeAuthenticationMethod().passwordResetToken).toBeTruthy();

            const { customer } = await adminClient.query(getCustomerHistoryDocument, {
                id: customerId,
                options: {
                    filter: { type: { eq: HistoryEntryType.CUSTOMER_PASSWORD_RESET_REQUESTED } },
                },
            });
            customerHistoryGuard.assertSuccess(customer);
            expect(customer.history.items.length).toBe(1);
            expect(customer.history.items[0].administrator?.id).toBe('T_1');
        });

        it('verifies a Customer who completes a reset sent before they verified their account', async () => {
            const emailAddress = 'unverified-admin-reset@test.com';
            const customerId = await createCustomer(emailAddress);
            const eventPromise = nextPasswordResetEvent();

            await adminClient.query(requestCustomerPasswordResetDocument, { id: customerId });

            const event = await eventPromise;
            expect(event.user.identifier).toBe(emailAddress);
            const token = event.user.getNativeAuthenticationMethod().passwordResetToken;
            expect(token).toBeTruthy();
            const { customer: history } = await adminClient.query(getCustomerHistoryDocument, {
                id: customerId,
                options: {
                    filter: { type: { eq: HistoryEntryType.CUSTOMER_PASSWORD_RESET_REQUESTED } },
                },
            });
            customerHistoryGuard.assertSuccess(history);
            expect(history.history.items.length).toBe(1);

            await shopClient.asAnonymousUser();
            const { resetPassword } = await shopClient.query(resetPasswordDocument, {
                token: token!,
                password: 'new-password',
            });
            expect(resetPassword).toEqual(expect.objectContaining({ identifier: emailAddress }));
            const { customer } = await adminClient.query(getCustomerWithUserDocument, { id: customerId });
            expect(customer?.user?.verified).toBe(true);
        });

        it(
            'throws for a Customer with no User',
            assertThrowsWithMessage(async () => {
                await shopClient.asAnonymousUser();
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
                    input: {
                        firstName: 'Guest',
                        lastName: 'AdminReset',
                        emailAddress: 'guest-admin-reset@test.com',
                    },
                });
                setCustomerForOrderGuard.assertSuccess(setCustomerForOrder);

                await adminClient.query(requestCustomerPasswordResetDocument, {
                    id: setCustomerForOrder.customer!.id,
                });
            }, 'This Customer has no user account'),
        );

        it(
            'throws for a User with no native authentication method',
            assertThrowsWithMessage(async () => {
                const emailAddress = 'external-only-admin-reset@test.com';
                const customerId = await createCustomer(emailAddress, 'test-password');
                const methods = server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(NativeAuthenticationMethod);
                const method = await methods
                    .createQueryBuilder('method')
                    .innerJoin('method.user', 'user')
                    .where('user.identifier = :identifier', { identifier: emailAddress })
                    .getOneOrFail();
                await methods.delete(method.id);

                await adminClient.query(requestCustomerPasswordResetDocument, { id: customerId });
            }, 'A password cannot be set for a User with no native authentication method'),
        );

        it(
            'throws when the Shop API has no NativeAuthenticationStrategy',
            assertThrowsWithMessage(async () => {
                const customerId = await createCustomer(
                    'no-native-strategy-admin-reset@test.com',
                    'test-password',
                );
                const { authOptions } = server.app.get(ConfigService);
                const shopStrategies = authOptions.shopAuthenticationStrategy;
                authOptions.shopAuthenticationStrategy = [];
                try {
                    await adminClient.query(requestCustomerPasswordResetDocument, { id: customerId });
                } finally {
                    authOptions.shopAuthenticationStrategy = shopStrategies;
                }
            }, 'The Shop API has no NativeAuthenticationStrategy, so a Customer cannot reset their password'),
        );

        it(
            'throws for an unknown Customer',
            assertThrowsWithMessage(async () => {
                await adminClient.query(requestCustomerPasswordResetDocument, { id: 'T_999' });
            }, 'No Customer with the id "999" could be found'),
        );

        it('is refused without the UpdateCustomer permission', async () => {
            const customerId = await createCustomer('permission-admin-reset@test.com', 'test-password');
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'read-only-customers-reset',
                    description: 'Read-only customers',
                    permissions: [Permission.ReadCustomer],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    emailAddress: 'read-only-reset-admin@test.com',
                    firstName: 'Read',
                    lastName: 'Only',
                    password: 'test-password',
                    roleAssignments: [
                        { roleId: createRole.id, scope: { kind: OwnerKind.STORE, storeId: 'T_1' } },
                    ],
                },
            });

            await adminClient.asUserWithCredentials('read-only-reset-admin@test.com', 'test-password');
            try {
                await expect(
                    adminClient.query(requestCustomerPasswordResetDocument, { id: customerId }),
                ).rejects.toThrow('You are not currently authorized to perform this action');
            } finally {
                await adminClient.asSuperAdmin();
            }
        });
    });
});

const createCustomerPoolDocument = graphql(`
    mutation CreateCustomerPoolForVerify($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
        }
    }
`);
