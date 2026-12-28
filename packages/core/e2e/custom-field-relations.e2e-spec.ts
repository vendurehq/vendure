// this file relies on defintions that are only available at runtime, therefore we still use gql here.

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    assertFound,
    Asset,
    Collection,
    Country,
    CountryEvent,
    CustomerService,
    CustomFields,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    EventBus,
    Facet,
    FacetValue,
    ID,
    LanguageCode,
    Logger,
    manualFulfillmentHandler,
    mergeConfig,
    OrderService,
    PaymentMethodEvent,
    Product,
    productIdCollectionFilter,
    ProductOption,
    ProductOptionGroup,
    ProductVariant,
    ProvinceService,
    Region,
    RequestContext,
    RequestContextService,
    ShippingMethod,
    StockLocationEvent,
    TaxCategoryEvent,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { firstValueFrom } from 'rxjs';
import { Repository } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { TestPlugin1636_1664 } from './fixtures/test-plugins/issue-1636-1664/issue-1636-1664-plugin';
import { PluginIssue2453 } from './fixtures/test-plugins/issue-2453/plugin-issue2453';
import { TestCustomEntity, WithCustomEntity } from './fixtures/test-plugins/with-custom-entity';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { sortById } from './utils/test-order-utils';

const entitiesWithCustomFields: Array<keyof CustomFields> = [
    'Address',
    'Administrator',
    'Asset',
    'Collection',
    'Customer',
    'CustomerGroup',
    'Facet',
    'FacetValue',
    'Fulfillment',
    'GlobalSettings',
    'Order',
    'OrderLine',
    'PaymentMethod',
    'Product',
    'ProductOption',
    'ProductOptionGroup',
    'ProductVariant',
    'Promotion',
    'Region',
    'Role',
    'Seller',
    'ShippingMethod',
    'Store',
    'StockLocation',
    'TaxCategory',
    'TaxRate',
    'User',
    'Zone',
];

const customFieldConfig: CustomFields = {};
for (const entity of entitiesWithCustomFields) {
    customFieldConfig[entity] = [
        { name: 'primitive', type: 'string', list: false, defaultValue: 'test' },
        { name: 'single', type: 'relation', entity: Asset, graphQLType: 'Asset', list: false },
        { name: 'multi', type: 'relation', entity: Asset, graphQLType: 'Asset', list: true },
    ];
}
customFieldConfig.Product?.push(
    // https://github.com/vendurehq/vendure/issues/5448
    { name: 'cfCollection', type: 'relation', entity: Collection, list: false, index: true },
    { name: 'cfCountry', type: 'relation', entity: Country, list: false },
    { name: 'cfFacetValue', type: 'relation', entity: FacetValue, list: false },
    { name: 'cfFacet', type: 'relation', entity: Facet, list: false },
    { name: 'cfProductOptionGroup', type: 'relation', entity: ProductOptionGroup, list: false },
    { name: 'cfProductOption', type: 'relation', entity: ProductOption, list: false },
    { name: 'cfProductVariant', type: 'relation', entity: ProductVariant, list: false },
    { name: 'cfProduct', type: 'relation', entity: Product, list: false },
    { name: 'cfShippingMethod', type: 'relation', entity: ShippingMethod, list: false },
    { name: 'cfInternalAsset', type: 'relation', entity: Asset, list: false, internal: true },
);
customFieldConfig.ProductVariant?.push(
    {
        name: 'cfRelatedProducts',
        type: 'relation',
        entity: Product,
        list: true,
        internal: false,
        public: true,
    },
    { name: 'cfEagerProduct', type: 'relation', entity: Product, list: false, eager: true },
);

const customConfig = mergeConfig(testConfig(), {
    paymentOptions: {
        paymentMethodHandlers: [testSuccessfulPaymentMethod],
    },
    dbConnectionOptions: {
        timezone: 'Z',
    },
    customFields: customFieldConfig,
    plugins: [TestPlugin1636_1664, WithCustomEntity, PluginIssue2453],
});

describe('Custom field relations', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(customConfig);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // https://github.com/vendurehq/vendure/issues/5448
    it('registers a non-unique index on the id column of an indexed single relation field', () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const productMetadata = connection.getMetadata(Product);
        const indexedCustomFields = productMetadata.indices.filter(
            index =>
                index.columns.length === 1 && index.columns[0].propertyPath === 'customFields.cfCollectionId',
        );

        expect(indexedCustomFields).toHaveLength(1);
        expect(indexedCustomFields[0].isUnique).toBe(false);
    });

    it('customFieldConfig query returns entity and scalar fields', async () => {
        const { globalSettings } = await adminClient.query(gql`
            query {
                globalSettings {
                    serverConfig {
                        customFieldConfig {
                            Customer {
                                ... on RelationCustomFieldConfig {
                                    name
                                    entity
                                    scalarFields
                                }
                            }
                        }
                    }
                }
            }
        `);

        const single = globalSettings.serverConfig.customFieldConfig.Customer[1];
        expect(single.entity).toBe('Asset');
        expect(single.scalarFields).toEqual([
            'id',
            'createdAt',
            'updatedAt',
            'languageCode',
            'name',
            'type',
            'fileSize',
            'mimeType',
            'width',
            'height',
            'source',
            'preview',
        ]);
    });

    describe('special data resolution', () => {
        let productId: string;
        const productCustomFieldRelationsSelection = `
        id
        customFields {
            cfCollection {
                languageCode
                name
            }
            cfCountry {
                languageCode
                name
            }
            cfFacetValue {
                languageCode
                name
            }
            cfFacet {
                languageCode
                name
            }
            cfProductOptionGroup {
                languageCode
                name
            }
            cfProductOption {
                languageCode
                name
            }
            cfProductVariant {
                languageCode
                name
            }
            cfProduct {
                languageCode
                name
            }
            cfShippingMethod {
                languageCode
                name
            }
        }`;

        function assertTranslatableCustomFieldValues(product: { customFields: any }) {
            expect(product.customFields.cfCollection).toEqual({
                languageCode: 'en',
                name: '__root_collection__',
            });
            expect(product.customFields.cfCountry).toEqual({ languageCode: 'en', name: 'Australia' });
            expect(product.customFields.cfFacetValue).toEqual({
                languageCode: 'en',
                name: 'electronics',
            });
            expect(product.customFields.cfFacet).toEqual({ languageCode: 'en', name: 'category' });
            expect(product.customFields.cfProductOptionGroup).toEqual({
                languageCode: 'en',
                name: 'screen size',
            });
            expect(product.customFields.cfProductOption).toEqual({
                languageCode: 'en',
                name: '13 inch',
            });
            expect(product.customFields.cfProductVariant).toEqual({
                languageCode: 'en',
                name: 'Laptop 13 inch 8GB',
            });
            expect(product.customFields.cfProduct).toEqual({ languageCode: 'en', name: 'Laptop' });
            expect(product.customFields.cfShippingMethod).toEqual({
                languageCode: 'en',
                name: 'Standard Shipping',
            });
        }

        it('translatable entities get translated', async () => {
            const { createProduct } = await adminClient.query(gql`
                mutation {
                    createProduct(
                        input: {
                            translations: [
                                {
                                    languageCode: en
                                    name: "Test product"
                                    description: ""
                                    slug: "test-product"
                                }
                            ]
                            customFields: {
                                cfCollectionId: "T_1"
                                cfCountryId: "T_1"
                                cfFacetValueId: "T_1"
                                cfFacetId: "T_1"
                                cfProductOptionGroupId: "T_1"
                                cfProductOptionId: "T_1"
                                cfProductVariantId: "T_1"
                                cfProductId: "T_1"
                                cfShippingMethodId: "T_1"
                            }
                        }
                    ) { ${productCustomFieldRelationsSelection} }
                }
            `);

            productId = createProduct.id;
            assertTranslatableCustomFieldValues(createProduct);
        });

        it('translatable entities get translated when found by id', async () => {
            const { product } = await adminClient.query(gql`
                query {
                    product(id: "${productId}") { ${productCustomFieldRelationsSelection} }
                }
            `);

            assertTranslatableCustomFieldValues(product);
        });

        // https://github.com/vendurehq/vendure/issues/2453
        it('translatable eager-loaded relation works (issue 2453)', async () => {
            const { collections } = await adminClient.query(gql`
                query {
                    collections(options: { sort: { name: DESC } }) {
                        totalItems
                        items {
                            id
                            name
                            customFields {
                                campaign {
                                    name
                                    languageCode
                                }
                            }
                        }
                    }
                }
            `);

            expect(collections.totalItems).toBe(3);
            expect(collections.items.find((c: any) => c.id === 'T_3')).toEqual({
                customFields: {
                    campaign: {
                        languageCode: 'en',
                        name: 'Clearance Up to 70% Off frames',
                    },
                },
                id: 'T_3',
                name: 'children collection',
            });
        });

        it('ProductVariant prices get resolved', async () => {
            const { product } = await adminClient.query(gql`
                query {
                    product(id: "${productId}") {
                        id
                        customFields {
                            cfProductVariant {
                                price
                                currencyCode
                                priceWithTax
                            }
                        }
                    }
                }`);

            expect(product.customFields.cfProductVariant).toEqual({
                price: 129900,
                currencyCode: 'USD',
                priceWithTax: 155880,
            });
        });
    });

    it('loads the TaxCategory of ProductVariant targets in one query for a list', async () => {
        const productIds: string[] = [];
        for (const [i, variantId] of ['T_5', 'T_6', 'T_7'].entries()) {
            const { createProduct } = await adminClient.query(gql`
                mutation {
                    createProduct(
                        input: {
                            translations: [
                                { languageCode: en, name: "tax batch ${i}", slug: "tax-batch-${i}", description: "" }
                            ]
                            customFields: { cfProductVariantId: "${variantId}" }
                        }
                    ) {
                        id
                    }
                }
            `);
            productIds.push(createProduct.id);
        }

        // Count the queries which read the TaxCategory table while the list resolves.
        const dataSource = server.app.get(TransactionalConnection).rawConnection as any;
        const originalLogger = dataSource.logger;
        const taxCategoryQueries: string[] = [];
        dataSource.logger = {
            logQuery: (query: string) => {
                if (/FROM "?`?tax_category"?`?/i.test(query)) {
                    taxCategoryQueries.push(query);
                }
            },
            logQueryError: () => undefined,
            logQuerySlow: () => undefined,
            logSchemaBuild: () => undefined,
            logMigration: () => undefined,
            log: () => undefined,
        };
        let products: any;
        try {
            ({ products } = await adminClient.query(
                gql`
                    query ($ids: [String!]!) {
                        products(options: { filter: { id: { in: $ids } } }) {
                            items {
                                customFields {
                                    cfProductVariant {
                                        id
                                        priceWithTax
                                    }
                                }
                            }
                        }
                    }
                `,
                { ids: productIds },
            ));
        } finally {
            dataSource.logger = originalLogger;
        }

        expect(products.items.map((p: any) => p.customFields.cfProductVariant.id).sort()).toEqual([
            'T_5',
            'T_6',
            'T_7',
        ]);
        expect(
            products.items.every(
                (p: any) => typeof p.customFields.cfProductVariant.priceWithTax === 'number',
            ),
        ).toBe(true);
        // One batched query for all three variants, rather than one per variant.
        expect(taxCategoryQueries).toHaveLength(1);
    });

    it('ProductVariant without a specified property value returns null', async () => {
        const { createProduct } = await adminClient.query(gql`
            mutation {
                createProduct(
                    input: {
                        translations: [
                            {
                                languageCode: en
                                name: "Product with empty custom fields"
                                description: ""
                                slug: "product-with-empty-custom-fields"
                            }
                        ]
                    }
                ) {
                    id
                }
            }
        `);

        const { product } = await adminClient.query(gql`
            query {
                product(id: "${createProduct.id}") {
                    id
                    customFields {
                        cfProductVariant{
                            price
                            currencyCode
                            priceWithTax
                        }
                    }
                }
            }`);

        expect(product.customFields.cfProductVariant).toEqual(null);
    });

    describe('entity-specific implementation', () => {
        function assertCustomFieldIds(customFields: any, single: string, multi: string[]) {
            expect(customFields.single).toEqual({ id: single });
            expect(customFields.multi.sort(sortById)).toEqual(multi.map(id => ({ id })));
        }

        const customFieldsSelection = `
            customFields {
                primitive
                single {
                    id
                }
                multi {
                    id
                }
            }`;

        describe('Address entity', () => {
            it('admin createCustomerAddress', async () => {
                const { createCustomerAddress } = await adminClient.query(gql`
                    mutation {
                        createCustomerAddress(
                            customerId: "T_1"
                            input: {
                                countryCode: "GB"
                                streetLine1: "Test Street"
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createCustomerAddress.customFields, 'T_1', ['T_1', 'T_2']);
            });

            it('shop createCustomerAddress', async () => {
                await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
                const { createCustomerAddress } = await shopClient.query(gql`
                    mutation {
                        createCustomerAddress(
                            input: {
                                countryCode: "GB"
                                streetLine1: "Test Street"
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createCustomerAddress.customFields, 'T_1', ['T_1', 'T_2']);
            });

            it('admin updateCustomerAddress', async () => {
                const { updateCustomerAddress } = await adminClient.query(gql`
                    mutation {
                        updateCustomerAddress(
                            input: { id: "T_1", customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] } }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(updateCustomerAddress.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('shop updateCustomerAddress', async () => {
                const { updateCustomerAddress } = await shopClient.query(gql`
                    mutation {
                        updateCustomerAddress(
                            input: { id: "T_1", customFields: { singleId: "T_3", multiIds: ["T_4", "T_2"] } }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(updateCustomerAddress.customFields, 'T_3', ['T_2', 'T_4']);
            });

            // Regression: an OrderAddress (Order.shippingAddress / billingAddress) is an embedded
            // value object with no `id`, so its relation custom fields cannot be resolved by a parent
            // entity id. Previously this threw "The loader.load() function must be called with a
            // value, but got: undefined"; it must now resolve to null / [] instead of crashing.
            it('order shippingAddress resolves relation custom fields without throwing', async () => {
                await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
                await shopClient.query(gql`
                    mutation {
                        addItemToOrder(productVariantId: "T_1", quantity: 1) {
                            ... on Order {
                                id
                            }
                        }
                    }
                `);
                await shopClient.query(gql`
                    mutation {
                        setOrderShippingAddress(
                            input: {
                                countryCode: "GB"
                                streetLine1: "Test Street"
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            ... on Order {
                                id
                            }
                        }
                    }
                `);

                const { activeOrder } = await shopClient.query(gql`
                    query {
                        activeOrder {
                            shippingAddress {
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                expect(activeOrder.shippingAddress.customFields.single).toBeNull();
                expect(activeOrder.shippingAddress.customFields.multi).toEqual([]);
            });
        });

        describe('Collection entity', () => {
            let collectionId: string;
            it('admin createCollection', async () => {
                const { createCollection } = await adminClient.query(gql`
                    mutation {
                        createCollection(
                            input: {
                                translations: [
                                    { languageCode: en, name: "Test", description: "test", slug: "test" }
                                ]
                                filters: []
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(createCollection.customFields, 'T_1', ['T_1', 'T_2']);
                collectionId = createCollection.id;
            });

            it('admin updateCollection', async () => {
                const { updateCollection } = await adminClient.query(gql`
                    mutation {
                        updateCollection(
                            input: {
                                id: "${collectionId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(updateCollection.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on Collection does not delete primitive values', async () => {
                const { updateCollection } = await adminClient.query(gql`
                    mutation {
                        updateCollection(
                            input: {
                                id: "${collectionId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateCollection.customFields.single).toEqual({ id: 'T_3' });
                expect(updateCollection.customFields.primitive).toBe('test');
            });
        });

        describe('Customer entity', () => {
            let customerId: string;
            it('admin createCustomer', async () => {
                const { createCustomer } = await adminClient.query(gql`
                    mutation {
                        createCustomer(
                            input: {
                                emailAddress: "test@test.com"
                                firstName: "Test"
                                lastName: "Person"
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            ... on Customer {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                assertCustomFieldIds(createCustomer.customFields, 'T_1', ['T_1', 'T_2']);
                customerId = createCustomer.id;
            });

            it('admin updateCustomer', async () => {
                const { updateCustomer } = await adminClient.query(gql`
                    mutation {
                        updateCustomer(
                            input: {
                                id: "${customerId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            ...on Customer {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);
                assertCustomFieldIds(updateCustomer.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('shop updateCustomer', async () => {
                const { updateCustomer } = await shopClient.query(gql`
                    mutation {
                        updateCustomer(input: { customFields: { singleId: "T_4", multiIds: ["T_2", "T_4"] } }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateCustomer.customFields, 'T_4', ['T_2', 'T_4']);
            });

            // #5543 — relation custom field input keys `<name>Id` / `<name>Ids` must not log a warning
            it('does not warn about relation input keys on admin createCustomer and updateCustomer', async () => {
                const warnSpy = vi.spyOn(Logger, 'warn');
                try {
                    const { createCustomer } = await adminClient.query(gql`
                        mutation {
                            createCustomer(
                                input: {
                                    emailAddress: "issue-5543@test.com"
                                    firstName: "Issue"
                                    lastName: "5543"
                                    customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                                }
                            ) {
                                ... on Customer {
                                    id
                                    ${customFieldsSelection}
                                }
                            }
                        }
                    `);
                    assertCustomFieldIds(createCustomer.customFields, 'T_1', ['T_1', 'T_2']);

                    const { updateCustomer } = await adminClient.query(gql`
                        mutation {
                            updateCustomer(
                                input: {
                                    id: "${createCustomer.id as string}"
                                    customFields: { singleId: "T_2", multiIds: ["T_3"] }
                                }
                            ) {
                                ... on Customer {
                                    id
                                    ${customFieldsSelection}
                                }
                            }
                        }
                    `);
                    assertCustomFieldIds(updateCustomer.customFields, 'T_2', ['T_3']);

                    const customFieldWarnings = warnSpy.mock.calls
                        .map(([message]) => String(message))
                        .filter(message => message.startsWith('Custom field '));
                    expect(customFieldWarnings).toEqual([]);
                } finally {
                    warnSpy.mockRestore();
                }
            });

            // #5543 — keys which only resemble a relation input key are still reported
            it('still warns about keys which are not a configured input key', async () => {
                const customerService = server.app.get(CustomerService);
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
                const warnSpy = vi.spyOn(Logger, 'warn');
                try {
                    await customerService.create(ctx, {
                        emailAddress: 'issue-5543-unknown@test.com',
                        firstName: 'Issue',
                        lastName: '5543',
                        customFields: { primitiveId: 'x', singleIds: [1], multiId: 1 },
                    });

                    expect(warnSpy).toHaveBeenCalledWith(
                        'Custom field primitiveId not found for entity Customer',
                    );
                    expect(warnSpy).toHaveBeenCalledWith(
                        'Custom field singleIds not found for entity Customer',
                    );
                    expect(warnSpy).toHaveBeenCalledWith(
                        'Custom field multiId not found for entity Customer',
                    );
                } finally {
                    warnSpy.mockRestore();
                }
            });
        });

        describe('Facet entity', () => {
            let facetId: string;
            it('admin createFacet', async () => {
                const { createFacet } = await adminClient.query(gql`
                    mutation {
                        createFacet(
                            input: {
                                code: "test"
                                isPrivate: false
                                translations: [{ languageCode: en, name: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createFacet.customFields, 'T_1', ['T_1', 'T_2']);
                facetId = createFacet.id;
            });

            it('admin updateFacet', async () => {
                const { updateFacet } = await adminClient.query(gql`
                    mutation {
                        updateFacet(
                            input: {
                                id: "${facetId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateFacet.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on Facet does not delete primitive values', async () => {
                const { updateFacet } = await adminClient.query(gql`
                    mutation {
                        updateFacet(
                            input: {
                                id: "${facetId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateFacet.customFields.single).toEqual({ id: 'T_3' });
                expect(updateFacet.customFields.primitive).toBe('test');
            });
        });

        describe('FacetValue entity', () => {
            let facetValueId: string;
            it('admin createFacetValues', async () => {
                const { createFacetValues } = await adminClient.query(gql`
                    mutation {
                        createFacetValues(
                            input: {
                                code: "test"
                                facetId: "T_1"
                                translations: [{ languageCode: en, name: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createFacetValues[0].customFields, 'T_1', ['T_1', 'T_2']);
                facetValueId = createFacetValues[0].id;
            });

            it('admin updateFacetValues', async () => {
                const { updateFacetValues } = await adminClient.query(gql`
                    mutation {
                        updateFacetValues(
                            input: {
                                id: "${facetValueId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateFacetValues[0].customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on FacetValue does not delete primitive values', async () => {
                const { updateFacetValues } = await adminClient.query(gql`
                    mutation {
                        updateFacetValues(
                            input: {
                                id: "${facetValueId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateFacetValues[0].customFields.single).toEqual({ id: 'T_3' });
                expect(updateFacetValues[0].customFields.primitive).toBe('test');
            });
        });

        describe('GlobalSettings entity', () => {
            it('admin updateGlobalSettings', async () => {
                const { updateGlobalSettings } = await adminClient.query(gql`
                    mutation {
                        updateGlobalSettings(
                            input: {
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            ... on GlobalSettings {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);
                assertCustomFieldIds(updateGlobalSettings.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('updating scalar custom fields persists alongside relational ones', async () => {
                await adminClient.query(gql`
                    mutation {
                        updateGlobalSettings(
                            input: {
                                customFields: {
                                    primitive: "updated_value"
                                    singleId: "T_2"
                                    multiIds: ["T_3", "T_4"]
                                }
                            }
                        ) {
                            ... on GlobalSettings {
                                id
                            }
                        }
                    }
                `);

                const { updateGlobalSettings } = await adminClient.query(gql`
                    mutation {
                        updateGlobalSettings(
                            input: {
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            ... on GlobalSettings {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                expect(updateGlobalSettings.customFields.single).toEqual({ id: 'T_3' });
                expect(updateGlobalSettings.customFields.primitive).toBe('updated_value');
            });
        });

        describe('Order entity', () => {
            let orderId: string;

            beforeAll(async () => {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });

                orderId = (addItemToOrder as any).id;
            });

            it('shop setOrderCustomFields', async () => {
                const { setOrderCustomFields } = await shopClient.query(gql`
                    mutation {
                        setOrderCustomFields(
                            input: {
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            ... on Order {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                assertCustomFieldIds(setOrderCustomFields.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('admin setOrderCustomFields', async () => {
                const { setOrderCustomFields } = await adminClient.query(gql`
                    mutation {
                        setOrderCustomFields(
                            input: {
                                id: "${orderId}"
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            ... on Order {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                assertCustomFieldIds(setOrderCustomFields.customFields, 'T_1', ['T_1', 'T_2']);
            });

            // https://github.com/vendurehq/vendure/issues/1664#issuecomment-1320872627
            it('admin order query with eager-loaded custom field relation', async () => {
                const { order } = await adminClient.query(gql`
                    query {
                        order(id: 1) {
                            id
                            customFields {
                                productOwner {
                                    id
                                }
                            }
                        }
                    }
                `);

                // we're just making sure it does not throw here.
                expect(order).toEqual({
                    customFields: {
                        productOwner: null,
                    },
                    id: 'T_1',
                });
            });

            it('loads an eager relation custom field of the order line variants', async () => {
                await adminClient.query(gql`
                    mutation {
                        updateProductVariants(
                            input: [{ id: "T_1", customFields: { cfEagerProductId: "T_2" } }]
                        ) {
                            id
                        }
                    }
                `);
                const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
                const order = await server.app
                    .get(OrderService)
                    .findOne(ctx, orderId.replace('T_', ''), ['lines', 'lines.productVariant']);

                expect(order?.lines[0].productVariant.customFields).toMatchObject({
                    cfEagerProduct: {
                        id: 2,
                        translations: [expect.objectContaining({ languageCode: 'en' })],
                    },
                });
            });
        });

        describe('OrderLine entity', () => {
            it('shop addItemToOrder', async () => {
                const { addItemToOrder } = await shopClient.query(gql`mutation {
                        addItemToOrder(productVariantId: "T_1", quantity: 1, customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }) {
                            ... on Order {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }`);

                assertCustomFieldIds(addItemToOrder.customFields, 'T_1', ['T_1', 'T_2']);
            });
        });

        describe('Product, ProductVariant entity', () => {
            let productId: string;
            it('admin createProduct', async () => {
                const { createProduct } = await adminClient.query(gql`
                    mutation {
                        createProduct(
                            input: {
                                translations: [{ languageCode: en, name: "test" slug: "test" description: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createProduct.customFields, 'T_1', ['T_1', 'T_2']);
                productId = createProduct.id;
            });

            it('admin updateProduct', async () => {
                const { updateProduct } = await adminClient.query(gql`
                    mutation {
                        updateProduct(
                            input: {
                                id: "${productId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateProduct.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on Product does not delete primitive values', async () => {
                const { updateProduct } = await adminClient.query(gql`
                    mutation {
                        updateProduct(
                            input: {
                                id: "${productId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateProduct.customFields.single).toEqual({ id: 'T_3' });
                expect(updateProduct.customFields.primitive).toBe('test');
            });

            // https://github.com/vendurehq/vendure/issues/5040
            it('updating an unrelated scalar custom field does not clear relation custom fields', async () => {
                const { updateProduct } = await adminClient.query(gql`
                    mutation {
                        updateProduct(
                            input: {
                                id: "${productId}"
                                customFields: { primitive: "changed" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateProduct.customFields.primitive).toBe('changed');
                expect(updateProduct.customFields.single).toEqual({ id: 'T_3' });
                expect(updateProduct.customFields.multi.sort(sortById)).toEqual([
                    { id: 'T_3' },
                    { id: 'T_4' },
                ]);
            });

            let productVariantId: string;
            it('admin createProductVariant', async () => {
                const { createProductVariants } = await adminClient.query(gql`
                    mutation {
                        createProductVariants(
                            input: [{
                                sku: "TEST01"
                                productId: "${productId}"
                                translations: [{ languageCode: en, name: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }]
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createProductVariants[0].customFields, 'T_1', ['T_1', 'T_2']);
                productVariantId = createProductVariants[0].id;
            });

            it('admin updateProductVariant', async () => {
                const { updateProductVariants } = await adminClient.query(gql`
                    mutation {
                        updateProductVariants(
                            input: [{
                                id: "${productVariantId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }]
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateProductVariants[0].customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on ProductVariant does not delete primitive values', async () => {
                const { updateProductVariants } = await adminClient.query(gql`
                    mutation {
                        updateProductVariants(
                            input: [{
                                id: "${productVariantId}"
                                customFields: { singleId: "T_3" }
                            }]
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateProductVariants[0].customFields.single).toEqual({ id: 'T_3' });
                expect(updateProductVariants[0].customFields.primitive).toBe('test');
            });

            // Regression test for the DataLoader-batched resolution introduced to fix the N+1
            // query problem (#4796): when several products are resolved in the same list query,
            // each product's relation custom field must map back to its own row, not a
            // neighbor's, even though the batched queries fetch and group results out of order.
            it('preserves per-row relation mapping when resolving a list of products', async () => {
                const singleIdByName: Array<[string, string]> = [
                    ['order-test-a', 'T_3'],
                    ['order-test-b', 'T_1'],
                    ['order-test-c', 'T_2'],
                ];

                for (const [name, singleId] of singleIdByName) {
                    await adminClient.query(gql`
                        mutation {
                            createProduct(
                                input: {
                                    translations: [{ languageCode: en, name: "${name}", slug: "${name}", description: "" }]
                                    customFields: { singleId: "${singleId}" }
                                }
                            ) {
                                id
                            }
                        }
                    `);
                }

                const { products } = await adminClient.query(gql`
                    query {
                        products(options: { filter: { name: { contains: "order-test" } }, sort: { name: ASC } }) {
                            items {
                                id
                                name
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                expect(products.items.map((p: any) => [p.name, p.customFields.single.id])).toEqual(
                    singleIdByName,
                );
            });

            describe('issue 1664', () => {
                // https://github.com/vendurehq/vendure/issues/1664
                it('successfully gets product by id with eager-loading custom field relation', async () => {
                    const { product } = await shopClient.query(gql`
                        query {
                            product(id: "T_1") {
                                id
                                customFields {
                                    cfVendor {
                                        featuredProduct {
                                            id
                                        }
                                    }
                                }
                            }
                        }
                    `);

                    expect(product).toBeDefined();
                });

                // https://github.com/vendurehq/vendure/issues/1664
                it('successfully gets product by id with nested eager-loading custom field relation', async () => {
                    const { customer } = await adminClient.query(gql`
                        query {
                            customer(id: "T_1") {
                                id
                                firstName
                                lastName
                                emailAddress
                                phoneNumber
                                user {
                                    customFields {
                                        cfVendor {
                                            id
                                        }
                                    }
                                }
                            }
                        }
                    `);

                    expect(customer).toBeDefined();
                });

                // https://github.com/vendurehq/vendure/issues/1664
                it('successfully gets product.variants with nested custom field relation', async () => {
                    await adminClient.query(gql`
                        mutation {
                            updateProductVariants(
                                input: [{ id: "T_1", customFields: { cfRelatedProductsIds: ["T_2"] } }]
                            ) {
                                id
                            }
                        }
                    `);

                    const { product } = await adminClient.query(gql`
                        query {
                            product(id: "T_1") {
                                variants {
                                    id
                                    customFields {
                                        cfRelatedProducts {
                                            featuredAsset {
                                                id
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    `);

                    expect(product).toBeDefined();
                    expect(product.variants[0].customFields.cfRelatedProducts).toEqual([
                        {
                            featuredAsset: { id: 'T_2' },
                        },
                    ]);
                });

                it('successfully gets product by slug with eager-loading custom field relation', async () => {
                    const { product } = await shopClient.query(gql`
                        query {
                            product(slug: "laptop") {
                                id
                                customFields {
                                    cfVendor {
                                        featuredProduct {
                                            id
                                        }
                                    }
                                }
                            }
                        }
                    `);

                    expect(product).toBeDefined();
                });

                it('does not error on custom field relation with eager custom field relation', async () => {
                    const { product } = await adminClient.query(gql`
                        query {
                            product(slug: "laptop") {
                                name
                                customFields {
                                    owner {
                                        id
                                        code
                                        customFields {
                                            profile {
                                                id
                                                name
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    `);

                    expect(product).toBeDefined();
                });
            });
        });

        describe('ProductOptionGroup, ProductOption entity', () => {
            let productOptionGroupId: string;
            it('admin createProductOptionGroup', async () => {
                const { createProductOptionGroup } = await adminClient.query(gql`
                    mutation {
                        createProductOptionGroup(
                            input: {
                                code: "test"
                                options: []
                                translations: [{ languageCode: en, name: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createProductOptionGroup.customFields, 'T_1', ['T_1', 'T_2']);
                productOptionGroupId = createProductOptionGroup.id;
            });

            it('admin updateProductOptionGroup', async () => {
                const { updateProductOptionGroup } = await adminClient.query(gql`
                    mutation {
                        updateProductOptionGroup(
                            input: {
                                id: "${productOptionGroupId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateProductOptionGroup.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on ProductOptionGroup does not delete primitive values', async () => {
                const { updateProductOptionGroup } = await adminClient.query(gql`
                    mutation {
                        updateProductOptionGroup(
                            input: {
                                id: "${productOptionGroupId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateProductOptionGroup.customFields.single).toEqual({ id: 'T_3' });
                expect(updateProductOptionGroup.customFields.primitive).toBe('test');
            });

            let productOptionId: string;
            it('admin createProductOption', async () => {
                const { createProductOption } = await adminClient.query(gql`
                    mutation {
                        createProductOption(
                            input: {
                                productOptionGroupId: "${productOptionGroupId}"
                                code: "test-option"
                                translations: [{ languageCode: en, name: "test-option" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createProductOption.customFields, 'T_1', ['T_1', 'T_2']);
                productOptionId = createProductOption.id;
            });

            it('admin updateProductOption', async () => {
                const { updateProductOption } = await adminClient.query(gql`
                    mutation {
                        updateProductOption(
                            input: {
                                id: "${productOptionId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateProductOption.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on ProductOption does not delete primitive values', async () => {
                const { updateProductOption } = await adminClient.query(gql`
                    mutation {
                        updateProductOption(
                            input: {
                                id: "${productOptionId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateProductOption.customFields.single).toEqual({ id: 'T_3' });
                expect(updateProductOption.customFields.primitive).toBe('test');
            });
        });

        describe('Role entity', () => {
            let roleId: string;
            it('admin createRole', async () => {
                const { createRole } = await adminClient.query(gql`
                    mutation {
                        createRole(
                            input: {
                                code: "test-role"
                                description: "test role"
                                permissions: [ReadCatalog]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createRole.customFields, 'T_1', ['T_1', 'T_2']);
                roleId = createRole.id;
            });

            it('admin updateRole', async () => {
                const { updateRole } = await adminClient.query(gql`
                    mutation {
                        updateRole(
                            input: {
                                id: "${roleId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(updateRole.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('updating custom field relation on Role does not delete primitive values', async () => {
                const { updateRole } = await adminClient.query(gql`
                    mutation {
                        updateRole(input: { id: "${roleId}", customFields: { singleId: "T_3" } }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                expect(updateRole.customFields.single).toEqual({ id: 'T_3' });
                expect(updateRole.customFields.primitive).toBe('test');
            });

            it('setting the relation to null clears it', async () => {
                const { updateRole } = await adminClient.query(gql`
                    mutation {
                        updateRole(input: { id: "${roleId}", customFields: { singleId: null } }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                expect(updateRole.customFields.single).toBeNull();
            });
        });

        describe.each([
            {
                entity: 'TaxCategory',
                query: 'taxCategory',
                listQuery: 'taxCategories',
                event: TaxCategoryEvent,
                createInput: 'name: "Relations"',
                deleteArgs: (id: string) => `id: "${id}"`,
            },
            {
                entity: 'Country',
                query: 'country',
                listQuery: 'countries',
                event: CountryEvent,
                createInput:
                    'code: "XR" enabled: true translations: [{ languageCode: en, name: "Relations" }]',
                deleteArgs: (id: string) => `id: "${id}"`,
            },
            {
                entity: 'StockLocation',
                query: 'stockLocation',
                listQuery: 'stockLocations',
                event: StockLocationEvent,
                createInput: 'name: "Relations"',
                deleteArgs: (id: string) => `input: { id: "${id}" }`,
            },
        ])('$entity entity', ({ entity, query, listQuery, event, createInput, deleteArgs }) => {
            let id: string;

            async function update(customFields: string) {
                const result = await adminClient.query(gql`
                    mutation {
                        update${entity}(input: { id: "${id}", customFields: { ${customFields} } }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                return result[`update${entity}`];
            }

            it('saves the relations on create', async () => {
                const result = await adminClient.query(gql`
                    mutation {
                        create${entity}(
                            input: {
                                ${createInput}
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                const created = result[`create${entity}`];
                assertCustomFieldIds(created.customFields, 'T_1', ['T_1', 'T_2']);
                id = created.id;
            });

            it('saves the relations on update', async () => {
                const updated = await update('singleId: "T_2", multiIds: ["T_3", "T_4"]');

                assertCustomFieldIds(updated.customFields, 'T_2', ['T_3', 'T_4']);
                expect(updated.customFields.primitive).toBe('test');
            });

            it('reads the relations of one entity and of a list', async () => {
                const result = await adminClient.query(gql`
                    query {
                        ${query}(id: "${id}") {
                            id
                            ${customFieldsSelection}
                        }
                        ${listQuery}(options: { filter: { name: { eq: "Relations" } } }) {
                            items {
                                id
                                ${customFieldsSelection}
                            }
                        }
                    }
                `);

                assertCustomFieldIds(result[query].customFields, 'T_2', ['T_3', 'T_4']);
                expect(result[listQuery].items.length).toBe(1);
                assertCustomFieldIds(result[listQuery].items[0].customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('keeps the list relation when the input does not name it', async () => {
                const updated = await update('singleId: "T_1", primitive: "changed"');

                assertCustomFieldIds(updated.customFields, 'T_1', ['T_3', 'T_4']);
                expect(updated.customFields.primitive).toBe('changed');
            });

            it('clears the relations', async () => {
                const updated = await update('singleId: null, multiIds: []');

                expect(updated.customFields.single).toBeNull();
                expect(updated.customFields.multi).toEqual([]);
                expect(updated.customFields.primitive).toBe('changed');
            });

            it('publishes the event with the relations', async () => {
                const eventRelationIds: ID[][] = [];
                server.app
                    .get(EventBus)
                    .registerBlockingEventHandler<TaxCategoryEvent | CountryEvent | StockLocationEvent>({
                        event,
                        id: `custom-field-relations-${entity}`,
                        handler: ({ entity: changed }) => {
                            const { multi } = changed.customFields as { multi?: Asset[] };
                            eventRelationIds.push(multi?.map(asset => asset.id) ?? []);
                        },
                    });

                await update('singleId: "T_1", multiIds: ["T_1", "T_2"]');

                expect(eventRelationIds).toEqual([[1, 2]]);
            });

            it('deletes an entity that has relations', async () => {
                const result = await adminClient.query(gql`
                    mutation {
                        delete${entity}(${deleteArgs(id)}) {
                            result
                        }
                    }
                `);

                expect(result[`delete${entity}`].result).toBe('DELETED');
            });
        });

        // The Admin API has no resolvers for Provinces, so the service is called directly
        describe('Province entity', () => {
            let ctx: RequestContext;
            let id: ID;

            async function getRelationIds() {
                const relation = (name: string) =>
                    server.app
                        .get(TransactionalConnection)
                        .getRepository(ctx, Region)
                        .createQueryBuilder()
                        .relation(`customFields.${name}`)
                        .of(id);
                const single = await relation('single').loadOne<Asset>();
                const multi = await relation('multi').loadMany<Asset>();
                return { single: single?.id, multi: multi.map(asset => asset.id).sort() };
            }

            beforeAll(async () => {
                ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            });

            it('saves the relations on create', async () => {
                const province = await server.app.get(ProvinceService).create(ctx, {
                    code: 'XR-1',
                    enabled: true,
                    translations: [{ languageCode: LanguageCode.en, name: 'Relations' }],
                    customFields: { singleId: 1, multiIds: [1, 2] },
                });
                id = province.id;

                expect(await getRelationIds()).toEqual({ single: 1, multi: [1, 2] });
            });

            it('saves the relations on update', async () => {
                await server.app
                    .get(ProvinceService)
                    .update(ctx, { id, customFields: { singleId: 2, multiIds: [3, 4] } });

                expect(await getRelationIds()).toEqual({ single: 2, multi: [3, 4] });
            });

            it('deletes an entity that has relations', async () => {
                const result = await server.app.get(ProvinceService).delete(ctx, id);

                expect(result.result).toBe('DELETED');
                expect(await server.app.get(ProvinceService).findOne(ctx, id)).toBeUndefined();
            });
        });

        describe('ShippingMethod entity', () => {
            let shippingMethodId: string;
            it('admin createShippingMethod', async () => {
                const { createShippingMethod } = await adminClient.query(gql`
                    mutation {
                        createShippingMethod(
                            input: {
                                code: "test"
                                calculator: {
                                    code: "${defaultShippingCalculator.code}"
                                    arguments: [
                                        { name: "rate" value: "10"},
                                        { name: "includesTax" value: "true"},
                                        { name: "taxRate" value: "10"},
                                    ]
                                }
                                checker: {
                                    code: "${defaultShippingEligibilityChecker.code}"
                                    arguments: [
                                        { name: "orderMinimum" value: "0"},
                                    ]
                                }
                                fulfillmentHandler: "${manualFulfillmentHandler.code}"
                                translations: [{ languageCode: en, name: "test" description: "test" }]
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createShippingMethod.customFields, 'T_1', ['T_1', 'T_2']);
                shippingMethodId = createShippingMethod.id;
            });

            it('admin updateShippingMethod', async () => {
                const { updateShippingMethod } = await adminClient.query(gql`
                    mutation {
                        updateShippingMethod(
                            input: {
                                id: "${shippingMethodId}"
                                translations: []
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateShippingMethod.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on ShippingMethod does not delete primitive values', async () => {
                const { updateShippingMethod } = await adminClient.query(gql`
                    mutation {
                        updateShippingMethod(
                            input: {
                                id: "${shippingMethodId}"
                                translations: []
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateShippingMethod.customFields.single).toEqual({ id: 'T_3' });
                expect(updateShippingMethod.customFields.primitive).toBe('test');
            });

            // https://github.com/vendurehq/vendure/issues/5763
            it('a partial updateShippingMethod keeps the custom fields it does not name', async () => {
                const { updateShippingMethod } = await adminClient.query(gql`
                    mutation {
                        updateShippingMethod(input: { id: "${shippingMethodId}", translations: [] }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updateShippingMethod.customFields, 'T_3', ['T_3', 'T_4']);
                expect(updateShippingMethod.customFields.primitive).toBe('test');
            });

            it('shop eligibleShippingMethods (ShippingMethodQuote)', async () => {
                const { eligibleShippingMethods } = await shopClient.query(gql`
                    query {
                        eligibleShippingMethods {
                            id
                            name
                            code
                            description
                            ${customFieldsSelection}
                        }
                    }
                `);
                const testShippingMethodQuote = eligibleShippingMethods.find(
                    (quote: any) => quote.code === 'test',
                );
                assertCustomFieldIds(testShippingMethodQuote.customFields, 'T_3', ['T_3', 'T_4']);
            });
        });

        describe('PaymentMethod entity', () => {
            let paymentMethodId: string;
            it('admin createShippingMethod', async () => {
                const { createPaymentMethod } = await adminClient.query(gql`
                    mutation {
                        createPaymentMethod(
                            input: {
                                code: "test"
                                enabled: true
                                handler: {
                                    code: "${testSuccessfulPaymentMethod.code}"
                                    arguments: []
                                }
                                customFields: { singleId: "T_1", multiIds: ["T_1", "T_2"] },
                                translations: [{ languageCode: en, name: "test" }]
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(createPaymentMethod.customFields, 'T_1', ['T_1', 'T_2']);
                paymentMethodId = createPaymentMethod.id;
            });

            it('admin updatePaymentMethod', async () => {
                const { updatePaymentMethod } = await adminClient.query(gql`
                    mutation {
                        updatePaymentMethod(
                            input: {
                                id: "${paymentMethodId}"
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] },
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updatePaymentMethod.customFields, 'T_2', ['T_3', 'T_4']);
            });

            // https://github.com/vendurehq/vendure/issues/2840
            it('updating custom field relation on PaymentMethod does not delete primitive values', async () => {
                const { updatePaymentMethod } = await adminClient.query(gql`
                    mutation {
                        updatePaymentMethod(
                            input: {
                                id: "${paymentMethodId}"
                                customFields: { singleId: "T_3" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updatePaymentMethod.customFields.single).toEqual({ id: 'T_3' });
                expect(updatePaymentMethod.customFields.primitive).toBe('test');
            });

            // https://github.com/vendurehq/vendure/issues/5763
            it('the PaymentMethodEvent of an update holds the relations the input sets', async () => {
                const eventPromise = firstValueFrom(server.app.get(EventBus).ofType(PaymentMethodEvent));
                await adminClient.query(gql`
                    mutation {
                        updatePaymentMethod(input: { id: "${paymentMethodId}", customFields: { singleId: "T_3" } }) {
                            id
                        }
                    }
                `);
                const event = await eventPromise;
                expect(String((event.entity.customFields as any).single?.id)).toBe('3');
            });

            // https://github.com/vendurehq/vendure/issues/5763
            it('a partial updatePaymentMethod keeps the custom fields it does not name', async () => {
                const { updatePaymentMethod } = await adminClient.query(gql`
                    mutation {
                        updatePaymentMethod(input: { id: "${paymentMethodId}", enabled: true }) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(updatePaymentMethod.customFields, 'T_3', ['T_3', 'T_4']);
                expect(updatePaymentMethod.customFields.primitive).toBe('test');
            });

            it('shop eligiblePaymentMethods (PaymentMethodQuote)', async () => {
                const { eligiblePaymentMethods } = await shopClient.query(gql`
                    query {
                        eligiblePaymentMethods {
                            id
                            name
                            description
                            ${customFieldsSelection}
                        }
                    }
                `);
                assertCustomFieldIds(eligiblePaymentMethods[0].customFields, 'T_3', ['T_3', 'T_4']);
            });
        });

        describe('Asset entity', () => {
            it('set custom field relations on Asset', async () => {
                const { updateAsset } = await adminClient.query(gql`
                    mutation {
                        updateAsset(
                            input: {
                                id: "T_1",
                                customFields: { singleId: "T_2", multiIds: ["T_3", "T_4"] }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);

                assertCustomFieldIds(updateAsset.customFields, 'T_2', ['T_3', 'T_4']);
            });

            it('findOne on Asset', async () => {
                const { asset } = await adminClient.query(gql`
                    query {
                        asset(id: "T_1") {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(asset.customFields.single.id).toBe('T_2');
                expect(asset.customFields.multi.length).toEqual(2);
            });

            it('updating primitive and relation custom fields on Asset in the same mutation persists both', async () => {
                const { updateAsset } = await adminClient.query(gql`
                    mutation {
                        updateAsset(
                            input: {
                                id: "T_1"
                                customFields: { primitive: "updated-on-asset", singleId: "T_2" }
                            }
                        ) {
                            id
                            ${customFieldsSelection}
                        }
                    }
                `);
                expect(updateAsset.customFields.single).toEqual({ id: 'T_2' });
                expect(updateAsset.customFields.primitive).toBe('updated-on-asset');
            });

            // https://github.com/vendurehq/vendure/issues/1636
            it('loading an entity by id with the TransactionalConnection returns custom field relations', async () => {
                TestPlugin1636_1664.testResolverSpy.mockReset();
                await shopClient.query(gql`
                    query {
                        getAssetTest(id: "T_1")
                    }
                `);
                const args = TestPlugin1636_1664.testResolverSpy.mock.calls[0];
                expect(args[0].customFields.single.id).toEqual(2);
                expect(args[0].customFields.multi.length).toEqual(2);
            });
        });
    });

    // https://github.com/vendurehq/vendure/issues/2031
    describe('relation id columns', () => {
        it('id columns map to the existing join columns rather than creating new ones', () => {
            const connection = server.app.get(TransactionalConnection);
            const productMetadata = connection.rawConnection.getMetadata(Product);
            const relationCustomFieldNames = [
                'single',
                'cfCollection',
                'cfCountry',
                'cfFacetValue',
                'cfFacet',
                'cfProductOptionGroup',
                'cfProductOption',
                'cfProductVariant',
                'cfProduct',
                'cfShippingMethod',
                'cfInternalAsset',
            ];
            for (const name of relationCustomFieldNames) {
                const idColumns = productMetadata.columns.filter(
                    c => c.propertyPath === `customFields.${name}Id`,
                );
                // The explicit id property must exist as a column, and it must be the
                // join column itself (same database column), not an additional column.
                expect(idColumns.length).toBe(1);
                expect(idColumns[0].relationMetadata?.propertyPath).toBe(`customFields.${name}`);
                const columnsWithSameDbName = productMetadata.columns.filter(
                    c => c.databaseName === idColumns[0].databaseName,
                );
                expect(columnsWithSameDbName.length).toBe(1);
            }
        });

        it('relation id is available without joining the relation', async () => {
            await adminClient.query(gql`
                mutation {
                    updateProduct(input: { id: "T_1", customFields: { singleId: "T_2" } }) {
                        id
                    }
                }
            `);

            const connection = server.app.get(TransactionalConnection);
            const product = await connection.rawConnection.getRepository(Product).findOne({
                where: { id: 1 },
                loadEagerRelations: false,
            });

            expect((product?.customFields as any).single).toBeUndefined();
            expect((product?.customFields as any).singleId).toBe(2);
        });

        it('updating the relation updates the id column', async () => {
            await adminClient.query(gql`
                mutation {
                    updateProduct(input: { id: "T_1", customFields: { singleId: "T_3" } }) {
                        id
                    }
                }
            `);

            const connection = server.app.get(TransactionalConnection);
            const product = await connection.rawConnection.getRepository(Product).findOne({
                where: { id: 1 },
                loadEagerRelations: false,
            });

            expect((product?.customFields as any).singleId).toBe(3);
        });

        it('setting the relation to null clears the id column', async () => {
            await adminClient.query(gql`
                mutation {
                    updateProduct(input: { id: "T_1", customFields: { singleId: null } }) {
                        id
                    }
                }
            `);

            const connection = server.app.get(TransactionalConnection);
            const product = await connection.rawConnection.getRepository(Product).findOne({
                where: { id: 1 },
                loadEagerRelations: false,
            });

            expect((product?.customFields as any).singleId).toBeNull();
        });

        // The following tests cover the ways in which plugin code may directly assign
        // relation custom field values on an entity before saving it.
        it('assigning a relation object directly persists the relation', async () => {
            const connection = server.app.get(TransactionalConnection);
            const repository = connection.rawConnection.getRepository(Product);
            const product = await repository.findOneOrFail({ where: { id: 1 }, loadEagerRelations: false });

            (product.customFields as any).single = { id: 2 };
            await repository.save(product, { reload: false });

            const result = await repository.findOne({ where: { id: 1 }, loadEagerRelations: false });
            expect((result?.customFields as any).singleId).toBe(2);
        });

        it('assigning null to the relation clears it, even with a stale id value', async () => {
            const connection = server.app.get(TransactionalConnection);
            const repository = connection.rawConnection.getRepository(Product);
            const product = await repository.findOneOrFail({ where: { id: 1 }, loadEagerRelations: false });
            expect((product.customFields as any).singleId).toBe(2);

            (product.customFields as any).single = null;
            await repository.save(product, { reload: false });

            const result = await repository.findOne({ where: { id: 1 }, loadEagerRelations: false });
            expect((result?.customFields as any).singleId).toBeNull();
        });

        it('assigning to the id column directly persists the relation', async () => {
            const connection = server.app.get(TransactionalConnection);
            const repository = connection.rawConnection.getRepository(Product);
            const product = await repository.findOneOrFail({ where: { id: 1 }, loadEagerRelations: false });

            (product.customFields as any).singleId = 3;
            await repository.save(product, { reload: false });

            const result = await repository.findOne({
                where: { id: 1 },
                loadEagerRelations: false,
                relations: { customFields: { single: true } },
            });
            expect((result?.customFields as any).singleId).toBe(3);
            expect((result?.customFields as any).single?.id).toBe(3);
        });

        it('sorting by a relation custom field sorts by the id column', async () => {
            const { products } = await adminClient.query(gql`
                query {
                    products(options: { sort: { single: ASC }, take: 5 }) {
                        items {
                            id
                        }
                    }
                }
            `);
            expect(products.items.length).toBeGreaterThan(0);
        });
    });

    // https://github.com/vendurehq/vendure/issues/2031
    describe('relation id fields in the GraphQL APIs', () => {
        beforeAll(async () => {
            await adminClient.query(gql`
                mutation {
                    updateProduct(input: { id: "T_1", customFields: { singleId: "T_2" } }) {
                        id
                    }
                }
            `);
        });

        it('exposes the relation id in the Admin API', async () => {
            const { product } = await adminClient.query(gql`
                query {
                    product(id: "T_1") {
                        customFields {
                            singleId
                            single {
                                id
                            }
                        }
                    }
                }
            `);
            expect(product.customFields.singleId).toBe('T_2');
            expect(product.customFields.single.id).toBe('T_2');
        });

        it('exposes the relation id in the Shop API', async () => {
            const { product } = await shopClient.query(gql`
                query {
                    product(id: "T_1") {
                        customFields {
                            singleId
                        }
                    }
                }
            `);
            expect(product.customFields.singleId).toBe('T_2');
        });

        it('does not expose the id of internal relation custom fields', async () => {
            await expect(
                adminClient.query(gql`
                    query {
                        product(id: "T_1") {
                            customFields {
                                cfInternalAssetId
                            }
                        }
                    }
                `),
            ).rejects.toThrowError(/cfInternalAssetId/);
        });

        it('filters by relation id', async () => {
            const { products } = await adminClient.query(gql`
                query {
                    products(options: { filter: { singleId: { eq: "T_2" } } }) {
                        items {
                            id
                            customFields {
                                singleId
                            }
                        }
                    }
                }
            `);
            expect(products.items.map((i: { id: string }) => i.id)).toContain('T_1');
            for (const item of products.items) {
                expect(item.customFields.singleId).toBe('T_2');
            }
        });

        it('filters by relation id isNull', async () => {
            const { products } = await adminClient.query(gql`
                query {
                    products(options: { filter: { singleId: { isNull: true } } }) {
                        items {
                            id
                        }
                    }
                }
            `);
            expect(products.items.length).toBeGreaterThan(0);
            expect(products.items.map((i: { id: string }) => i.id)).not.toContain('T_1');
        });

        it('sorts by relation id', async () => {
            // Give a second product a distinct relation id so that the ordering
            // of non-null values can be asserted.
            await adminClient.query(gql`
                mutation {
                    updateProduct(input: { id: "T_2", customFields: { singleId: "T_3" } }) {
                        id
                    }
                }
            `);

            const values = await getProductsSortedBySingle('singleId');
            const nonNullValues = values.filter((id): id is string => id != null);
            expect(nonNullValues.length).toBeGreaterThanOrEqual(2);
            // The database may sort nulls first or last, but the non-null values
            // must form a single contiguous block, in ascending order.
            expect(nonNullValues).toEqual([...nonNullValues].sort());
            const firstNonNull = values.findIndex(v => v != null);
            expect(values.slice(firstNonNull, firstNonNull + nonNullValues.length)).toEqual(nonNullValues);
        });

        it('sorting by the relation field name is equivalent to sorting by its id', async () => {
            const sortedByName = await getProductsSortedBySingle('single');
            const sortedById = await getProductsSortedBySingle('singleId');
            expect(sortedByName).toEqual(sortedById);
        });

        async function getProductsSortedBySingle(sortField: 'single' | 'singleId') {
            const { products } = await adminClient.query(gql`
                query {
                    products(options: { sort: { ${sortField}: ASC }, take: 100 }) {
                        items {
                            customFields {
                                singleId
                            }
                        }
                    }
                }
            `);
            return products.items.map(
                (i: { customFields: { singleId: string | null } }) => i.customFields.singleId,
            ) as Array<string | null>;
        }
    });

    it('null values', async () => {
        const { updateCustomerAddress } = await adminClient.query(gql`
            mutation {
                updateCustomerAddress(
                    input: { id: "T_1", customFields: { singleId: null, multiIds: ["T_1"] } }
                ) {
                    id
                    customFields {
                        single {
                            id
                        }
                        multi {
                            id
                        }
                    }
                }
            }
        `);

        expect(updateCustomerAddress.customFields.single).toEqual(null);
        expect(updateCustomerAddress.customFields.multi).toEqual([{ id: 'T_1' }]);
    });

    // Before v4 an id which matched no entity, such as "null", was silently dropped from a list.
    it('rejects an id in a list which matches no entity', async () => {
        await expect(
            adminClient.query(gql`
                mutation {
                    updateCustomerAddress(input: { id: "T_1", customFields: { multiIds: ["T_1", "null"] } }) {
                        id
                    }
                }
            `),
        ).rejects.toThrow(/No Asset with the id/);
    });

    describe('bi-direction relations', () => {
        let customEntityRepository: Repository<TestCustomEntity>;
        let customEntity: TestCustomEntity;
        let collectionIdInternal: number;

        beforeAll(async () => {
            customEntityRepository = server.app
                .get(TransactionalConnection)
                .getRepository(RequestContext.empty(), TestCustomEntity);

            const customEntityId = (await customEntityRepository.save({})).id;

            const { createCollection } = await adminClient.query(gql`
                    mutation {
                        createCollection(
                            input: {
                                translations: [
                                    { languageCode: en, name: "Test", description: "test", slug: "test" }
                                ]
                                filters: []
                                customFields: { customEntityListIds: [${customEntityId}] customEntityId: ${customEntityId} }
                            }
                        ) {
                            id
                        }
                    }
                `);
            collectionIdInternal = parseInt(createCollection.id.replace('T_', ''), 10);

            customEntity = await assertFound(
                customEntityRepository.findOne({
                    where: { id: customEntityId },
                    relations: {
                        customEntityInverse: true,
                        customEntityListInverse: true,
                    },
                }),
            );
        });

        it('can create inverse relation for list=false', () => {
            expect(customEntity.customEntityInverse).toEqual([
                expect.objectContaining({ id: collectionIdInternal }),
            ]);
        });

        it('can create inverse relation for list=true', () => {
            expect(customEntity.customEntityListInverse).toEqual([
                expect.objectContaining({ id: collectionIdInternal }),
            ]);
        });
    });

    describe('deleting a Collection referenced by a relation custom field', () => {
        async function createCollectionWithProducts(slug: string, productIds: string[], parentId?: string) {
            const { createCollection } = await adminClient.query(
                gql`
                    mutation ($input: CreateCollectionInput!) {
                        createCollection(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        parentId,
                        inheritFilters: false,
                        translations: [{ languageCode: 'en', name: slug, description: '', slug }],
                        filters: [
                            {
                                code: productIdCollectionFilter.code,
                                arguments: [{ name: 'productIds', value: JSON.stringify(productIds) }],
                            },
                        ],
                    },
                },
            );
            return createCollection.id as string;
        }

        async function getVariantCount(id: string): Promise<number> {
            const { collection } = await adminClient.query(
                gql`
                    query ($id: ID!) {
                        collection(id: $id) {
                            productVariants {
                                totalItems
                            }
                        }
                    }
                `,
                { id },
            );
            return collection.productVariants.totalItems;
        }

        async function referenceFromProduct(collectionId: string) {
            await adminClient.query(
                gql`
                    mutation ($collectionId: ID) {
                        updateProduct(input: { id: "T_3", customFields: { cfCollectionId: $collectionId } }) {
                            id
                        }
                    }
                `,
                { collectionId },
            );
        }

        function deleteCollection(id: string) {
            return adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deleteCollection(id: $id) {
                            result
                        }
                    }
                `,
                { id },
            );
        }

        it('keeps the variants of the collection when the delete fails', async () => {
            const collectionId = await createCollectionWithProducts('delete-blocked', ['T_1', 'T_2']);
            await awaitRunningJobs(adminClient);
            const variantCount = await getVariantCount(collectionId);
            expect(variantCount).toBe(6);
            await referenceFromProduct(collectionId);

            await expect(deleteCollection(collectionId)).rejects.toThrow(/foreign key/i);

            expect(await getVariantCount(collectionId)).toBe(variantCount);
        });

        it('keeps the variants of the parent when deleting a descendant fails', async () => {
            const parentId = await createCollectionWithProducts('delete-blocked-parent', ['T_1', 'T_2']);
            const childId = await createCollectionWithProducts('delete-blocked-child', ['T_1'], parentId);
            await awaitRunningJobs(adminClient);
            const variantCount = await getVariantCount(parentId);
            expect(variantCount).toBe(6);
            await referenceFromProduct(childId);

            await expect(deleteCollection(parentId)).rejects.toThrow(/foreign key/i);

            expect(await getVariantCount(parentId)).toBe(variantCount);
        });
    });

    describe('unknown relation ids', () => {
        const updateProductCustomFields = (customFields: Record<string, any>) =>
            adminClient.query(
                gql`
                    mutation ($input: UpdateProductInput!) {
                        updateProduct(input: $input) {
                            id
                            customFields {
                                single {
                                    id
                                }
                                multi {
                                    id
                                }
                            }
                        }
                    }
                `,
                { input: { id: 'T_1', customFields } },
            );

        it('rejects an unknown id on a single relation with ENTITY_NOT_FOUND', async () => {
            await updateProductCustomFields({ singleId: 'T_1' });

            await expect(updateProductCustomFields({ singleId: 'T_9999' })).rejects.toThrow(
                /No Asset with the id "(T_)?9999" could be found/,
            );

            const { updateProduct } = await updateProductCustomFields({});
            expect(updateProduct.customFields.single).toEqual({ id: 'T_1' });
        });

        it('rejects an unknown id in a list relation instead of dropping it', async () => {
            await updateProductCustomFields({ multiIds: ['T_1'] });

            await expect(updateProductCustomFields({ multiIds: ['T_2', 'T_9999'] })).rejects.toThrow(
                /No Asset with the id "(T_)?9999" could be found/,
            );

            const { updateProduct } = await updateProductCustomFields({});
            expect(updateProduct.customFields.multi).toEqual([{ id: 'T_1' }]);
        });
    });
});
