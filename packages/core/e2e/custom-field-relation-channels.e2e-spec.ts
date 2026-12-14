// this file relies on definitions that are only available at runtime, therefore we use gql here.
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    Customer,
    mergeConfig,
    Order,
    OrderService,
    PaymentMethod,
    PriceList,
    Product,
    ProductVariant,
    Promotion,
    RequestContextService,
    ShippingMethod,
    StockLocation,
    StockLocationStore,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
import { storeScope } from './utils/role-scope';
import { listProductsInStores } from './utils/store-catalog-listing';

const SECOND_CHANNEL_TOKEN = 'relation-channels-second';

/**
 * Relation custom fields respect the Channel of the related entity, and in the Shop API, its
 * soft deletion and whether it is enabled.
 */
describe('Relation custom fields and Stores', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            customFields: {
                Product: [
                    { name: 'featured', type: 'relation', entity: Product },
                    { name: 'related', type: 'relation', entity: Product, list: true },
                    { name: 'featuredVariant', type: 'relation', entity: ProductVariant },
                    // An eager-loaded value must not bypass the Channel check.
                    { name: 'eagerVariant', type: 'relation', entity: ProductVariant, eager: true },
                    // An Owned entity which has no Channels
                    { name: 'priceList', type: 'relation', entity: PriceList, public: false },
                    { name: 'buyer', type: 'relation', entity: Customer, public: false },
                    // Scoped by the Store of the Order, not by its Channel rows
                    { name: 'order', type: 'relation', entity: Order, public: false },
                    // Scoped by owner, not by their Channel rows
                    { name: 'promotion', type: 'relation', entity: Promotion, public: false },
                    { name: 'shippingMethod', type: 'relation', entity: ShippingMethod, public: false },
                    { name: 'paymentMethod', type: 'relation', entity: PaymentMethod, public: false },
                    // The locations which serve the Store: owned, or assigned and enabled
                    { name: 'stockLocation', type: 'relation', entity: StockLocation, public: false },
                ],
            },
        }),
    );
    let secondChannelProductId: string;
    let secondStoreId: string;

    const updateProduct = (input: any) =>
        adminClient.query(
            gql`
                mutation ($input: UpdateProductInput!) {
                    updateProduct(input: $input) {
                        id
                    }
                }
            `,
            { input },
        );

    const getCustomFields = async (client: typeof adminClient, id: string) => {
        const { product } = await client.query(
            gql`
                query ($id: ID!) {
                    product(id: $id) {
                        customFields {
                            featured {
                                id
                            }
                            related {
                                id
                            }
                            featuredVariant {
                                id
                            }
                            eagerVariant {
                                id
                            }
                        }
                    }
                }
            `,
            { id },
        );
        return product.customFields;
    };

    async function inChannel<T>(client: typeof adminClient, token: string | null, fn: () => Promise<T>) {
        client.setSalesChannelToken(token);
        try {
            return await fn();
        } finally {
            client.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        ({ storeId: secondStoreId } = await createStore(adminClient, {
            code: 'second',
            token: SECOND_CHANNEL_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: true,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        const { createProduct } = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
            adminClient.query(gql`
                mutation {
                    createProduct(
                        input: {
                            translations: [
                                { languageCode: en, name: "Second", slug: "second", description: "" }
                            ]
                        }
                    ) {
                        id
                    }
                }
            `),
        );
        secondChannelProductId = createProduct.id;
        // The second Store owns the product, and the default Store lists it too. The products from
        // the CSV are only in the default Store.
        adminClient.setSalesChannelToken(null);
        await listProductsInStores(adminClient, [secondChannelProductId], ['T_1']);
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('writing', () => {
        it('rejects a single relation to an entity which is not in the active Store', async () => {
            await expect(
                inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    updateProduct({ id: secondChannelProductId, customFields: { featuredId: 'T_1' } }),
                ),
            ).rejects.toThrow(/No Product with the id "(T_)?1" could be found/);
        });

        it('rejects a list relation to an entity which is not in the active Store', async () => {
            await expect(
                inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    updateProduct({
                        id: secondChannelProductId,
                        customFields: { relatedIds: [secondChannelProductId, 'T_1'] },
                    }),
                ),
            ).rejects.toThrow(/No Product with the id "(T_)?1" could be found/);
        });

        it('allows a relation to an entity in the active Store', async () => {
            await updateProduct({ id: 'T_1', customFields: { featuredId: secondChannelProductId } });
            const cf = await getCustomFields(adminClient, 'T_1');
            expect(cf.featured).toEqual({ id: secondChannelProductId });
        });
    });

    describe('reading', () => {
        beforeAll(async () => {
            // Stored directly, as data written before relations were checked against the Channel.
            const id = secondChannelProductId.replace('T_', '');
            const dataSource = server.app.get(TransactionalConnection).rawConnection;
            await dataSource.getRepository(Product).update(id, {
                customFields: { featuredId: 1, eagerVariantId: 1, featuredVariantId: 1 },
            });
            await dataSource.createQueryBuilder().relation(Product, 'customFields.related').of(id).add(1);
        });

        it('does not return entities of another Store in the Admin API', async () => {
            const cf = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                getCustomFields(adminClient, secondChannelProductId),
            );
            expect(cf).toEqual({ featured: null, related: [], featuredVariant: null, eagerVariant: null });
        });

        it('does not return entities of another Store in the Shop API', async () => {
            const cf = await inChannel(shopClient, SECOND_CHANNEL_TOKEN, () =>
                getCustomFields(shopClient, secondChannelProductId),
            );
            expect(cf).toEqual({ featured: null, related: [], featuredVariant: null, eagerVariant: null });
        });

        // The list query joins relation custom fields, so these values arrive pre-loaded.
        it('filters pre-loaded values in a list query', async () => {
            const { products } = await inChannel(shopClient, SECOND_CHANNEL_TOKEN, () =>
                shopClient.query(gql`
                    {
                        products {
                            items {
                                id
                                customFields {
                                    featured {
                                        id
                                    }
                                    related {
                                        id
                                    }
                                    eagerVariant {
                                        id
                                    }
                                }
                            }
                        }
                    }
                `),
            );
            const item = products.items.find((p: any) => p.id === secondChannelProductId);
            expect(item.customFields).toEqual({ featured: null, related: [], eagerVariant: null });
        });

        it('returns them in the Store they belong to', async () => {
            const cf = await getCustomFields(adminClient, secondChannelProductId);
            expect(cf.featured).toEqual({ id: 'T_1' });
            expect(cf.eagerVariant).toEqual({ id: 'T_1' });
            expect(cf.related).toEqual([{ id: 'T_1' }]);
        });
    });

    describe('Shop API visibility', () => {
        it('does not return a soft-deleted Product', async () => {
            await updateProduct({ id: 'T_2', customFields: { featuredId: 'T_3' } });
            await adminClient.query(gql`
                mutation {
                    deleteProduct(id: "T_3") {
                        result
                    }
                }
            `);
            expect((await getCustomFields(shopClient, 'T_2')).featured).toBeNull();
            // The Admin API still returns it.
            expect((await getCustomFields(adminClient, 'T_2')).featured).toEqual({ id: 'T_3' });
        });

        it('does not return a disabled ProductVariant', async () => {
            await updateProduct({ id: 'T_2', customFields: { featuredVariantId: 'T_1' } });
            expect((await getCustomFields(shopClient, 'T_2')).featuredVariant).toEqual({ id: 'T_1' });
            await adminClient.query(gql`
                mutation {
                    updateProductVariants(input: [{ id: "T_1", enabled: false }]) {
                        id
                    }
                }
            `);
            expect((await getCustomFields(shopClient, 'T_2')).featuredVariant).toBeNull();
            expect((await getCustomFields(adminClient, 'T_2')).featuredVariant).toEqual({ id: 'T_1' });
        });
    });

    // v4 channels review #16: an Owned entity without Channels, such as a PriceList, is limited to
    // the global ones and the Store's own, and a Customer to those the administrator may see
    describe('Owned entities and Customers', () => {
        const storeAdmin = { emailAddress: 'relation-store-admin@test.com', password: 'test' };
        let secondPriceListId: string;
        let thirdPriceListId: string;

        const createPriceList = (code: string) =>
            adminClient
                .query(
                    gql`
                        mutation ($input: CreatePriceListInput!) {
                            createPriceList(input: $input) {
                                id
                            }
                        }
                    `,
                    { input: { name: code, code, currencyCode: CurrencyCode.USD } },
                )
                .then(result => result.createPriceList.id as string);

        const getOwnedFields = async (id: string) => {
            const { product } = await adminClient.query(
                gql`
                    query ($id: ID!) {
                        product(id: $id) {
                            customFields {
                                priceList {
                                    id
                                }
                                buyer {
                                    id
                                }
                            }
                        }
                    }
                `,
                { id },
            );
            return product.customFields;
        };

        beforeAll(async () => {
            await createStore(adminClient, {
                code: 'third',
                token: 'relation-channels-third',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            secondPriceListId = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                createPriceList('relation-second'),
            );
            thirdPriceListId = await inChannel(adminClient, 'relation-channels-third', () =>
                createPriceList('relation-third'),
            );
            // Roles and Administrators are managed in a global context
            adminClient.setSalesChannelToken(null);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'relation-store-catalog',
                    description: '',
                    permissions: [Permission.ReadCatalog, Permission.UpdateCatalog, Permission.ReadCustomer],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Store',
                    lastName: 'Admin',
                    ...storeAdmin,
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(secondStoreId) }],
                },
            });
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        });

        it('rejects a relation to a PriceList of another Store', async () => {
            await expect(
                inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    updateProduct({
                        id: secondChannelProductId,
                        customFields: { priceListId: thirdPriceListId },
                    }),
                ),
            ).rejects.toThrow(/No PriceList with the id/);
            await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                updateProduct({
                    id: secondChannelProductId,
                    customFields: { priceListId: secondPriceListId },
                }),
            );
            const cf = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                getOwnedFields(secondChannelProductId),
            );
            expect(cf.priceList).toEqual({ id: secondPriceListId });
        });

        it('does not return a PriceList of another Store', async () => {
            // A global context may link any owner's PriceList
            const globalCf = await inChannel(adminClient, null, async () => {
                await updateProduct({
                    id: secondChannelProductId,
                    customFields: { priceListId: thirdPriceListId },
                });
                return getOwnedFields(secondChannelProductId);
            });
            expect(globalCf.priceList).toEqual({ id: thirdPriceListId });
            const cf = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                getOwnedFields(secondChannelProductId),
            );
            expect(cf.priceList).toBeNull();
        });

        // Promotions, ShippingMethods and PaymentMethods are scoped by owner, as a PriceList is
        describe.each([
            {
                field: 'promotion',
                entityName: 'Promotion',
                create: (code: string) =>
                    adminClient
                        .query(
                            gql`
                                mutation ($input: CreatePromotionInput!) {
                                    createPromotion(input: $input) {
                                        ... on Promotion {
                                            id
                                        }
                                        ... on ErrorResult {
                                            message
                                        }
                                    }
                                }
                            `,
                            {
                                input: {
                                    enabled: true,
                                    couponCode: code,
                                    conditions: [],
                                    actions: [
                                        {
                                            code: 'order_percentage_discount',
                                            arguments: [{ name: 'discount', value: '10' }],
                                        },
                                    ],
                                    translations: [{ languageCode: LanguageCode.en, name: code }],
                                },
                            },
                        )
                        .then(result => {
                            if (!result.createPromotion.id) {
                                throw new Error(result.createPromotion.message);
                            }
                            return result.createPromotion.id as string;
                        }),
            },
            {
                field: 'shippingMethod',
                entityName: 'ShippingMethod',
                create: (code: string) =>
                    adminClient
                        .query(
                            gql`
                                mutation ($input: CreateShippingMethodInput!) {
                                    createShippingMethod(input: $input) {
                                        id
                                    }
                                }
                            `,
                            {
                                input: {
                                    code,
                                    fulfillmentHandler: 'manual-fulfillment',
                                    checker: {
                                        code: 'default-shipping-eligibility-checker',
                                        arguments: [{ name: 'orderMinimum', value: '0' }],
                                    },
                                    calculator: {
                                        code: 'default-shipping-calculator',
                                        arguments: [
                                            { name: 'rate', value: '500' },
                                            { name: 'includesTax', value: 'auto' },
                                            { name: 'taxRate', value: '0' },
                                        ],
                                    },
                                    translations: [
                                        { languageCode: LanguageCode.en, name: code, description: '' },
                                    ],
                                },
                            },
                        )
                        .then(result => result.createShippingMethod.id as string),
            },
            {
                field: 'paymentMethod',
                entityName: 'PaymentMethod',
                create: (code: string) =>
                    adminClient
                        .query(
                            gql`
                                mutation ($input: CreatePaymentMethodInput!) {
                                    createPaymentMethod(input: $input) {
                                        id
                                    }
                                }
                            `,
                            {
                                input: {
                                    code,
                                    enabled: true,
                                    handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                                    translations: [{ languageCode: LanguageCode.en, name: code }],
                                },
                            },
                        )
                        .then(result => result.createPaymentMethod.id as string),
            },
        ])('$entityName', ({ field, entityName, create }) => {
            let secondId: string;
            let thirdId: string;

            const getField = async () => {
                const { product } = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    adminClient.query(
                        gql`
                            query ($id: ID!) {
                                product(id: $id) {
                                    customFields {
                                        ${field} {
                                            id
                                        }
                                    }
                                }
                            }
                        `,
                        { id: secondChannelProductId },
                    ),
                );
                return product.customFields[field];
            };

            beforeAll(async () => {
                secondId = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    create(`relation-second-${field}`),
                );
                thirdId = await inChannel(adminClient, 'relation-channels-third', () =>
                    create(`relation-third-${field}`),
                );
            });

            it('links only one of the Store', async () => {
                await expect(
                    inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                        updateProduct({
                            id: secondChannelProductId,
                            customFields: { [`${field}Id`]: thirdId },
                        }),
                    ),
                ).rejects.toThrow(new RegExp(`No ${entityName} with the id`));
                await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    updateProduct({ id: secondChannelProductId, customFields: { [`${field}Id`]: secondId } }),
                );
                expect(await getField()).toEqual({ id: secondId });
            });

            it('does not return one of another Store', async () => {
                // A global context may link any owner's
                await inChannel(adminClient, null, () =>
                    updateProduct({
                        id: secondChannelProductId,
                        customFields: { [`${field}Id`]: thirdId },
                    }),
                );
                expect(await getField()).toBeNull();
            });
        });

        it('links a StockLocation of another Store only while its assignment is enabled', async () => {
            const { createStockLocation } = await inChannel(adminClient, 'relation-channels-third', () =>
                adminClient.query(gql`
                    mutation {
                        createStockLocation(input: { name: "Third warehouse" }) {
                            id
                        }
                    }
                `),
            );
            const locationId: string = createStockLocation.id;
            const assignments = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(StockLocationStore);
            const row = {
                stockLocationId: locationId.replace('T_', ''),
                storeId: secondStoreId.replace('T_', ''),
            };
            await assignments.insert({ ...row, enabled: false });
            const link = () =>
                inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    updateProduct({
                        id: secondChannelProductId,
                        customFields: { stockLocationId: locationId },
                    }),
                );
            await expect(link()).rejects.toThrow(/No StockLocation with the id/);
            await assignments.update(row, { enabled: true });
            await link();
        });

        it('does not let a Store administrator see or link a Customer who is not linked to the Store', async () => {
            // The Customer of the CSV fixture is linked to the default Store only
            await updateProduct({ id: secondChannelProductId, customFields: { buyerId: 'T_1' } });
            expect((await getOwnedFields(secondChannelProductId)).buyer).toEqual({ id: 'T_1' });

            await adminClient.asUserWithCredentials(storeAdmin.emailAddress, storeAdmin.password);
            try {
                const cf = await inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                    getOwnedFields(secondChannelProductId),
                );
                expect(cf.buyer).toBeNull();
                await expect(
                    inChannel(adminClient, SECOND_CHANNEL_TOKEN, () =>
                        updateProduct({ id: secondChannelProductId, customFields: { buyerId: 'T_1' } }),
                    ),
                ).rejects.toThrow(/No Customer with the id/);
            } finally {
                await adminClient.asSuperAdmin();
            }
        });
    });

    // Every Order also has a row for the default Channel, so a relation scoped by the Order's
    // Channels let the default Store link and read the Orders of every Store
    describe('Orders', () => {
        const defaultStoreAdmin = { emailAddress: 'relation-default-admin@test.com', password: 'test' };
        let defaultOrderId: string;
        let secondOrderId: string;
        let defaultStoreProductId: string;

        const getOrderField = async (id: string) => {
            const { product } = await adminClient.query(
                gql`
                    query ($id: ID!) {
                        product(id: $id) {
                            customFields {
                                order {
                                    id
                                }
                            }
                        }
                    }
                `,
                { id },
            );
            return product.customFields.order;
        };

        async function createOrder(token: string): Promise<string> {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', salesChannelToken: token });
            const order = await server.app.get(OrderService).create(ctx);
            return `T_${order.id}`;
        }

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            defaultOrderId = await createOrder(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            secondOrderId = await createOrder(SECOND_CHANNEL_TOKEN);
            const { createRole } = await adminClient.query(createRoleDocument, {
                input: {
                    code: 'relation-default-orders',
                    description: '',
                    permissions: [
                        Permission.CreateCatalog,
                        Permission.ReadCatalog,
                        Permission.UpdateCatalog,
                        Permission.ReadOrder,
                    ],
                },
            });
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Default',
                    lastName: 'Admin',
                    ...defaultStoreAdmin,
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope('T_1') }],
                },
            });
            await adminClient.asUserWithCredentials(
                defaultStoreAdmin.emailAddress,
                defaultStoreAdmin.password,
            );
            // The CSV products are global, so the administrator relates its own Store's Product
            const { createProduct } = await adminClient.query(gql`
                mutation {
                    createProduct(
                        input: {
                            translations: [
                                { languageCode: en, name: "Default", slug: "default-own", description: "" }
                            ]
                        }
                    ) {
                        id
                    }
                }
            `);
            defaultStoreProductId = createProduct.id;
        });

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        it('does not let a default Store administrator link an Order of another Store', async () => {
            await expect(
                updateProduct({ id: defaultStoreProductId, customFields: { orderId: secondOrderId } }),
            ).rejects.toThrow(/No Order with the id/);
            await updateProduct({ id: defaultStoreProductId, customFields: { orderId: defaultOrderId } });
            expect(await getOrderField(defaultStoreProductId)).toEqual({ id: defaultOrderId });
        });

        it('does not return an Order of another Store to a default Store administrator', async () => {
            // Stored directly, as data written before relations were checked against the Store
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Product)
                .update(defaultStoreProductId.replace('T_', ''), {
                    customFields: { orderId: Number(secondOrderId.replace('T_', '')) },
                });
            expect(await getOrderField(defaultStoreProductId)).toBeNull();
        });
    });
});
