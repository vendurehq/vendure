/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    AccountRegistrationEvent,
    CustomerService,
    CustomerStore,
    CustomerStoreLinkService,
    EventBus,
    mergeConfig,
    Order,
    OrderPlacedEvent,
    RequestContextService,
    StoreLinkEvent,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ResultOf } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-admin';
import {
    addCustomersToGroupDocument,
    createAddressDocument,
    createAdministratorDocument,
    createCustomerDocument,
    createCustomerGroupDocument,
    createRoleDocument,
    deleteCustomerDocument,
    getCustomerGroupDocument,
    getCustomerListDocument,
    MeDocument,
    removeCustomersFromGroupDocument,
    updateAddressDocument,
    updateCustomerDocument,
} from './graphql/shared-definitions';
import {
    deleteAddressDocument,
    registerAccountDocument,
    verifyEmailDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';
type CustomerListItem = ResultOf<typeof getCustomerListDocument>['customers']['items'][number];

const SECOND_CHANNEL_TOKEN = 'second_channel_token';
const THIRD_CHANNEL_TOKEN = 'third_channel_token';
const STORE_ADMIN = { emailAddress: 'store-admin@test.com', password: 'test-password' };
const POOL_ADMIN = { emailAddress: 'pool-admin@test.com', password: 'test-password' };
const STORE_PERMISSIONS = [
    Permission.CreateCustomer,
    Permission.ReadCustomer,
    Permission.UpdateCustomer,
    Permission.DeleteCustomer,
    Permission.ReadCustomerGroup,
    Permission.UpdateCustomerGroup,
];

describe('Customers linked to Stores', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: { Customer: [{ name: 'storeNote', type: 'string', scope: 'store' }] },
        }),
    );
    let firstCustomer: CustomerListItem;
    let secondCustomer: CustomerListItem;
    let thirdCustomer: CustomerListItem;
    const numberOfCustomers = 3;
    let customerGroupId: string;
    let createdCustomerId: string;

    async function addStore(code: string, token: string) {
        const { storeId } = await createStore(adminClient, {
            code,
            token,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.GBP,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        return storeId;
    }

    async function asAdmin(credentials: { emailAddress: string; password: string } | 'superadmin') {
        if (credentials === 'superadmin') {
            await adminClient.asSuperAdmin();
        } else {
            await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
        }
        adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
    }

    async function listedEmails() {
        const { customers } = await adminClient.query(getCustomerListDocument);
        return customers.items.map(customer => customer.emailAddress);
    }

    /** The database id of the Store whose SalesChannel has the given token. */
    async function storeIdOfToken(token: string) {
        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: token });
        return ctx.storeId;
    }

    /** Whether the Customer is linked to the Store of the SalesChannel with the given token. */
    async function isLinked(customerId: string, token: string) {
        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN });
        return server.app
            .get(CustomerStoreLinkService)
            .isLinked(ctx, customerId.replace('T_', ''), await storeIdOfToken(token));
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: numberOfCustomers,
        });
        await adminClient.asSuperAdmin();

        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { take: numberOfCustomers },
        });
        [firstCustomer, secondCustomer, thirdCustomer] = customers.items;

        const secondChannelId = await addStore('second-channel', SECOND_CHANNEL_TOKEN);
        await addStore('third-channel', THIRD_CHANNEL_TOKEN);

        const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
            input: { name: 'TestGroup' },
        });
        customerGroupId = createCustomerGroup.id;

        for (const [code, admin, permissions] of [
            ['store-customers', STORE_ADMIN, STORE_PERMISSIONS],
            [
                'pool-customers',
                POOL_ADMIN,
                [...STORE_PERMISSIONS, Permission.ReadPoolCustomers, Permission.UpdatePoolCustomers],
            ],
        ] as const) {
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: { code, description: code, permissions: [...permissions] },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    ...admin,
                    firstName: code,
                    lastName: 'Admin',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(secondChannelId) }],
                },
            });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('Address manipulation', () => {
        beforeAll(() => asAdmin(STORE_ADMIN));

        it(
            'throws when updating an address of a Customer not linked to the Store',
            assertThrowsWithMessage(async () => {
                await adminClient.query(updateAddressDocument, {
                    input: { id: 'T_1', streetLine1: 'Dummy street' },
                });
            }, 'No Address with the id "1" could be found'),
        );

        it(
            'throws when creating an address for a Customer not linked to the Store',
            assertThrowsWithMessage(async () => {
                await adminClient.query(createAddressDocument, {
                    id: firstCustomer.id,
                    input: { streetLine1: 'Dummy street', countryCode: 'BE' },
                });
            }, 'No Customer with the id "1" could be found'),
        );

        it(
            'throws when deleting an address of a Customer not linked to the Store',
            assertThrowsWithMessage(async () => {
                await adminClient.query(deleteAddressDocument, { id: 'T_1' });
            }, 'No Address with the id "1" could be found'),
        );
    });

    describe('Customer manipulation', () => {
        it(
            'throws when deleting a Customer not linked to the Store',
            assertThrowsWithMessage(async () => {
                await asAdmin(STORE_ADMIN);
                await adminClient.query(deleteCustomerDocument, { id: firstCustomer.id });
            }, 'No Customer with the id "1" could be found'),
        );

        it(
            'throws when updating a Customer not linked to the Store',
            assertThrowsWithMessage(async () => {
                await asAdmin(STORE_ADMIN);
                await adminClient.query(updateCustomerDocument, {
                    input: { id: firstCustomer.id, firstName: 'John', lastName: 'Doe' },
                });
            }, 'No Customer with the id "1" could be found'),
        );

        it('links a Customer created in a Store to that Store only', async () => {
            await asAdmin(STORE_ADMIN);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'John', lastName: 'Doe', emailAddress: 'john.doe@test.com' },
            });
            createdCustomerId = (createCustomer as { id: string }).id;

            expect(await isLinked(createdCustomerId, SECOND_CHANNEL_TOKEN)).toBe(true);
            expect(await isLinked(createdCustomerId, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBe(false);
        });

        it('a Store admin sees only the Customers linked to the Store', async () => {
            await asAdmin(STORE_ADMIN);
            expect(await listedEmails()).toEqual(['john.doe@test.com']);
        });

        it('ReadPoolCustomers shows every Customer of the pool', async () => {
            await asAdmin(POOL_ADMIN);
            expect(await listedEmails()).toHaveLength(numberOfCustomers + 1);
        });

        it('a global context lists every Customer', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            expect(await listedEmails()).toHaveLength(numberOfCustomers + 1);
        });

        it('creating a Customer with an email address of the pool needs ReadPoolCustomers', async () => {
            // Linking would reveal a Customer of another Store to an administrator of this Store
            await asAdmin(STORE_ADMIN);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'A', lastName: 'B', emailAddress: firstCustomer.emailAddress },
            });

            expect(createCustomer).toEqual(
                expect.objectContaining({ errorCode: 'EMAIL_ADDRESS_CONFLICT_ERROR' }),
            );
            expect(await isLinked(firstCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(false);
        });

        it('creating a Customer with an email address of the pool links it without changing its profile', async () => {
            await asAdmin(POOL_ADMIN);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: {
                    firstName: firstCustomer.firstName + '_new',
                    lastName: firstCustomer.lastName + '_new',
                    emailAddress: firstCustomer.emailAddress,
                },
            });

            expect(createCustomer).toEqual(
                expect.objectContaining({
                    id: firstCustomer.id,
                    firstName: firstCustomer.firstName,
                    lastName: firstCustomer.lastName,
                }),
            );
            expect(await isLinked(firstCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(true);
            await asAdmin(STORE_ADMIN);
            expect(await listedEmails()).toContain(firstCustomer.emailAddress);
        });

        it('creating a Customer which is linked to the Store already is an email address conflict', async () => {
            await asAdmin(STORE_ADMIN);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'A', lastName: 'B', emailAddress: firstCustomer.emailAddress },
            });
            expect(createCustomer).toEqual(
                expect.objectContaining({ errorCode: 'EMAIL_ADDRESS_CONFLICT_ERROR' }),
            );
        });
    });

    describe('email address changes', () => {
        it('are allowed for a Customer linked to the active Store only', async () => {
            await asAdmin(STORE_ADMIN);
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: createdCustomerId, emailAddress: 'john.doe.renamed@test.com' },
            });
            expect(updateCustomer).toEqual(
                expect.objectContaining({ emailAddress: 'john.doe.renamed@test.com' }),
            );
        });

        it(
            'are refused without UpdatePoolCustomers for a Customer also linked to another Store',
            assertThrowsWithMessage(async () => {
                // The first Customer is linked to the default Store and to this one
                await asAdmin(STORE_ADMIN);
                await adminClient.query(updateCustomerDocument, {
                    input: { id: firstCustomer.id, emailAddress: 'first.renamed@test.com' },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it('are allowed with UpdatePoolCustomers', async () => {
            await asAdmin(POOL_ADMIN);
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: firstCustomer.id, emailAddress: 'first.renamed@test.com' },
            });
            expect(updateCustomer).toEqual(
                expect.objectContaining({ emailAddress: 'first.renamed@test.com' }),
            );
            firstCustomer = { ...firstCustomer, emailAddress: 'first.renamed@test.com' };
        });
    });

    // The first Customer is linked to the default Store and to this one
    describe('Customers shared with other Stores', () => {
        it(
            'cannot be edited without UpdatePoolCustomers',
            assertThrowsWithMessage(async () => {
                await asAdmin(STORE_ADMIN);
                await adminClient.query(updateCustomerDocument, {
                    input: { id: firstCustomer.id, firstName: 'Changed' },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it(
            'cannot get an address without UpdatePoolCustomers',
            assertThrowsWithMessage(async () => {
                await asAdmin(STORE_ADMIN);
                await adminClient.query(createAddressDocument, {
                    id: firstCustomer.id,
                    input: { streetLine1: 'Dummy street', countryCode: 'BE' },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it("Store-scoped custom fields can be edited with the Store's UpdateCustomer", async () => {
            // They are stored on the link to this Store, not shared with the pool
            await asAdmin(STORE_ADMIN);
            const { updateCustomer } = await adminClient.query(UPDATE_STORE_NOTE, {
                input: { id: firstCustomer.id, customFields: { storeNote: 'second store note' } },
            });
            expect(updateCustomer.customFields.storeNote).toBe('second store note');

            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { customer } = await adminClient.query(GET_STORE_NOTE, { id: firstCustomer.id });
            expect(customer!.customFields.storeNote).toBeNull();
        });

        it(
            'cannot have a Store-scoped and a shared field edited together without UpdatePoolCustomers',
            assertThrowsWithMessage(async () => {
                await asAdmin(STORE_ADMIN);
                await adminClient.query(UPDATE_STORE_NOTE, {
                    input: { id: firstCustomer.id, firstName: 'X', customFields: { storeNote: 'x' } },
                });
            }, 'You are not currently authorized to perform this action'),
        );

        it('can be edited with UpdatePoolCustomers', async () => {
            await asAdmin(POOL_ADMIN);
            const { updateCustomer } = await adminClient.query(updateCustomerDocument, {
                input: { id: firstCustomer.id, firstName: 'Changed' },
            });
            expect(updateCustomer).toEqual(expect.objectContaining({ firstName: 'Changed' }));
        });

        it('are only unlinked from the Store when a Store admin deletes them', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Sha', lastName: 'Red', emailAddress: 'shared@test.com' },
                password: 'test',
            });
            const sharedId = (createCustomer as { id: string }).id;
            await asAdmin(POOL_ADMIN);
            await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Sha', lastName: 'Red', emailAddress: 'shared@test.com' },
            });
            expect(await isLinked(sharedId, SECOND_CHANNEL_TOKEN)).toBe(true);

            await asAdmin(STORE_ADMIN);
            const { deleteCustomer } = await adminClient.query(DELETE_CUSTOMER_WITH_MESSAGE, {
                id: sharedId,
            });

            expect(deleteCustomer.result).toBe(DeletionResult.DELETED);
            expect(deleteCustomer.message).toBe(
                'The Customer was removed from this Store only, because other Stores of its customer pool share it',
            );
            expect(await isLinked(sharedId, SECOND_CHANNEL_TOKEN)).toBe(false);
            expect(await isLinked(sharedId, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBe(true);
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const customer = await server.app
                .get(CustomerService)
                .findOne(ctx, sharedId.replace('T_', ''), ['user']);
            expect(customer?.deletedAt).toBeNull();
            expect(customer?.user?.deletedAt).toBeNull();
        });
    });

    describe('Shop API', () => {
        it('links a Customer which signs in at another Store of its pool', async () => {
            expect(await isLinked(secondCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(false);
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asUserWithCredentials(secondCustomer.emailAddress, 'test');

            // The link immediately grants Authenticated in the Store. The token is set after the
            // login, which pins the client to the user's only Store.
            shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            const { me } = await shopClient.query(MeDocument);

            expect(me?.identifier).toBe(secondCustomer.emailAddress);
            expect(await isLinked(secondCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(true);
        });

        it('links a newly registered Customer to the Store once it is verified', async () => {
            let verificationToken: string | undefined;
            const subscription = server.app
                .get(EventBus)
                .ofType(AccountRegistrationEvent)
                .subscribe(event => {
                    verificationToken =
                        event.user.getNativeAuthenticationMethod().verificationToken ?? undefined;
                });
            shopClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);
            await shopClient.asAnonymousUser();
            await shopClient.query(registerAccountDocument, {
                input: { emailAddress: 'john.doe.2@test.com' },
            });
            await vi.waitFor(() => expect(verificationToken).toBeDefined());
            subscription.unsubscribe();

            await asAdmin(STORE_ADMIN);
            expect(await listedEmails()).not.toContain('john.doe.2@test.com');

            await shopClient.query(verifyEmailDocument, {
                token: verificationToken!,
                password: 'test-password',
            });
            expect(await listedEmails()).toContain('john.doe.2@test.com');
        });

        // https://github.com/vendurehq/vendure/issues/834
        it('handles concurrent links to a new Store', async () => {
            await shopClient.asUserWithCredentials(secondCustomer.emailAddress, 'test');
            shopClient.setSalesChannelToken(THIRD_CHANNEL_TOKEN);

            // Concurrent requests from a Customer not yet linked to the Store must not throw (#834):
            // an unhandled rejection here fails the test with the real error.
            await Promise.all([shopClient.query(MeDocument), shopClient.query(MeDocument)]);

            expect(await isLinked(secondCustomer.id, THIRD_CHANNEL_TOKEN)).toBe(true);
        });

        // A Customer holds Authenticated in the Stores it is linked to, so removing a link must
        // reach the Customer's cached session, not wait for sessionCacheTTL.
        it('evicts the cached session when the link to a Store is removed', async () => {
            await shopClient.asUserWithCredentials(secondCustomer.emailAddress, 'test');
            shopClient.setSalesChannelToken(THIRD_CHANNEL_TOKEN);
            const { me } = await shopClient.query(MeDocument);
            expect(me?.identifier).toBe(secondCustomer.emailAddress);

            // No API mutation removes a link; plugins do it through the service
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            await server.app
                .get(CustomerStoreLinkService)
                .unlinkFromStore(
                    ctx,
                    secondCustomer.id.replace('T_', ''),
                    await storeIdOfToken(THIRD_CHANNEL_TOKEN),
                );

            // The eviction runs after the transaction commits
            await vi.waitFor(
                async () => {
                    await expect(shopClient.query(MeDocument)).rejects.toThrow(
                        'You are not currently authorized',
                    );
                },
                { timeout: 2000, interval: 100 },
            );
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        // Customer links publish the StoreLinkEvent which every StoreLink publishes
        it('publishes a StoreLinkEvent of the CustomerStore link on link and unlink', async () => {
            const events: StoreLinkEvent[] = [];
            const subscription = server.app
                .get(EventBus)
                .ofType(StoreLinkEvent)
                .subscribe(event => events.push(event));
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const customerId = secondCustomer.id.replace('T_', '');
            const storeId = await storeIdOfToken(THIRD_CHANNEL_TOKEN);
            const linkService = server.app.get(CustomerStoreLinkService);
            await linkService.linkToStore(ctx, customerId, storeId);
            await linkService.unlinkFromStore(ctx, customerId, storeId);
            await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 2000, interval: 50 });
            subscription.unsubscribe();
            expect(events.map(e => [e.linkEntity, String(e.rootId), String(e.storeId), e.type])).toEqual([
                [CustomerStore, customerId, String(storeId), 'linked'],
                [CustomerStore, customerId, String(storeId), 'unlinked'],
            ]);
        });

        it('links the Customer of an order placed in a Store', async () => {
            expect(await isLinked(thirdCustomer.id, THIRD_CHANNEL_TOKEN)).toBe(false);
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: THIRD_CHANNEL_TOKEN });
            const order = new Order({
                id: 1,
                storeId: ctx.storeId,
                customerId: thirdCustomer.id.replace('T_', ''),
            });

            await server.app
                .get(EventBus)
                .publish(new OrderPlacedEvent('ArrangingPayment', 'PaymentSettled', ctx, order));

            await vi.waitFor(
                async () => expect(await isLinked(thirdCustomer.id, THIRD_CHANNEL_TOKEN)).toBe(true),
                {
                    timeout: 2000,
                    interval: 100,
                },
            );
        });

        // Shop API requests on Store 1 (the default Store) must never be global, so registering and
        // verifying a Customer on Store 1 links them to Store 1, and findOneByUserId enforces
        // Store 1 link membership.
        it('links a newly registered Customer on Store 1 (the default Store) to Store 1', async () => {
            let verificationToken: string | undefined;
            const subscription = server.app
                .get(EventBus)
                .ofType(AccountRegistrationEvent)
                .subscribe(event => {
                    verificationToken =
                        event.user.getNativeAuthenticationMethod().verificationToken ?? undefined;
                });
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await shopClient.asAnonymousUser();
            await shopClient.query(registerAccountDocument, {
                input: { emailAddress: 'store1-shop-customer@test.com' },
            });
            await vi.waitFor(() => expect(verificationToken).toBeDefined());
            subscription.unsubscribe();

            await shopClient.query(verifyEmailDocument, {
                token: verificationToken!,
                password: 'test-password',
            });

            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { customers } = await adminClient.query(getCustomerListDocument, {
                options: { filter: { emailAddress: { eq: 'store1-shop-customer@test.com' } } },
            });
            expect(customers.items).toHaveLength(1);
            const store1Customer = customers.items[0];
            expect(await isLinked(store1Customer.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toBe(true);

            // A Shop API context on Store 1 must have isGlobal === false and enforce link checks
            const shopCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'shop', salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN });
            expect(shopCtx.isGlobal).toBe(false);
            const customerService = server.app.get(CustomerService);
            // createdCustomerId is linked to SECOND_CHANNEL_TOKEN only, not Store 1
            const unlinkedCustomer = await customerService.findOne(
                await server.app.get(RequestContextService).create({ apiType: 'admin' }),
                createdCustomerId.replace('T_', ''),
                ['user'],
            );
            expect(
                await customerService.findOneByUserId(shopCtx, unlinkedCustomer!.user!.id),
            ).toBeUndefined();
        });

        it('links the Customer to event.order.storeId rather than event.ctx.store?.id', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const fourthToken = 'fourth_channel_token';
            const fourthStoreId = await addStore('fourth-channel', fourthToken);
            const rawFourthStoreId = fourthStoreId.replace('T_', '');

            expect(await isLinked(thirdCustomer.id, fourthToken)).toBe(false);
            expect(await isLinked(thirdCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(false);

            // Context is for SECOND_CHANNEL_TOKEN, while the Order belongs to fourthStoreId
            const otherStoreCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', salesChannelToken: SECOND_CHANNEL_TOKEN });
            const order = new Order({
                id: 2,
                storeId: rawFourthStoreId,
                customerId: thirdCustomer.id.replace('T_', ''),
            });

            await server.app
                .get(EventBus)
                .publish(new OrderPlacedEvent('ArrangingPayment', 'PaymentSettled', otherStoreCtx, order));

            await vi.waitFor(async () => expect(await isLinked(thirdCustomer.id, fourthToken)).toBe(true), {
                timeout: 2000,
                interval: 100,
            });
            // Must NOT have linked to the context's Store
            expect(await isLinked(thirdCustomer.id, SECOND_CHANNEL_TOKEN)).toBe(false);
        });

        it('rejects linking a Customer to a Store in a different CustomerPool', async () => {
            await adminClient.asSuperAdmin();
            // A CustomerPool is only available in a global context
            adminClient.setSalesChannelToken(null);
            const { createCustomerPool } = await adminClient.query(
                gql`
                    mutation CreateOtherPool($input: CreateCustomerPoolInput!) {
                        createCustomerPool(input: $input) {
                            id
                        }
                    }
                `,
                { input: { code: 'other-pool-for-link-guard' } },
            );
            const { storeId: otherPoolStoreId } = await createStore(adminClient, {
                code: 'other-pool-store',
                token: 'other-pool-store-token',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
                customerPoolId: createCustomerPool.id,
            });
            const rawOtherStoreId = otherPoolStoreId.replace('T_', '');
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });

            await expect(
                server.app
                    .get(CustomerStoreLinkService)
                    .linkToStore(ctx, thirdCustomer.id.replace('T_', ''), rawOtherStoreId),
            ).rejects.toThrow('error.store-link-other-pool');
            expect(await isLinked(thirdCustomer.id, 'other-pool-store-token')).toBe(false);
        });
    });

    describe('customer groups', () => {
        it('does not add a Customer not linked to the Store to a group', async () => {
            await asAdmin(STORE_ADMIN);
            await adminClient.query(addCustomersToGroupDocument, {
                groupId: customerGroupId,
                customerIds: [thirdCustomer.id],
            });

            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { customerGroup } = await adminClient.query(getCustomerGroupDocument, {
                id: customerGroupId,
            });
            expect(customerGroup!.customers.totalItems).toBe(0);
        });

        it("shows only the Customers linked to the Store in a group's members", async () => {
            await adminClient.asSuperAdmin();
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            await adminClient.query(addCustomersToGroupDocument, {
                groupId: customerGroupId,
                customerIds: [secondCustomer.id, thirdCustomer.id],
            });

            await asAdmin(STORE_ADMIN);
            const { customerGroup } = await adminClient.query(getCustomerGroupDocument, {
                id: customerGroupId,
            });
            expect(customerGroup!.customers.items.map(customer => customer.id)).toEqual([secondCustomer.id]);
        });

        it('ignores a Customer not linked to the Store when removing members', async () => {
            await asAdmin(STORE_ADMIN);
            await adminClient.query(removeCustomersFromGroupDocument, {
                groupId: customerGroupId,
                customerIds: [thirdCustomer.id],
            });
        });
    });
});

const UPDATE_STORE_NOTE = gql`
    mutation UpdateStoreNote($input: UpdateCustomerInput!) {
        updateCustomer(input: $input) {
            ... on Customer {
                id
                customFields {
                    storeNote
                }
            }
        }
    }
`;

const GET_STORE_NOTE = graphql(`
    query GetStoreNote($id: ID!) {
        customer(id: $id) {
            id
            customFields {
                storeNote
            }
        }
    }
`);

const DELETE_CUSTOMER_WITH_MESSAGE = graphql(`
    mutation DeleteCustomerWithMessage($id: ID!) {
        deleteCustomer(id: $id) {
            result
            message
        }
    }
`);
