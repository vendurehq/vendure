/**
 * Store-scoped custom fields (#490).
 *
 * A custom field with `scope: 'store'` is stored on the entity's assignment row (e.g.
 * `ProductStore`, or the shop's `Listing` for a variant), and the normal `customFields` API reads
 * and writes the value of the active Store. Each Channel has a Store with the same id. The tests
 * run in order and share the state they set up.
 */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { REDACTED_SECRET_PLACEHOLDER } from '@vendure/common/lib/shared-constants';
import {
    Asset,
    ChannelAssignmentService,
    Collection,
    CollectionService,
    ConfigService,
    CustomFieldRelationService,
    DefaultEncryptionStrategy,
    EntityHydrator,
    FastImporterService,
    Job,
    ListQueryBuilder,
    mergeConfig,
    Order,
    Product,
    ProductService,
    ProductVariantService,
    Promotion,
    RequestContext,
    RequestContextService,
    StockLocationService,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { In } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const CHANNEL_B_TOKEN = 'cf_channel_b_token';
const CHANNEL_C_TOKEN = 'cf_channel_c_token';

const ASSIGN_PRODUCTS = gql`
    mutation AssignProducts($input: AssignProductsToChannelInput!) {
        assignProductsToChannel(input: $input) {
            id
        }
    }
`;

const PRODUCT_FIELDS = `
    id
    customFields {
        channelNote
        globalNote
        channelFeaturedAsset {
            id
        }
    }
`;

const ADMIN_PRODUCT = gql`
    query AdminProduct($id: ID!) {
        product(id: $id) {
            ${PRODUCT_FIELDS}
        }
    }
`;

const ADMIN_PRODUCTS = gql`
    query AdminProducts($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                ${PRODUCT_FIELDS}
            }
        }
    }
`;

const UPDATE_PRODUCT = gql`
    mutation UpdateProduct($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            ${PRODUCT_FIELDS}
        }
    }
`;

const SHOP_PRODUCT = gql`
    query ShopProduct($id: ID!) {
        product(id: $id) {
            id
            customFields {
                channelNote
                globalNote
            }
        }
    }
`;

const PRODUCT_PRIORITY = gql`
    query ProductPriority($id: ID!) {
        product(id: $id) {
            customFields {
                channelPriority
            }
        }
    }
`;

const LIST_FIELDS = `
    id
    customFields {
        channelTags
        channelSpecs {
            label
            rank
        }
        channelGallery {
            id
        }
    }
`;

const PRODUCT_LIST_FIELDS = gql`
    query ProductListFields($id: ID!) {
        product(id: $id) {
            ${LIST_FIELDS}
        }
    }
`;

const UPDATE_PRODUCT_LIST_FIELDS = gql`
    mutation UpdateProductListFields($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            ${LIST_FIELDS}
        }
    }
`;

const REMOVE_PRODUCTS = gql`
    mutation RemoveProducts($input: RemoveProductsFromChannelInput!) {
        removeProductsFromChannel(input: $input) {
            id
        }
    }
`;

const CREATE_STOCK_LOCATION = gql`
    mutation CreateStockLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
            customFields {
                channelLabel
            }
        }
    }
`;

const UPDATE_STOCK_LOCATION = gql`
    mutation UpdateStockLocation($input: UpdateStockLocationInput!) {
        updateStockLocation(input: $input) {
            id
            customFields {
                channelLabel
            }
        }
    }
`;

const ADD_ITEM = gql`
    mutation AddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                id
            }
        }
    }
`;

const SET_CUSTOMER = gql`
    mutation SetCustomer($input: CreateCustomerInput!) {
        setCustomerForOrder(input: $input) {
            ... on Order {
                customer {
                    emailAddress
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const CUSTOMER_BY_EMAIL = gql`
    query CustomerByEmail($options: CustomerListOptions) {
        customers(options: $options) {
            items {
                id
                customFields {
                    channelNickname
                }
            }
        }
    }
`;

describe('Store-scoped custom fields (#490)', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            systemOptions: {
                encryptionStrategy: new DefaultEncryptionStrategy({ secret: 'channel-scoped-test-key' }),
            },
            paymentOptions: {
                paymentMethodHandlers: [testSuccessfulPaymentMethod],
            },
            customFields: {
                Product: [
                    { name: 'channelNote', type: 'string', scope: 'store', nullable: true },
                    {
                        name: 'channelFeaturedAsset',
                        type: 'relation',
                        entity: Asset,
                        scope: 'store',
                        nullable: true,
                    },
                    { name: 'globalNote', type: 'string', nullable: true },
                    { name: 'channelPriority', type: 'int', scope: 'store', defaultValue: 5 },
                    { name: 'channelTags', type: 'string', list: true, scope: 'store', nullable: true },
                    { name: 'channelSku', type: 'string', unique: true, scope: 'store', nullable: true },
                    {
                        name: 'channelApiKey',
                        type: 'string',
                        secret: true,
                        scope: 'store',
                        nullable: true,
                    },
                    {
                        name: 'channelSpecs',
                        type: 'struct',
                        scope: 'store',
                        fields: [
                            { name: 'label', type: 'string' },
                            { name: 'rank', type: 'int' },
                        ],
                    },
                    {
                        name: 'channelGallery',
                        type: 'relation',
                        entity: Asset,
                        list: true,
                        scope: 'store',
                        nullable: true,
                    },
                ],
                // ProductVariant's Store-scoped values are stored on its Listing, which has its own
                // primary key, so the list relation's join table is keyed by the Listing's id
                // (listing_custom_fields_channel_gallery_asset), not by the variant and the Store.
                ProductVariant: [
                    { name: 'channelBarcode', type: 'string', scope: 'store', nullable: true },
                    { name: 'channelGtin', type: 'string', unique: true, scope: 'store', nullable: true },
                    {
                        name: 'channelGallery',
                        type: 'relation',
                        entity: Asset,
                        list: true,
                        scope: 'store',
                        nullable: true,
                    },
                ],
                // Entities which OrderService locks, and which CollectionService queries with GROUP BY
                Order: [{ name: 'channelLabel', type: 'string', scope: 'store', nullable: true }],
                ShippingMethod: [{ name: 'carrierNote', type: 'string', scope: 'store', nullable: true }],
                PaymentMethod: [{ name: 'methodNote', type: 'string', scope: 'store', nullable: true }],
                Promotion: [{ name: 'channelLabel', type: 'string', scope: 'store', nullable: true }],
                Collection: [
                    { name: 'channelLabel', type: 'string', scope: 'store', nullable: true },
                    // MySQL and MariaDB have no column default for a list field
                    {
                        name: 'channelLabels',
                        type: 'string',
                        list: true,
                        scope: 'store',
                        defaultValue: ['new'],
                    },
                ],
                StockLocation: [{ name: 'channelLabel', type: 'string', scope: 'store', nullable: true }],
                Customer: [{ name: 'channelNickname', type: 'string', scope: 'store', nullable: true }],
            },
        }),
    );

    let channelCId: string;

    function asChannel(token: string) {
        adminClient.setChannelToken(token);
        shopClient.setChannelToken(token);
    }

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
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        for (const [code, token] of [
            ['cf-channel-b', CHANNEL_B_TOKEN],
            ['cf-channel-c', CHANNEL_C_TOKEN],
        ]) {
            const { storeId } = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            if (code === 'cf-channel-c') {
                channelCId = storeId;
            }
        }
        await adminClient.query(ASSIGN_PRODUCTS, { input: { channelId: 'T_2', productIds: ['T_1', 'T_2'] } });
        // Relation custom fields can only link to Assets of the active channel (#5794)
        for (const channelId of ['T_2', channelCId]) {
            await adminClient.query(
                gql`
                    mutation ($input: AssignAssetsToChannelInput!) {
                        assignAssetsToChannel(input: $input) {
                            id
                        }
                    }
                `,
                { input: { channelId, assetIds: ['T_1', 'T_2', 'T_3'] } },
            );
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('stores Store-scoped fields on the assignment row, not the entity', async () => {
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        const columns = (table: string) => dataSource.getMetadata(table).columns.map(c => c.databaseName);
        expect(columns('Product')).toContain('customFieldsGlobalnote');
        expect(columns('Product')).not.toContain('customFieldsChannelnote');
        expect(columns('ProductStore')).toEqual(
            expect.arrayContaining(['customFieldsChannelnote', 'customFieldsChannelfeaturedassetid']),
        );
        // Entities without Store-scoped fields get no customFields columns on their row
        expect(columns('FacetChannel').some(c => c.startsWith('customFields'))).toBe(false);
    });

    it('exposes the scope in the custom field config', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { globalSettings } = await adminClient.query(gql`
            query {
                globalSettings {
                    serverConfig {
                        entityCustomFields {
                            entityName
                            customFields {
                                ... on CustomField {
                                    name
                                    scope
                                }
                            }
                        }
                        customFieldConfig {
                            Product {
                                ... on CustomField {
                                    name
                                    scope
                                }
                            }
                        }
                    }
                }
            }
        `);
        const expected = [
            { name: 'channelNote', scope: 'store' },
            { name: 'channelFeaturedAsset', scope: 'store' },
            { name: 'globalNote', scope: 'global' },
            { name: 'channelPriority', scope: 'store' },
            { name: 'channelTags', scope: 'store' },
            { name: 'channelSku', scope: 'store' },
            { name: 'channelApiKey', scope: 'store' },
            { name: 'channelSpecs', scope: 'store' },
            { name: 'channelGallery', scope: 'store' },
        ];
        const { entityCustomFields, customFieldConfig } = globalSettings.serverConfig;
        expect(entityCustomFields.find((e: any) => e.entityName === 'Product').customFields).toEqual(
            expected,
        );
        expect(customFieldConfig.Product).toEqual(expected);
    });

    it('schema sync finds no difference between the entities and the database', async () => {
        // On MySQL/MariaDB a varchar column on an assignment row used to be rebuilt on every sync
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        const { upQueries } = await dataSource.driver.createSchemaBuilder().log();
        expect(upQueries.map(q => q.query)).toEqual([]);
    });

    it('values are null by default in every channel', async () => {
        for (const token of [E2E_DEFAULT_CHANNEL_TOKEN, CHANNEL_B_TOKEN]) {
            asChannel(token);
            const { product } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
            expect(product.customFields).toEqual({
                channelNote: null,
                globalNote: null,
                channelFeaturedAsset: null,
            });
        }
    });

    it('writes in one channel do not affect another; ordinary fields stay global', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { updateProduct } = await adminClient.query(UPDATE_PRODUCT, {
            input: {
                id: 'T_1',
                customFields: {
                    channelNote: 'default note',
                    globalNote: 'shared',
                    channelFeaturedAssetId: 'T_1',
                },
            },
        });
        expect(updateProduct.customFields).toEqual({
            channelNote: 'default note',
            globalNote: 'shared',
            channelFeaturedAsset: { id: 'T_1' },
        });

        // Stored on the default channel's ProductStore row
        const row = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository('ProductStore')
            .findOneByOrFail({ productId: 1, storeId: 1 });
        expect(row.customFields.channelNote).toBe('default note');

        asChannel(CHANNEL_B_TOKEN);
        const { product: beforeB } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(beforeB.customFields).toEqual({
            channelNote: null,
            globalNote: 'shared',
            channelFeaturedAsset: null,
        });

        await adminClient.query(UPDATE_PRODUCT, {
            input: { id: 'T_1', customFields: { channelNote: 'B note', channelFeaturedAssetId: 'T_2' } },
        });
        const { product: inB } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(inB.customFields).toEqual({
            channelNote: 'B note',
            globalNote: 'shared',
            channelFeaturedAsset: { id: 'T_2' },
        });

        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { product: inDefault } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(inDefault.customFields).toEqual({
            channelNote: 'default note',
            globalNote: 'shared',
            channelFeaturedAsset: { id: 'T_1' },
        });
    });

    it('null clears a Store-scoped value in the active channel only', async () => {
        asChannel(CHANNEL_B_TOKEN);
        await adminClient.query(UPDATE_PRODUCT, {
            input: { id: 'T_1', customFields: { channelFeaturedAssetId: null } },
        });
        const { product: inB } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(inB.customFields.channelFeaturedAsset).toBeNull();
        expect(inB.customFields.channelNote).toBe('B note');

        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { product: inDefault } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(inDefault.customFields.channelFeaturedAsset).toEqual({ id: 'T_1' });
    });

    it('the Shop API reads the value of the active channel', async () => {
        asChannel(CHANNEL_B_TOKEN);
        const { product: inB } = await shopClient.query(SHOP_PRODUCT, { id: 'T_1' });
        expect(inB.customFields).toEqual({ channelNote: 'B note', globalNote: 'shared' });
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { product: inDefault } = await shopClient.query(SHOP_PRODUCT, { id: 'T_1' });
        expect(inDefault.customFields).toEqual({ channelNote: 'default note', globalNote: 'shared' });
    });

    it('lists read per-channel values for every item', async () => {
        asChannel(CHANNEL_B_TOKEN);
        await adminClient.query(UPDATE_PRODUCT, {
            input: { id: 'T_2', customFields: { channelNote: 'B note 2' } },
        });
        const { products } = await adminClient.query(ADMIN_PRODUCTS, {});
        expect(products.items.map((p: any) => [p.id, p.customFields.channelNote])).toEqual([
            ['T_1', 'B note'],
            ['T_2', 'B note 2'],
        ]);
    });

    it('list filter and sort use the active channel value', async () => {
        asChannel(CHANNEL_B_TOKEN);
        const { products: filtered } = await adminClient.query(ADMIN_PRODUCTS, {
            options: { filter: { channelNote: { eq: 'B note' } } },
        });
        expect(filtered.items.map((p: any) => p.id)).toEqual(['T_1']);
        const { products: sorted } = await adminClient.query(ADMIN_PRODUCTS, {
            options: { sort: { channelNote: 'DESC' } },
        });
        expect(sorted.items.map((p: any) => p.id)).toEqual(['T_2', 'T_1']);

        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { products: inDefault } = await adminClient.query(ADMIN_PRODUCTS, {
            options: { filter: { channelNote: { eq: 'B note' } } },
        });
        expect(inDefault.totalItems).toBe(0);
    });

    it('assigning to a new channel copies the values from the active channel, including relations', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(ASSIGN_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_1'] } });
        asChannel(CHANNEL_C_TOKEN);
        const { product } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_1' });
        expect(product.customFields).toEqual({
            channelNote: 'default note',
            globalNote: 'shared',
            channelFeaturedAsset: { id: 'T_1' },
        });
    });

    it('list fields, struct fields and list relations hold a value per channel', async () => {
        const read = async (token: string) => {
            asChannel(token);
            return (await adminClient.query(PRODUCT_LIST_FIELDS, { id: 'T_2' })).product.customFields;
        };
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(UPDATE_PRODUCT_LIST_FIELDS, {
            input: {
                id: 'T_2',
                customFields: {
                    channelTags: ['a', 'b'],
                    channelSpecs: { label: 'default', rank: 1 },
                    channelGalleryIds: ['T_1', 'T_2'],
                },
            },
        });
        asChannel(CHANNEL_B_TOKEN);
        await adminClient.query(UPDATE_PRODUCT_LIST_FIELDS, {
            input: {
                id: 'T_2',
                customFields: {
                    channelTags: ['b only'],
                    channelSpecs: { label: 'B', rank: 2 },
                    channelGalleryIds: ['T_3'],
                },
            },
        });

        const inDefault = {
            channelTags: ['a', 'b'],
            channelSpecs: { label: 'default', rank: 1 },
            channelGallery: [{ id: 'T_1' }, { id: 'T_2' }],
        };
        expect(await read(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual(inDefault);
        expect(await read(CHANNEL_B_TOKEN)).toEqual({
            channelTags: ['b only'],
            channelSpecs: { label: 'B', rank: 2 },
            channelGallery: [{ id: 'T_3' }],
        });

        const ctxB = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const product = await server.app.get(ProductService).findOne(ctxB, 2);
        const values: any = await product!.getChannelCustomFields(ctxB, {
            relations: ['channelGallery'] as any,
        });
        expect(values?.channelGallery.map((a: any) => a.id)).toEqual([3]);

        // The same on ProductVariant, whose junction table name is too long for Postgres and MySQL,
        // so TypeORM shortens it
        const variantGallery = gql`
            query VariantGallery($id: ID!) {
                productVariant(id: $id) {
                    customFields {
                        channelGallery {
                            id
                        }
                    }
                }
            }
        `;
        asChannel(CHANNEL_B_TOKEN);
        await adminClient.query(
            gql`
                mutation UpdateVariantGallery($input: [UpdateProductVariantInput!]!) {
                    updateProductVariants(input: $input) {
                        id
                    }
                }
            `,
            { input: [{ id: 'T_1', customFields: { channelGalleryIds: ['T_2', 'T_3'] } }] },
        );
        const { productVariant: variantInB } = await adminClient.query(variantGallery, { id: 'T_1' });
        expect(variantInB.customFields.channelGallery).toEqual([{ id: 'T_2' }, { id: 'T_3' }]);
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { productVariant: variantInDefault } = await adminClient.query(variantGallery, { id: 'T_1' });
        expect(variantInDefault.customFields.channelGallery).toEqual([]);

        // Assigning to a new channel copies them, including the list relation
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(ASSIGN_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_2'] } });
        expect(await read(CHANNEL_C_TOKEN)).toEqual(inDefault);

        // Removing it from the channel deletes the rows of the list relation's junction table too
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        const junction = dataSource
            .getMetadata('ProductStore')
            .findRelationWithPropertyPath('customFields.channelGallery')!.junctionEntityMetadata!;
        const channelColumn = junction.ownerColumns.find(
            c => c.referencedColumn?.propertyName === 'storeId',
        )!;
        const productColumn = junction.ownerColumns.find(
            c => c.referencedColumn?.propertyName === 'productId',
        )!;
        const galleryRowsInC = () =>
            dataSource
                .createQueryBuilder()
                .select('*')
                .from(junction.tableName, 'j')
                .where(`j.${dataSource.driver.escape(channelColumn.databaseName)} = :channelId`, {
                    channelId: Number(channelCId.replace('T_', '')),
                })
                .andWhere(`j.${dataSource.driver.escape(productColumn.databaseName)} = :productId`, {
                    productId: 2,
                })
                .getRawMany();
        expect(await galleryRowsInC()).toHaveLength(2);
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(REMOVE_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_2'] } });
        expect(await galleryRowsInC()).toEqual([]);
    });

    it('a unique field is unique within each channel', async () => {
        const setSku = (id: string, sku: string) =>
            adminClient.query(
                gql`
                    mutation SetSku($input: UpdateProductInput!) {
                        updateProduct(input: $input) {
                            id
                        }
                    }
                `,
                { input: { id, customFields: { channelSku: sku } } },
            );
        // The error of the unique index, on each database
        const uniqueViolation = /UNIQUE constraint failed|duplicate key value|Duplicate entry/;
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await setSku('T_1', 'SKU-1');
        await expect(setSku('T_2', 'SKU-1')).rejects.toThrow(uniqueViolation);
        // The same value in another channel
        asChannel(CHANNEL_B_TOKEN);
        await setSku('T_1', 'SKU-1');
        await expect(setSku('T_2', 'SKU-1')).rejects.toThrow(uniqueViolation);
        await setSku('T_2', 'SKU-2');

        // Assigning to a channel does not copy a unique value, which another product may use there:
        // T_1 is in channel C, and T_2 is assigned to it from the default channel
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await setSku('T_2', 'SKU-3');
        asChannel(CHANNEL_C_TOKEN);
        await setSku('T_1', 'SKU-3');
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(ASSIGN_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_2'] } });
        asChannel(CHANNEL_C_TOKEN);
        const { product: copied } = await adminClient.query(
            gql`
                query CopiedSku($id: ID!) {
                    product(id: $id) {
                        customFields {
                            channelSku
                            channelTags
                        }
                    }
                }
            `,
            { id: 'T_2' },
        );
        // The other values are copied
        expect(copied.customFields).toEqual({ channelSku: null, channelTags: ['a', 'b'] });
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(REMOVE_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_2'] } });

        const index = server.app
            .get(TransactionalConnection)
            .rawConnection.getMetadata('ProductStore')
            .indices.find(i => i.columns.some(c => c.propertyPath === 'customFields.channelSku'));
        expect(index?.isUnique).toBe(true);
        expect(index?.columns.map(c => c.propertyPath)).toEqual(['storeId', 'customFields.channelSku']);

        // The Listing table also holds the rows of Sellers, so the index is per Seller as well
        const listingIndex = server.app
            .get(TransactionalConnection)
            .rawConnection.getMetadata('Listing')
            .indices.find(i => i.columns.some(c => c.propertyPath === 'customFields.channelGtin'));
        expect(listingIndex?.isUnique).toBe(true);
        expect(listingIndex?.columns.map(c => c.propertyPath)).toEqual([
            'storeId',
            'sellerScopeKey',
            'customFields.channelGtin',
        ]);
    });

    it('a secret field is encrypted on the row, redacted without ReadSecret, and kept on a placeholder', async () => {
        const query = gql`
            query ProductApiKey($id: ID!) {
                product(id: $id) {
                    customFields {
                        channelApiKey
                    }
                }
            }
        `;
        const setKey = (key: string) =>
            adminClient.query(
                gql`
                    mutation SetApiKey($input: UpdateProductInput!) {
                        updateProduct(input: $input) {
                            id
                        }
                    }
                `,
                { input: { id: 'T_1', customFields: { channelApiKey: key } } },
            );
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await setKey('key in default');
        asChannel(CHANNEL_B_TOKEN);
        await setKey('key in B');

        // The SuperAdmin has the ReadSecret permission
        expect((await adminClient.query(query, { id: 'T_1' })).product.customFields.channelApiKey).toBe(
            'key in B',
        );
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        expect((await adminClient.query(query, { id: 'T_1' })).product.customFields.channelApiKey).toBe(
            'key in default',
        );

        // Stored encrypted on the ProductStore row
        const dataSource = server.app.get(TransactionalConnection).rawConnection;
        const column = dataSource
            .getMetadata('ProductStore')
            .findColumnWithPropertyPath('customFields.channelApiKey')!;
        const [row] = await dataSource
            .createQueryBuilder()
            .select(`pc.${dataSource.driver.escape(column.databaseName)}`, 'value')
            .from('product_store', 'pc')
            .where(
                `pc.${dataSource.driver.escape('productId')} = 1 AND pc.${dataSource.driver.escape('storeId')} = 1`,
            )
            .getRawMany();
        expect(row.value).toBeTruthy();
        expect(row.value).not.toContain('key in default');

        // The Shop API has no ReadSecret permission
        asChannel(CHANNEL_B_TOKEN);
        const { product: inShop } = await shopClient.query(query, { id: 'T_1' });
        expect(inShop.customFields.channelApiKey).toBe(REDACTED_SECRET_PLACEHOLDER);

        // Saving the placeholder back keeps the stored value of that channel
        await setKey(REDACTED_SECRET_PLACEHOLDER);
        expect((await adminClient.query(query, { id: 'T_1' })).product.customFields.channelApiKey).toBe(
            'key in B',
        );
    });

    it('duplicating an entity copies its Store-scoped values in the active channel, except unique ones', async () => {
        asChannel(CHANNEL_B_TOKEN);
        // A list relation is copied too
        await adminClient.query(UPDATE_PRODUCT_LIST_FIELDS, {
            input: { id: 'T_1', customFields: { channelGalleryIds: ['T_1', 'T_2'] } },
        });
        const { duplicateEntity } = await adminClient.query(
            gql`
                mutation Duplicate($input: DuplicateEntityInput!) {
                    duplicateEntity(input: $input) {
                        ... on DuplicateEntitySuccess {
                            newEntityId
                        }
                        ... on DuplicateEntityError {
                            message
                            duplicationError
                        }
                    }
                }
            `,
            {
                input: {
                    entityName: 'Product',
                    entityId: 'T_1',
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'false' }],
                    },
                },
            },
        );
        expect(duplicateEntity.newEntityId).toBeDefined();
        const read = gql`
            query Copy($id: ID!) {
                product(id: $id) {
                    customFields {
                        channelNote
                        channelPriority
                        channelSku
                        channelApiKey
                        globalNote
                        channelGallery {
                            id
                        }
                    }
                }
            }
        `;
        const { product: copy } = await adminClient.query(read, { id: duplicateEntity.newEntityId });
        expect(copy.customFields).toEqual({
            channelNote: 'B note',
            channelPriority: 5,
            // unique within the channel, so it is not copied
            channelSku: null,
            channelApiKey: 'key in B',
            globalNote: 'shared',
            channelGallery: [{ id: 'T_1' }, { id: 'T_2' }],
        });
    });

    it('createProduct writes Store-scoped values to the active channel only', async () => {
        asChannel(CHANNEL_B_TOKEN);
        const { createProduct } = await adminClient.query(
            gql`
                mutation CreateProduct($input: CreateProductInput!) {
                    createProduct(input: $input) {
                        ${PRODUCT_FIELDS}
                    }
                }
            `,
            {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'CF', slug: 'cf', description: '' },
                    ],
                    customFields: { channelNote: 'created in B', globalNote: 'g' },
                },
            },
        );
        expect(createProduct.customFields.channelNote).toBe('created in B');
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { product } = await adminClient.query(ADMIN_PRODUCT, { id: createProduct.id });
        expect(product.customFields).toEqual({
            channelNote: null,
            globalNote: 'g',
            channelFeaturedAsset: null,
        });
    });

    it('a defaultValue is the initial value in each channel, with no fallback between channels', async () => {
        const priority = async (token: string, id: string) => {
            asChannel(token);
            const { product } = await adminClient.query(PRODUCT_PRIORITY, { id });
            return product.customFields.channelPriority;
        };
        // Assignment rows which existed before any write get the column default
        expect(await priority(E2E_DEFAULT_CHANNEL_TOKEN, 'T_2')).toBe(5);
        expect(await priority(CHANNEL_B_TOKEN, 'T_2')).toBe(5);

        asChannel(CHANNEL_B_TOKEN);
        await adminClient.query(UPDATE_PRODUCT, {
            input: { id: 'T_2', customFields: { channelPriority: 9 } },
        });
        expect(await priority(CHANNEL_B_TOKEN, 'T_2')).toBe(9);
        expect(await priority(E2E_DEFAULT_CHANNEL_TOKEN, 'T_2')).toBe(5);

        // A new entity gets the default in every channel it is created in
        asChannel(CHANNEL_B_TOKEN);
        const { createProduct } = await adminClient.query(
            gql`
                mutation CreateProduct($input: CreateProductInput!) {
                    createProduct(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Prio', slug: 'prio', description: '' },
                    ],
                },
            },
        );
        expect(await priority(CHANNEL_B_TOKEN, createProduct.id)).toBe(5);
        expect(await priority(E2E_DEFAULT_CHANNEL_TOKEN, createProduct.id)).toBe(5);
    });

    it('product.getChannelCustomFields(ctx) reads the values of the ctx channel', async () => {
        const requestContextService = server.app.get(RequestContextService);
        const productService = server.app.get(ProductService);
        const ctxDefault = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const ctxB = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: CHANNEL_B_TOKEN,
        });

        // A translated entity from a service, as plugin code would get it
        const inDefault = await productService.findOne(ctxDefault, 1);
        // Like ordinary relation custom fields, the foreign key is exposed as `<name>Id`
        expect(await inDefault!.getChannelCustomFields(ctxDefault)).toEqual({
            channelNote: 'default note',
            channelPriority: 5,
            channelFeaturedAssetId: 1,
            channelTags: null,
            channelSku: 'SKU-1',
            // Decrypted: getChannelCustomFields() is for server-side code, like entity.customFields
            channelApiKey: 'key in default',
            channelSpecs: null,
        });
        expect(await inDefault!.getChannelCustomFields(ctxB)).toEqual({
            channelNote: 'B note',
            channelPriority: 5,
            channelFeaturedAssetId: null,
            channelTags: null,
            channelSku: 'SKU-1',
            channelApiKey: 'key in B',
            channelSpecs: null,
        });
        expect(await inDefault!.getChannelCustomFields(ctxDefault, { channelId: ctxB.channelId })).toEqual({
            channelNote: 'B note',
            channelPriority: 5,
            channelFeaturedAssetId: null,
            channelTags: null,
            channelSku: 'SKU-1',
            channelApiKey: 'key in B',
            channelSpecs: null,
        });

        // Relation fields on request
        const withAsset = await inDefault!.getChannelCustomFields(ctxDefault, {
            relations: ['channelFeaturedAsset'] as any,
        });
        expect((withAsset as any)?.channelFeaturedAsset).toEqual(expect.objectContaining({ id: 1 }));
        await expect(
            // The type only accepts relation fields; this checks the error for untyped callers
            inDefault!.getChannelCustomFields(ctxDefault, { relations: ['channelNote'] as any }),
        ).rejects.toThrow('is not a Store-scoped relation custom field');

        // Not assigned to channel B
        const notInB = await productService.findOne(ctxDefault, 3);
        expect(await notInB!.getChannelCustomFields(ctxB)).toBeUndefined();

        const getAssignments = vi.spyOn(server.app.get(ChannelAssignmentService), 'getAssignments');
        // The spy is on a singleton, which background work also calls: e.g. the
        // apply-collection-filters job started by the createProduct calls of earlier tests loads
        // Collections with its own RequestContext. So only the Product reads made with ctxB count.
        const productReadsInB = () =>
            getAssignments.mock.calls.filter(([ctx, entityType]) => ctx === ctxB && entityType === Product);
        try {
            // Loaded with a RequestContext, the rows of that channel are joined, so no query
            const products = await productService.findByIds(ctxB, [1, 2]);
            getAssignments.mockClear();
            const values = await Promise.all(products.map(p => p.getChannelCustomFields(ctxB)));
            const notesById = Object.fromEntries(
                products.map((p, i) => [p.id, (values[i] as any)?.channelNote]),
            );
            expect(notesById).toEqual({ 1: 'B note', 2: 'B note 2' });
            expect(productReadsInB()).toHaveLength(0);

            // Otherwise, reads made in the same tick share one query
            const raw = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Product)
                .findBy({ id: In([1, 2]) });
            const rawValues = await Promise.all(raw.map(p => p.getChannelCustomFields(ctxB)));
            expect(rawValues.map((v: any) => v?.channelNote).sort()).toEqual(['B note', 'B note 2']);
            expect(productReadsInB()).toHaveLength(1);
        } finally {
            getAssignments.mockRestore();
        }
    });

    it('entity.customFields holds the values of the ctx channel when loaded with a RequestContext', async () => {
        const requestContextService = server.app.get(RequestContextService);
        const productService = server.app.get(ProductService);
        const ctxDefault = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const ctxB = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: CHANNEL_B_TOKEN,
        });

        const inDefault: any = await productService.findOne(ctxDefault, 1);
        expect(inDefault.customFields.channelNote).toBe('default note');
        expect(inDefault.customFields.channelFeaturedAssetId).toBe(1);
        expect(inDefault.customFields.globalNote).toBe('shared');
        const inB: any = await productService.findOne(ctxB, 1);
        expect(inB.customFields.channelNote).toBe('B note');

        // Lists
        const { items } = await productService.findAll(ctxB, {});
        expect((items.find(p => p.id === 2) as any).customFields.channelNote).toBe('B note 2');
        // Entities of loaded relations
        const variant: any = await server.app.get(ProductVariantService).findOne(ctxB, 1, ['product']);
        expect(variant.product.customFields.channelNote).toBe('B note');
        // Repositories and QueryBuilders of the TransactionalConnection
        const connection = server.app.get(TransactionalConnection);
        const fromQb: any = await connection
            .getRepository(ctxB, Product)
            .createQueryBuilder('product')
            .where('product.id = :id', { id: 1 })
            .getOne();
        expect(fromQb.customFields.channelNote).toBe('B note');
        // Not assigned to the channel
        const notInB: any = await connection.getRepository(ctxB, Product).findOne({ where: { id: 3 } });
        expect(notInB.customFields.channelNote).toBeNull();

        // Without a RequestContext the value is not loaded, so reading it throws
        const raw: any = await connection.rawConnection.getRepository(Product).findOne({ where: { id: 1 } });
        expect(() => raw.customFields.channelNote).toThrow(
            '"channelNote" is a Store-scoped custom field of Product, whose value is only set on entities ' +
                'loaded with a RequestContext',
        );
        expect(() => raw.customFields.channelFeaturedAssetId).toThrow('"channelFeaturedAssetId"');
        expect(Object.keys(raw.customFields)).not.toContain('channelNote');
    });

    it('saving an entity with the TransactionalConnection writes its changed values to the ctx channel', async () => {
        const requestContextService = server.app.get(RequestContextService);
        const ctxDefault = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const ctxB = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: CHANNEL_B_TOKEN,
        });
        const connection = server.app.get(TransactionalConnection);
        const repo = connection.getRepository(ctxB, Product);
        const product: any = await repo.findOne({ where: { id: 1 } });
        product.customFields.channelNote = 'saved in B';
        // A single relation, by its id
        product.customFields.channelFeaturedAssetId = 2;
        // The values are written with the repository of the assignment entity, taken with ctxB. The
        // spy is on a singleton which background work also calls (e.g. the apply-collection-filters
        // job started by the createProduct calls of earlier tests), so only those calls count.
        const { target: assignmentEntity } = server.app
            .get(ChannelAssignmentService)
            .getMetadataOrThrow(Product);
        const getRepository = vi.spyOn(connection, 'getRepository');
        const assignmentRepositoriesInB = () =>
            getRepository.mock.calls.filter(([ctx, target]) => ctx === ctxB && target === assignmentEntity);
        try {
            await repo.save(product);
            expect(assignmentRepositoriesInB().length).toBeGreaterThan(0);

            const inB = await product.getChannelCustomFields(ctxB);
            expect(inB).toEqual(
                expect.objectContaining({ channelNote: 'saved in B', channelFeaturedAssetId: 2 }),
            );
            const inDefault = await product.getChannelCustomFields(ctxDefault);
            expect(inDefault).toEqual(
                expect.objectContaining({ channelNote: 'default note', channelFeaturedAssetId: 1 }),
            );

            // Saving it again without changes does not write the assignment row
            getRepository.mockClear();
            await repo.save(product);
            expect(assignmentRepositoriesInB()).toHaveLength(0);
        } finally {
            getRepository.mockRestore();
        }

        // Restore the values of channel B for the other tests
        product.customFields.channelNote = 'B note';
        product.customFields.channelFeaturedAssetId = null;
        await repo.save(product);
        expect(await product.getChannelCustomFields(ctxB)).toEqual(
            expect.objectContaining({ channelNote: 'B note', channelFeaturedAssetId: null }),
        );
    });

    // Postgres rejects FOR UPDATE on the nullable side of an outer join, and needs the selected
    // columns in the GROUP BY, so such queries must not join the assignment row
    it('queries with a lock or a GROUP BY work for entities with Store-scoped fields', async () => {
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const connection = server.app.get(TransactionalConnection);

        // As CollectionService.getCollectionsByProductId(), which serves Product.collections
        const collections = await server.app.get(CollectionService).getCollectionsByProductId(ctx, 1, false);
        expect(Array.isArray(collections)).toBe(true);

        // As OrderService locks Promotions and Orders. Locks are not supported by sqljs.
        if (process.env.DB && process.env.DB !== 'sqljs') {
            await connection.withTransaction(ctx, async txCtx => {
                const promotions = await connection
                    .getRepository(txCtx, Promotion)
                    .createQueryBuilder('promotion')
                    .setLock('pessimistic_write')
                    .getMany();
                expect(Array.isArray(promotions)).toBe(true);
                const order = await connection
                    .getRepository(txCtx, Order)
                    .findOne({ where: { id: 1 }, lock: { mode: 'pessimistic_write' } });
                expect(order === null || (order.customFields as any).channelLabel === null).toBe(true);
            });
        }
    });

    it('findOne() keeps the contract of TypeORM', async () => {
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const repo = server.app.get(TransactionalConnection).getRepository(ctx, Product);
        await expect(repo.findOne({})).rejects.toThrow(
            'You must provide selection conditions in order to find a single row.',
        );
        const product = await repo.findOne({ where: { enabled: true }, relations: { variants: true } });
        expect(product).toBeDefined();
    });

    it('saving a plain object writes its Store-scoped values', async () => {
        const ctxB = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const repo = server.app.get(TransactionalConnection).getRepository(ctxB, Product);
        await repo.save({ id: 1, customFields: { channelNote: 'plain object' } } as any);
        const product = await repo.findOne({ where: { id: 1 } });
        expect((product!.customFields as any).channelNote).toBe('plain object');
        await repo.save({ id: 1, customFields: { channelNote: 'B note' } } as any);
    });

    it('reads null for an entity which is not assigned to the Channel', async () => {
        // T_3 is only in the default channel
        const ctxB = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const values = await server.app
            .get(ChannelAssignmentService)
            .getCustomFieldValues(ctxB, 'Product', 3, ['channelNote']);
        expect(values).toEqual({ channelNote: null });
    });

    it('removing an entity from a Channel deletes its values there', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        // T_1 was assigned to channel C, copying its default channel values
        await adminClient.query(REMOVE_PRODUCTS, { input: { channelId: channelCId, productIds: ['T_1'] } });
        const rows = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository('ProductStore')
            .findBy({ productId: 1, storeId: Number(channelCId.replace('T_', '')) });
        expect(rows).toEqual([]);
    });

    it('works for other ChannelAware entities: StockLocation create and update', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createStockLocation } = await adminClient.query(CREATE_STOCK_LOCATION, {
            input: { name: 'Warehouse', customFields: { channelLabel: 'created' } },
        });
        expect(createStockLocation.customFields.channelLabel).toBe('created');
        const { updateStockLocation } = await adminClient.query(UPDATE_STOCK_LOCATION, {
            input: { id: createStockLocation.id, customFields: { channelLabel: 'updated' } },
        });
        expect(updateStockLocation.customFields.channelLabel).toBe('updated');

        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const stockLocation = await server.app
            .get(StockLocationService)
            .findOne(ctx, Number(createStockLocation.id.replace('T_', '')));
        expect(await stockLocation!.getChannelCustomFields(ctx)).toEqual({ channelLabel: 'updated' });
    });

    it('EntityHydrator rejects Store-scoped custom fields and points to getChannelCustomFields()', async () => {
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
        });
        const hydrator = server.app.get(EntityHydrator);
        const product = await server.app.get(ProductService).findOne(ctx, 1);
        await expect(
            hydrator.hydrate(ctx, product!, { relations: ['customFields.channelFeaturedAsset'] }),
        ).rejects.toThrow(
            'Cannot hydrate "customFields.channelFeaturedAsset": "channelFeaturedAsset" is a Store-scoped ' +
                'custom field of Product',
        );
        // Also on a related entity
        const variant = await server.app.get(ProductVariantService).findOne(ctx, 1);
        await expect(
            hydrator.hydrate(ctx, variant!, { relations: ['product.customFields.channelFeaturedAsset'] }),
        ).rejects.toThrow(
            "getChannelCustomFields(ctx, { relations: ['channelFeaturedAsset'] }) on the Product",
        );
    });

    it('saves the values of a guest Customer created by setCustomerForOrder', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(SET_CUSTOMER, {
            input: {
                emailAddress: 'guest@channel-scoped.test',
                firstName: 'Guest',
                lastName: 'Shopper',
                customFields: { channelNickname: 'nick' },
            },
        });
        expect(setCustomerForOrder.customer.emailAddress).toBe('guest@channel-scoped.test');
        const { customers } = await adminClient.query(CUSTOMER_BY_EMAIL, {
            options: { filter: { emailAddress: { eq: 'guest@channel-scoped.test' } } },
        });
        expect(customers.items[0].customFields.channelNickname).toBe('nick');
    });

    // A Store import writes the values for its Store. A shared import (in a global context) writes
    // none: see import.e2e-spec.ts.
    it('saves the values of a Product created by the FastImporterService in a Store import', async () => {
        const importer = server.app.get(FastImporterService);
        const ctxB = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const productId = await importer.createProduct(
            {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Imported', slug: 'imported', description: '' },
                ],
                // Relations as the Importer gives them: keyed by the field name
                customFields: {
                    channelNote: 'imported',
                    channelFeaturedAsset: { id: 1 },
                    channelGallery: [{ id: 1 }, { id: 2 }],
                },
            } as any,
            ctxB,
        );
        const values = await server.app
            .get(ChannelAssignmentService)
            .getCustomFieldValues(ctxB, 'Product', productId, ['channelNote']);
        expect(values).toEqual({ channelNote: 'imported' });
        const product = await server.app
            .get(TransactionalConnection)
            .getRepository(ctxB, Product)
            .findOne({ where: { id: productId } });
        const withRelations: any = await product!.getChannelCustomFields(ctxB, {
            relations: ['channelGallery'] as any,
        });
        expect((withRelations as any)?.channelFeaturedAssetId).toBe(1);
        expect(withRelations?.channelGallery?.map((a: any) => a.id).sort()).toEqual([1, 2]);
        expect(server.app.get(ChannelAssignmentService).getMetadata(Product)?.dataProperties).toContain(
            'customFields',
        );
    });

    // Regression tests from the review of #5749

    it('entities with Store-scoped fields can be put in job data', async () => {
        const ctxB = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const loaded = await server.app.get(ProductService).findOne(ctxB, 1);
        // Loaded without a RequestContext, so the channel-scoped names are getters which throw
        const raw = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Product)
            .findOne({ where: { id: 1 } });
        const job = new Job({ queueName: 'test', data: { loaded, raw } as any });
        expect((job.data as any).loaded.customFields.channelNote).toBe('B note');
        expect((job.data as any).raw.customFields).not.toHaveProperty('channelNote');
        expect((job.data as any).raw.customFields.globalNote).toBe('shared');
    });

    it('createCustomer for a Customer registered in another channel saves its Store-scoped values', async () => {
        const createCustomer = gql`
            mutation CreateCustomer($input: CreateCustomerInput!, $password: String) {
                createCustomer(input: $input, password: $password) {
                    ... on Customer {
                        id
                        customFields {
                            channelNickname
                        }
                    }
                    ... on ErrorResult {
                        errorCode
                        message
                    }
                }
            }
        `;
        const input = {
            emailAddress: 'registered@channel-scoped.test',
            firstName: 'Reg',
            lastName: 'Istered',
        };
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { createCustomer: inDefault } = await adminClient.query(createCustomer, {
            input: { ...input, customFields: { channelNickname: 'Dee' } },
            password: 'test',
        });
        expect(inDefault.customFields.channelNickname).toBe('Dee');

        asChannel(CHANNEL_B_TOKEN);
        const { createCustomer: inB } = await adminClient.query(createCustomer, {
            input: { ...input, customFields: { channelNickname: 'Bee' } },
        });
        expect(inB.id).toBe(inDefault.id);
        const { customers } = await adminClient.query(CUSTOMER_BY_EMAIL, {
            options: { filter: { emailAddress: { eq: input.emailAddress } } },
        });
        expect(customers.items[0].customFields.channelNickname).toBe('Bee');
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { customers: inDefaultAfter } = await adminClient.query(CUSTOMER_BY_EMAIL, {
            options: { filter: { emailAddress: { eq: input.emailAddress } } },
        });
        expect(inDefaultAfter.items[0].customFields.channelNickname).toBe('Dee');
    });

    it('setCustomerForOrder in another channel links an existing guest Customer without its values', async () => {
        // guest@channel-scoped.test has channelNickname 'nick' in the default channel. The values
        // belong to the link to each Store, so the new link to the Store of channel B has none.
        asChannel(CHANNEL_B_TOKEN);
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_1', quantity: 1 });
        const { setCustomerForOrder } = await shopClient.query(SET_CUSTOMER, {
            input: { emailAddress: 'guest@channel-scoped.test', firstName: 'Guest', lastName: 'Shopper' },
        });
        expect(setCustomerForOrder.customer.emailAddress).toBe('guest@channel-scoped.test');
        const { customers } = await adminClient.query(CUSTOMER_BY_EMAIL, {
            options: { filter: { emailAddress: { eq: 'guest@channel-scoped.test' } } },
        });
        expect(customers.items[0].customFields.channelNickname).toBeNull();
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { customers: inDefault } = await adminClient.query(CUSTOMER_BY_EMAIL, {
            options: { filter: { emailAddress: { eq: 'guest@channel-scoped.test' } } },
        });
        expect(inDefault.items[0].customFields.channelNickname).toBe('nick');
    });

    it('modifyOrder saves Store-scoped Order fields', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(SET_CUSTOMER, {
            input: { emailAddress: 'modify@channel-scoped.test', firstName: 'Mo', lastName: 'Dify' },
        });
        await proceedToArrangingPayment(shopClient);
        const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        const { transitionOrderToState } = await adminClient.query(
            gql`
                mutation Transition($id: ID!) {
                    transitionOrderToState(id: $id, state: "Modifying") {
                        ... on Order {
                            state
                        }
                    }
                }
            `,
            { id: order.id },
        );
        expect(transitionOrderToState.state).toBe('Modifying');
        const { modifyOrder } = await adminClient.query(
            gql`
                mutation Modify($input: ModifyOrderInput!) {
                    modifyOrder(input: $input) {
                        ... on Order {
                            id
                        }
                        ... on ErrorResult {
                            errorCode
                            message
                        }
                    }
                }
            `,
            { input: { orderId: order.id, dryRun: false, customFields: { channelLabel: 'AM' } } },
        );
        expect(modifyOrder.id).toBe(order.id);
        const { order: modified } = await adminClient.query(
            gql`
                query Order($id: ID!) {
                    order(id: $id) {
                        customFields {
                            channelLabel
                        }
                    }
                }
            `,
            { id: order.id },
        );
        expect(modified.customFields.channelLabel).toBe('AM');
    });

    it('shipping and payment method types of the Shop and Admin APIs resolve Store-scoped fields', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(
            gql`
                mutation ($input: UpdateShippingMethodInput!) {
                    updateShippingMethod(input: $input) {
                        id
                    }
                }
            `,
            { input: { id: 'T_1', translations: [], customFields: { carrierNote: 'carrier note' } } },
        );
        await adminClient.query(
            gql`
                mutation ($input: UpdatePaymentMethodInput!) {
                    updatePaymentMethod(input: $input) {
                        id
                    }
                }
            `,
            { input: { id: 'T_1', translations: [], customFields: { methodNote: 'method note' } } },
        );
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { productVariantId: 'T_1', quantity: 1 });
        const shop = await shopClient.query(gql`
            {
                activeShippingMethods {
                    id
                    customFields {
                        carrierNote
                    }
                }
                activePaymentMethods {
                    id
                    customFields {
                        methodNote
                    }
                }
                eligibleShippingMethods {
                    id
                    customFields {
                        carrierNote
                    }
                }
                eligiblePaymentMethods {
                    id
                    customFields {
                        methodNote
                    }
                }
            }
        `);
        const byId = (items: any[], id: string) => items.find(item => item.id === id).customFields;
        expect(byId(shop.activeShippingMethods, 'T_1')).toEqual({ carrierNote: 'carrier note' });
        expect(byId(shop.activePaymentMethods, 'T_1')).toEqual({ methodNote: 'method note' });
        expect(byId(shop.eligibleShippingMethods, 'T_1')).toEqual({ carrierNote: 'carrier note' });
        expect(byId(shop.eligiblePaymentMethods, 'T_1')).toEqual({ methodNote: 'method note' });

        // Admin ShippingMethodQuote
        const { createDraftOrder } = await adminClient.query(gql`
            mutation {
                createDraftOrder {
                    id
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($orderId: ID!) {
                    addItemToDraftOrder(orderId: $orderId, input: { productVariantId: "T_1", quantity: 1 }) {
                        ... on Order {
                            id
                        }
                    }
                }
            `,
            { orderId: createDraftOrder.id },
        );
        await adminClient.query(
            gql`
                mutation ($orderId: ID!) {
                    setDraftOrderShippingAddress(
                        orderId: $orderId
                        input: { streetLine1: "1 street", countryCode: "US" }
                    ) {
                        id
                    }
                }
            `,
            { orderId: createDraftOrder.id },
        );
        const { eligibleShippingMethodsForDraftOrder } = await adminClient.query(
            gql`
                query ($orderId: ID!) {
                    eligibleShippingMethodsForDraftOrder(orderId: $orderId) {
                        id
                        customFields {
                            carrierNote
                        }
                    }
                }
            `,
            { orderId: createDraftOrder.id },
        );
        expect(byId(eligibleShippingMethodsForDraftOrder, 'T_1')).toEqual({ carrierNote: 'carrier note' });
    });

    it('lists which are not scoped to a channel filter and sort by Store-scoped fields of the active channel', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(
            gql`
                mutation ($input: [UpdateProductVariantInput!]!) {
                    updateProductVariants(input: $input) {
                        id
                    }
                }
            `,
            {
                input: [
                    { id: 'T_1', customFields: { channelBarcode: 'd' } },
                    { id: 'T_2', customFields: { channelBarcode: 'c' } },
                    { id: 'T_3', customFields: { channelBarcode: 'b' } },
                    { id: 'T_4', customFields: { channelBarcode: 'a' } },
                ],
            },
        );
        // Product.variantList is built without a channelId
        const variantList = gql`
            query ($options: ProductVariantListOptions) {
                product(id: "T_1") {
                    variantList(options: $options) {
                        items {
                            id
                        }
                    }
                }
            }
        `;
        const { product: sorted } = await adminClient.query(variantList, {
            options: { sort: { channelBarcode: 'ASC' } },
        });
        expect(sorted.variantList.items.map((v: any) => v.id)).toEqual(['T_4', 'T_3', 'T_2', 'T_1']);
        const { product: filtered } = await adminClient.query(variantList, {
            options: { filter: { channelBarcode: { eq: 'c' } } },
        });
        expect(filtered.variantList.items.map((v: any) => v.id)).toEqual(['T_2']);
        // Other channels have their own values: none in channel B
        asChannel(CHANNEL_B_TOKEN);
        const { product: inB } = await adminClient.query(variantList, {
            options: { filter: { channelBarcode: { eq: 'c' } } },
        });
        expect(inB.variantList.items).toEqual([]);
    });

    it('lists filter and sort by a Store-scoped single relation', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const products = gql`
            query ($options: ProductListOptions) {
                products(options: $options) {
                    items {
                        id
                        customFields {
                            channelFeaturedAssetId
                        }
                    }
                }
            }
        `;
        const { products: filtered } = await adminClient.query(products, {
            options: { filter: { channelFeaturedAssetId: { eq: 'T_1' } } },
        });
        expect(filtered.items.map((p: any) => p.id)).toContain('T_1');
        expect(filtered.items.every((p: any) => p.customFields.channelFeaturedAssetId === 'T_1')).toBe(true);
        for (const sort of [{ channelFeaturedAssetId: 'DESC' }, { channelFeaturedAsset: 'DESC' }]) {
            const { products: sorted } = await adminClient.query(products, { options: { sort, take: 3 } });
            expect(sorted.items.length).toBeGreaterThan(0);
        }
    });

    it('customFields.<name>Id of a Store-scoped single relation resolves to the id', async () => {
        asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
        const { product } = await adminClient.query(gql`
            {
                product(id: "T_1") {
                    customFields {
                        channelFeaturedAsset {
                            id
                        }
                        channelFeaturedAssetId
                    }
                }
            }
        `);
        expect(product.customFields).toEqual({
            channelFeaturedAsset: { id: 'T_1' },
            channelFeaturedAssetId: 'T_1',
        });
    });

    it('reads and writes without a Store throw an error', async () => {
        const product = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Product)
            .findOne({ where: { id: 1 } });
        await expect(product!.getChannelCustomFields(RequestContext.empty())).rejects.toThrow(
            'error.request-context-global-without-store',
        );
        await expect(
            server.app
                .get(ChannelAssignmentService)
                .updateCustomFields(RequestContext.empty(), Product, 1, undefined as any, {
                    channelNote: 'x',
                }),
        ).rejects.toThrow(
            'Assignment rows are read and written for a Store (or Channel), but no id was given',
        );
    });

    // #5793 — unknown ids in relation input are rejected, also for Store-scoped relations
    it('rejects an unknown id in Store-scoped relation input', async () => {
        asChannel(CHANNEL_B_TOKEN);
        await expect(
            adminClient.query(UPDATE_PRODUCT, {
                input: { id: 'T_1', customFields: { channelFeaturedAssetId: 'T_999' } },
            }),
        ).rejects.toThrow('No Asset with the id "999" could be found');
        await expect(
            adminClient.query(UPDATE_PRODUCT_LIST_FIELDS, {
                input: { id: 'T_1', customFields: { channelGalleryIds: ['T_1', 'T_999'] } },
            }),
        ).rejects.toThrow('No Asset with the id "999" could be found');
    });

    describe('in a Store whose globalCatalog is ALL', () => {
        const rowsOf = (
            table: 'ProductStore' | 'Listing' | 'CollectionStore',
            where: Record<string, unknown>,
        ) => server.app.get(TransactionalConnection).rawConnection.getRepository(table).findBy(where);
        let storeC: number;

        beforeAll(async () => {
            storeC = Number(channelCId.replace('T_', ''));
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        updateChannel(input: { id: $id, globalCatalog: ALL }) {
                            ... on Channel {
                                id
                            }
                        }
                    }
                `,
                { id: channelCId },
            );
        });

        it('a global product without a row reads null, and defaultValue, before any write', async () => {
            // T_5 was never assigned to channel C, so it is listed there without a row
            expect(await rowsOf('ProductStore', { productId: 5, storeId: storeC })).toEqual([]);
            asChannel(CHANNEL_C_TOKEN);
            const { product } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_5' });
            expect(product.customFields).toEqual({
                channelNote: null,
                globalNote: null,
                channelFeaturedAsset: null,
            });
            const { product: withPriority } = await adminClient.query(PRODUCT_PRIORITY, { id: 'T_5' });
            expect(withPriority.customFields.channelPriority).toBe(5);
        });

        it('setting a value writes an override row, which keeps the product listed', async () => {
            asChannel(CHANNEL_C_TOKEN);
            const { updateProduct } = await adminClient.query(UPDATE_PRODUCT, {
                input: { id: 'T_5', customFields: { channelNote: 'override in C' } },
            });
            expect(updateProduct.customFields.channelNote).toBe('override in C');
            expect(await rowsOf('ProductStore', { productId: 5, storeId: storeC })).toEqual([
                expect.objectContaining({ enabled: true }),
            ]);
            const { product } = await shopClient.query(SHOP_PRODUCT, { id: 'T_5' });
            expect(product?.customFields.channelNote).toBe('override in C');
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product: inDefault } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_5' });
            expect(inDefault.customFields.channelNote).toBeNull();
        });

        it('a relation value given as input writes the override row too', async () => {
            expect(await rowsOf('ProductStore', { productId: 6, storeId: storeC })).toEqual([]);
            asChannel(CHANNEL_C_TOKEN);
            const { updateProduct } = await adminClient.query(UPDATE_PRODUCT, {
                input: { id: 'T_6', customFields: { channelFeaturedAssetId: 'T_2' } },
            });
            expect(updateProduct.customFields.channelFeaturedAsset).toEqual({ id: 'T_2' });
            expect(await rowsOf('ProductStore', { productId: 6, storeId: storeC })).toHaveLength(1);
        });

        it('a variant value writes an override Listing for the shop', async () => {
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const { product } = await adminClient.query(
                gql`
                    query ($id: ID!) {
                        product(id: $id) {
                            variants {
                                id
                            }
                        }
                    }
                `,
                { id: 'T_7' },
            );
            const variantId = product.variants[0].id;
            const productVariantId = Number(variantId.replace('T_', ''));
            expect(await rowsOf('Listing', { productVariantId, storeId: storeC })).toEqual([]);
            asChannel(CHANNEL_C_TOKEN);
            const { updateProductVariants } = await adminClient.query(
                gql`
                    mutation ($input: [UpdateProductVariantInput!]!) {
                        updateProductVariants(input: $input) {
                            id
                            customFields {
                                channelBarcode
                            }
                        }
                    }
                `,
                { input: [{ id: variantId, customFields: { channelBarcode: 'barcode in C' } }] },
            );
            expect(updateProductVariants[0].customFields.channelBarcode).toBe('barcode in C');
            expect(await rowsOf('Listing', { productVariantId, storeId: storeC })).toEqual([
                expect.objectContaining({ sellerId: null, status: 'APPROVED' }),
            ]);
        });
        // A member without a row reads the defaultValue on every read path
        it('getChannelCustomFields() and getCustomFieldValues() read the defaultValue without a row', async () => {
            expect(await rowsOf('ProductStore', { productId: 8, storeId: storeC })).toEqual([]);
            const ctxC = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', channelOrToken: CHANNEL_C_TOKEN });
            const product = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Product)
                .findOne({ where: { id: 8 } });
            expect(await product!.getChannelCustomFields(ctxC)).toEqual(
                expect.objectContaining({ channelNote: null, channelPriority: 5 }),
            );
            const values = await server.app
                .get(ChannelAssignmentService)
                .getCustomFieldValues(ctxC, 'Product', 8, ['channelNote', 'channelPriority']);
            expect(values).toEqual({ channelNote: null, channelPriority: 5 });
        });

        it('list filter and sort read the defaultValue of a member without a row', async () => {
            asChannel(CHANNEL_C_TOKEN);
            // T_9 below the default, T_12 above it, T_13 an explicit null on its row; T_8 has no row
            for (const [id, channelPriority] of [
                ['T_9', 1],
                ['T_12', 7],
                ['T_13', null],
            ] as const) {
                await adminClient.query(
                    gql`
                        mutation ($input: UpdateProductInput!) {
                            updateProduct(input: $input) {
                                id
                            }
                        }
                    `,
                    { input: { id, customFields: { channelPriority } } },
                );
            }
            const idsOf = async (options: Record<string, unknown>) =>
                (
                    await adminClient.query(ADMIN_PRODUCTS, { options: { ...options, take: 100 } })
                ).products.items.map((p: { id: string }) => p.id);
            const withDefault = await idsOf({ filter: { channelPriority: { eq: 5 } } });
            expect(withDefault).toContain('T_8');
            expect(withDefault).not.toContain('T_9');
            // An explicit null on an existing row is not the default
            expect(withDefault).not.toContain('T_13');
            const isNull = await idsOf({ filter: { channelPriority: { isNull: true } } });
            expect(isNull).toContain('T_13');
            expect(isNull).not.toContain('T_8');
            const sorted = await idsOf({ sort: { channelPriority: 'ASC' } });
            expect(sorted.indexOf('T_9')).toBeLessThan(sorted.indexOf('T_8'));
            expect(sorted.indexOf('T_8')).toBeLessThan(sorted.indexOf('T_12'));
        });

        // With more than one Store, a global context without a Store header has no Store
        it('a global context without a Store reads null, and a write throws', async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', isGlobal: true });
            expect(ctx.store).toBeUndefined();
            const message = 'error.request-context-global-without-store';
            const repo = server.app.get(TransactionalConnection).getRepository(ctx, Product);
            const loaded = await repo.findOne({ where: { id: 5 } });
            const globalNoteBefore = (loaded!.customFields as any).globalNote;
            // T_5 has a value in channel C's Store, but this context has no Store
            expect((loaded!.customFields as any).channelNote).toBeNull();
            expect(await loaded!.getChannelCustomFields(ctx)).toBeUndefined();
            const values = await server.app
                .get(ChannelAssignmentService)
                .getCustomFieldValues(ctx, 'Product', 5, ['channelNote']);
            expect(values).toEqual({ channelNote: null });
            // A list filtered by a Store-scoped field reads no Store's rows, as the reads above
            const [items] = await server.app
                .get(ListQueryBuilder)
                .build(Product, { filter: { channelNote: { eq: 'override in C' } } } as any, { ctx })
                .getManyAndCount();
            expect(items).toEqual([]);
            (loaded!.customFields as any).channelNote = 'lost';
            (loaded!.customFields as any).globalNote = 'not saved either';
            await expect(repo.save(loaded!)).rejects.toThrow(message);
            // The check runs before the save, so the entity's own columns are not written either
            const rawRepo = server.app.get(TransactionalConnection).rawConnection.getRepository(Product);
            const raw = await rawRepo.findOne({ where: { id: 5 } });
            expect((raw!.customFields as any).globalNote).toBe(globalNoteBefore);
            await expect(
                server.app
                    .get(CustomFieldRelationService)
                    .updateStoreScopedFields(ctx, Product, { channelNote: 'lost' }, loaded!),
            ).rejects.toThrow(message);
            // Saving without a changed Store-scoped value works
            const unchanged = await repo.findOne({ where: { id: 5 } });
            (unchanged!.customFields as any).globalNote = 'global value';
            await repo.save(unchanged!);
            const saved = await rawRepo.findOne({ where: { id: 5 } });
            expect((saved!.customFields as any).globalNote).toBe('global value');
            asChannel(CHANNEL_C_TOKEN);
            const { product: inC } = await adminClient.query(ADMIN_PRODUCT, { id: 'T_5' });
            expect(inC.customFields.channelNote).toBe('override in C');
        });

        it('a global context without a Store also reads null and throws on writes for @ChannelAssignmentEntity entities', async () => {
            // Order uses @ChannelAssignmentEntity (scopeIdProperty = 'channelId'), not @StoreAssignmentEntity.
            // In a multi-Store global context ctx.channelId is 1 while ctx.store is undefined; Store-scoped
            // custom fields must still resolve strictly from ctx.store and never fall back to Channel 1.
            const defaultStoreCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN });
            const rawOrderRepo = server.app.get(TransactionalConnection).rawConnection.getRepository(Order);
            const existingOrder = await rawOrderRepo.findOneOrFail({ order: { id: 'ASC' }, where: {} });
            const orderId = existingOrder.id;

            // Write a Store-scoped value on the Order in the default Store (Channel 1)
            const defaultOrderRepo = server.app
                .get(TransactionalConnection)
                .getRepository(defaultStoreCtx, Order);
            const orderInDefault = await defaultOrderRepo.findOneOrFail({
                where: { id: orderId },
                relations: { lines: true, surcharges: true },
            });
            (orderInDefault.customFields as any).channelLabel = 'default-store-order-label';
            await defaultOrderRepo.save(orderInDefault);

            // Global context without a Store must NOT read Channel 1's value and must throw on writes
            const globalCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', isGlobal: true });
            expect(globalCtx.store).toBeUndefined();
            expect(globalCtx.channelId).toBe(defaultStoreCtx.channelId);

            const message = 'error.request-context-global-without-store';
            const globalOrderRepo = server.app.get(TransactionalConnection).getRepository(globalCtx, Order);
            const loaded = await globalOrderRepo.findOneOrFail({
                where: { id: orderId },
                relations: { lines: true, surcharges: true },
            });
            expect((loaded.customFields as any).channelLabel).toBeNull();
            expect(await loaded.getChannelCustomFields(globalCtx)).toBeUndefined();
            expect(
                await server.app
                    .get(ChannelAssignmentService)
                    .getCustomFieldValues(globalCtx, 'Order', orderId, ['channelLabel']),
            ).toEqual({ channelLabel: null });

            const [filteredOrders] = await server.app
                .get(ListQueryBuilder)
                .build(Order, { filter: { channelLabel: { eq: 'default-store-order-label' } } } as any, {
                    ctx: globalCtx,
                })
                .getManyAndCount();
            expect(filteredOrders).toEqual([]);

            (loaded.customFields as any).channelLabel = 'leaked-into-channel-1';
            await expect(globalOrderRepo.save(loaded)).rejects.toThrow(message);
            await expect(
                server.app
                    .get(CustomFieldRelationService)
                    .updateStoreScopedFields(globalCtx, Order, { channelLabel: 'leaked' }, loaded),
            ).rejects.toThrow(message);

            // Confirm Channel 1's value was untouched
            const stillDefault = await defaultOrderRepo.findOneOrFail({ where: { id: orderId } });
            expect((stillDefault.customFields as any).channelLabel).toBe('default-store-order-label');
        });
        it('a Collection value writes an override CollectionStore row', async () => {
            expect(await rowsOf('CollectionStore', { collectionId: 2, storeId: storeC })).toEqual([]);
            asChannel(CHANNEL_C_TOKEN);
            const { updateCollection } = await adminClient.query(
                gql`
                    mutation ($input: UpdateCollectionInput!) {
                        updateCollection(input: $input) {
                            id
                            customFields {
                                channelLabel
                            }
                        }
                    }
                `,
                { input: { id: 'T_2', customFields: { channelLabel: 'collection in C' } } },
            );
            expect(updateCollection.customFields.channelLabel).toBe('collection in C');
            expect(await rowsOf('CollectionStore', { collectionId: 2, storeId: storeC })).toEqual([
                expect.objectContaining({ enabled: true }),
            ]);
        });

        it('each entity without a row gets its own copy of a list defaultValue', async () => {
            const ctxC = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', channelOrToken: CHANNEL_C_TOKEN });
            // Two global Collections, which channel C's Store lists without a row
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
            const ids: number[] = [];
            for (const name of ['Defaults one', 'Defaults two']) {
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
                            filters: [],
                            translations: [
                                { languageCode: LanguageCode.en, name, slug: name, description: '' },
                            ],
                        },
                    },
                );
                ids.push(Number(createCollection.id.replace('T_', '')));
            }
            const repo = server.app.get(TransactionalConnection).getRepository(ctxC, Collection);
            const [first, second] = await repo.find({ where: { id: In(ids) }, order: { id: 'ASC' } });
            expect((first.customFields as any).channelLabels).toEqual(['new']);
            (first.customFields as any).channelLabels.push('changed');
            expect((second.customFields as any).channelLabels).toEqual(['new']);
            const reloaded = await repo.findOne({ where: { id: ids[0] } });
            expect((reloaded!.customFields as any).channelLabels).toEqual(['new']);
            // getChannelCustomFields() returns a copy too
            const read = await first.getChannelCustomFields(ctxC);
            (read as any).channelLabels.push('changed');
            expect(((await second.getChannelCustomFields(ctxC)) as any).channelLabels).toEqual(['new']);
            // Callers in the same tick, whose reads are batched, get a copy each
            const [one, other] = await Promise.all([
                second.getChannelCustomFields(ctxC),
                second.getChannelCustomFields(ctxC),
            ]);
            (one as any).channelLabels.push('changed');
            expect((other as any).channelLabels).toEqual(['new']);
            const config = server.app.get(ConfigService).customFields.Collection!;
            expect(config.find(f => f.name === 'channelLabels')?.defaultValue).toEqual(['new']);
        });

        // The override row is written with the defaults, as MySQL and MariaDB have no column default
        // for a list field
        it('the first write of another field keeps a list defaultValue', async () => {
            const ctxC = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', channelOrToken: CHANNEL_C_TOKEN });
            asChannel(E2E_DEFAULT_CHANNEL_TOKEN);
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
                        filters: [],
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Defaults three',
                                slug: 'defaults-three',
                                description: '',
                            },
                        ],
                    },
                },
            );
            const id = Number(createCollection.id.replace('T_', ''));
            const repo = server.app.get(TransactionalConnection).getRepository(ctxC, Collection);
            const before = await repo.findOne({ where: { id } });
            expect((before!.customFields as any).channelLabels).toEqual(['new']);
            asChannel(CHANNEL_C_TOKEN);
            await adminClient.query(
                gql`
                    mutation ($input: UpdateCollectionInput!) {
                        updateCollection(input: $input) {
                            id
                        }
                    }
                `,
                { input: { id: createCollection.id, customFields: { channelLabel: 'first write' } } },
            );
            expect(await rowsOf('CollectionStore', { collectionId: id, storeId: storeC })).toHaveLength(1);
            const after = await repo.findOne({ where: { id } });
            expect((after!.customFields as any).channelLabel).toBe('first write');
            expect((after!.customFields as any).channelLabels).toEqual(['new']);
        });
    });
});
