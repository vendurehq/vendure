/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { StoreListingStatus } from '@vendure/common/lib/generated-types';
import {
    CurrencyCode,
    defaultEntityDuplicators,
    EntityDuplicator,
    Facet,
    FacetValue,
    freeShipping,
    LanguageCode,
    mergeConfig,
    minimumOrderAmount,
    Order,
    OrderService,
    Permission,
    Promotion,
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql, ResultOf } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createFacetDocument,
    createFacetValuesDocument,
    createProductDocument,
    createProductVariantsDocument,
    createPromotionDocument,
    createRoleDocument,
    duplicateEntityDocument,
    getCollectionsDocument,
    getFacetListSimpleDocument,
    getFacetWithValuesDocument,
    getProductListDocument,
    getProductWithVariantsDocument,
    getPromotionListDocument,
} from './graphql/shared-definitions';
import { sellerScope, storeScope } from './utils/role-scope';

const CHANNEL_B_TOKEN = 'channel-b-token';
const CHANNEL_B_ADMIN_IDENTIFIER = 'channel-b@test.com';
const CHANNEL_B_ADMIN_PASSWORD = 'test';

// The message of an EntityNotFoundError as it appears in `duplicationError`. Errors thrown
// inside a duplicator are surfaced untranslated, so this is the raw i18n key.
const ENTITY_NOT_FOUND_ERROR = 'error.entity-with-id-not-found';

// These ids come from the `initialData` plus the `e2e-products-minimal.csv` fixture,
// all of which are created in the default channel (channel A) only.
const CHANNEL_A_COLLECTION_ID = 'T_2';
// A global Facet, which every Store reads
const GLOBAL_FACET_ID = 'T_1';
// The default Store, the Store of channel A
const CHANNEL_A_STORE_ID = 1;
const SHARED_PRODUCT_ID = 'T_1';

let unscopedConnection: TransactionalConnection;

/**
 * A custom duplicator which scopes nothing itself, as a plugin's may not, so that only the check of
 * the EntityDuplicatorService stands between the caller and another owner's Promotion.
 */
const unscopedPromotionDuplicator = new EntityDuplicator({
    code: 'unscoped-promotion-duplicator',
    description: [{ languageCode: LanguageCode.en, value: 'Copies a Promotion without scoping' }],
    requiresPermission: [Permission.CreatePromotion],
    forEntities: ['Promotion'],
    args: {},
    init(injector) {
        unscopedConnection = injector.get(TransactionalConnection);
    },
    async duplicate({ ctx, id }) {
        return unscopedConnection.getRepository(ctx, Promotion).findOneByOrFail({ id });
    },
});

/** Like {@link unscopedPromotionDuplicator}, for an Order. */
const unscopedOrderDuplicator = new EntityDuplicator({
    code: 'unscoped-order-duplicator',
    description: [{ languageCode: LanguageCode.en, value: 'Copies an Order without scoping' }],
    requiresPermission: [Permission.CreateOrder],
    forEntities: ['Order'],
    args: {},
    async duplicate({ ctx, id }) {
        return unscopedConnection.getRepository(ctx, Order).findOneByOrFail({ id });
    },
});

const SELLER_ADMIN_IDENTIFIER = 'seller@test.com';
const DEFAULT_STORE_ADMIN_IDENTIFIER = 'default-store-orders@test.com';

describe('duplicateEntity channel scope', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            entityOptions: {
                entityDuplicators: [
                    ...defaultEntityDuplicators,
                    unscopedPromotionDuplicator,
                    unscopedOrderDuplicator,
                ],
            },
        }),
    );

    const duplicateEntityGuard: ErrorResultGuard<
        Exclude<ResultOf<typeof duplicateEntityDocument>['duplicateEntity'], { errorCode: unknown }>
    > = createErrorResultGuard(result => !!result.newEntityId);
    const promotionGuard: ErrorResultGuard<{ id: string }> = createErrorResultGuard(result => !!result.id);

    let channelBId: string;
    let channelAProductId: string;
    let channelAPromotionId: string;
    let channelAFacetId: string;
    let sellerId: string;

    /**
     * Authenticates as the administrator whose role is scoped to channel B only,
     * and sends the channel B token with subsequent requests.
     */
    async function asChannelBAdmin() {
        await adminClient.asUserWithCredentials(CHANNEL_B_ADMIN_IDENTIFIER, CHANNEL_B_ADMIN_PASSWORD);
        adminClient.setChannelToken(CHANNEL_B_TOKEN);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const { storeId } = await createStore(adminClient, {
            code: 'channel-b',
            token: CHANNEL_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        channelBId = storeId;

        // A Facet which the Store of channel A owns, so that channel B cannot read it
        const { createFacet } = await adminClient.query(createFacetDocument, {
            input: {
                code: 'channel-a-facet',
                isPrivate: false,
                translations: [{ languageCode: LanguageCode.en, name: 'Channel A Facet' }],
                values: [],
            },
        });
        channelAFacetId = createFacet.id;
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Facet)
            .update(channelAFacetId.replace('T_', ''), { ownerStoreId: CHANNEL_A_STORE_ID });

        // A Product with a variant which exists in the default channel (channel A) only.
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Channel A Product',
                        slug: 'channel-a-product',
                        description: 'Only visible in channel A',
                    },
                ],
            },
        });
        channelAProductId = createProduct.id;
        await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: channelAProductId,
                    sku: 'CHANNEL-A-SKU',
                    price: 4200,
                    optionIds: [],
                    translations: [{ languageCode: LanguageCode.en, name: 'Channel A Variant' }],
                },
            ],
        });

        // A Promotion which exists in the default channel (channel A) only.
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'CHANNEL-A-COUPON',
                perCustomerUsageLimit: 1,
                usageLimit: 100,
                startsAt: new Date().toISOString(),
                endsAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString(),
                translations: [
                    {
                        name: 'Channel A Promotion',
                        description: 'Channel A Promotion description',
                        languageCode: LanguageCode.en,
                    },
                ],
                conditions: [
                    {
                        code: minimumOrderAmount.code,
                        arguments: [
                            { name: 'amount', value: '1000' },
                            { name: 'taxInclusive', value: 'true' },
                        ],
                    },
                ],
                actions: [{ code: freeShipping.code, arguments: [] }],
            },
        });
        promotionGuard.assertSuccess(createPromotion);
        channelAPromotionId = createPromotion.id;

        // An administrator who may only create catalog entities in channel B.
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'channel-b-creator',
                description: 'Can create catalog entities in channel B only',
                permissions: [
                    Permission.CreateCatalog,
                    Permission.CreateProduct,
                    Permission.CreateCollection,
                    Permission.CreateFacet,
                    Permission.CreatePromotion,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Channel B',
                lastName: 'Admin',
                emailAddress: CHANNEL_B_ADMIN_IDENTIFIER,
                password: CHANNEL_B_ADMIN_PASSWORD,
                roleAssignments: [channelBId].map(channelId => ({
                    roleId: createRole.id,
                    scope: storeScope(channelId),
                })),
            },
        });

        // An administrator of a Seller, who may create Promotions of the Seller only
        const { createSeller } = await adminClient.query(CREATE_SELLER, { input: { name: 'Dup seller' } });
        sellerId = createSeller.id;
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Seller',
                lastName: 'Admin',
                emailAddress: SELLER_ADMIN_IDENTIFIER,
                password: CHANNEL_B_ADMIN_PASSWORD,
                roleAssignments: [{ roleId: createRole.id, scope: sellerScope(sellerId) }],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    // GHSA-f94w-2928-x43p: each built-in duplicator loaded the source entity without a
    // channel filter, so a channel B admin could copy a channel A entity into channel B.
    describe('cannot duplicate an entity from another channel', () => {
        it('Product', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: channelAProductId,
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });

            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        });

        it('Collection', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Collection',
                    entityId: CHANNEL_A_COLLECTION_ID,
                    duplicatorInput: {
                        code: 'collection-duplicator',
                        arguments: [],
                    },
                },
            });

            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        });

        it('Facet', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Facet',
                    entityId: channelAFacetId,
                    duplicatorInput: {
                        code: 'facet-duplicator',
                        arguments: [{ name: 'includeFacetValues', value: 'true' }],
                    },
                },
            });

            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        });

        it('Promotion', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Promotion',
                    entityId: channelAPromotionId,
                    duplicatorInput: {
                        code: 'promotion-duplicator',
                        arguments: [],
                    },
                },
            });

            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        });

        it('no copies were created in channel B', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(CHANNEL_B_TOKEN);

            const { products } = await adminClient.query(getProductListDocument, {});
            const { collections } = await adminClient.query(getCollectionsDocument);
            const { facets } = await adminClient.query(getFacetListSimpleDocument, {});
            const { promotions } = await adminClient.query(getPromotionListDocument, {});

            expect(products.items).toEqual([]);
            expect(collections.items).toEqual([]);
            // Only the global Facet, which every Store reads
            expect(facets.items.map(f => f.name)).toEqual(['category']);
            expect(promotions.items).toEqual([]);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    describe('duplication inside the caller channel still works', () => {
        let duplicatedProductId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(setProductsStoreListingDocument, {
                input: {
                    storeIds: [channelBId],
                    productIds: [SHARED_PRODUCT_ID],
                    status: StoreListingStatus.LISTED,
                },
            });
        });

        it('duplicates a Product which is assigned to the active channel', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: SHARED_PRODUCT_ID,
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });

            duplicateEntityGuard.assertSuccess(duplicateEntity);
            duplicatedProductId = duplicateEntity.newEntityId;
        });

        it('the duplicated Product keeps its variants', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(CHANNEL_B_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: duplicatedProductId,
            });

            expect(product?.name).toBe('Laptop (copy)');
            expect(product?.variants.length).toBe(4);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    // A Product can be assigned to a channel while some of its variants are not, so the
    // variant fetch has to be scoped to the active channel as well as to the Product.
    describe('variants which are not in the caller channel are not copied', () => {
        let removedVariantSku: string;
        let duplicatedProductId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: SHARED_PRODUCT_ID,
            });
            const variantToRemove = product!.variants[0];
            removedVariantSku = variantToRemove.sku;

            await adminClient.query(setProductVariantsStoreListingDocument, {
                input: {
                    storeIds: [channelBId],
                    productVariantIds: [variantToRemove.id],
                    status: StoreListingStatus.NOT_LISTED,
                },
            });
        });

        it('duplicates only the variants assigned to the active channel', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: SHARED_PRODUCT_ID,
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });

            duplicateEntityGuard.assertSuccess(duplicateEntity);
            duplicatedProductId = duplicateEntity.newEntityId;
        });

        it('the copy has one variant fewer and omits the removed SKU', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(CHANNEL_B_TOKEN);

            const { product } = await adminClient.query(getProductWithVariantsDocument, {
                id: duplicatedProductId,
            });

            expect(product?.variants.length).toBe(3);
            expect(product?.variants.map(v => v.sku)).not.toContain(`${removedVariantSku}-copy`);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    // A Facet can be assigned to a channel while some of its FacetValues are not, so the
    // FacetValue fetch has to be scoped to the active channel as well as to the parent Facet.
    describe('facet values which the caller cannot read are not copied', () => {
        const CHANNEL_A_ONLY_VALUE_CODE = 'channel-a-only';
        let globalValueCount: number;
        let duplicatedFacetId: string;

        beforeAll(async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            // A value of the global Facet which the Store of channel A owns
            const { createFacetValues } = await adminClient.query(createFacetValuesDocument, {
                input: [
                    {
                        facetId: GLOBAL_FACET_ID,
                        code: CHANNEL_A_ONLY_VALUE_CODE,
                        translations: [{ languageCode: LanguageCode.en, name: 'Channel A only' }],
                    },
                ],
            });
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(FacetValue)
                .update(createFacetValues[0].id.replace('T_', ''), { ownerStoreId: CHANNEL_A_STORE_ID });
            const { facet } = await adminClient.query(getFacetWithValuesDocument, { id: GLOBAL_FACET_ID });
            globalValueCount = facet!.values.length;
        });

        it('duplicates only the values the caller reads', async () => {
            await asChannelBAdmin();

            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Facet',
                    entityId: GLOBAL_FACET_ID,
                    duplicatorInput: {
                        code: 'facet-duplicator',
                        arguments: [{ name: 'includeFacetValues', value: 'true' }],
                    },
                },
            });

            duplicateEntityGuard.assertSuccess(duplicateEntity);
            duplicatedFacetId = duplicateEntity.newEntityId;
        });

        it('the copy has one value fewer and omits the channel A only code', async () => {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(CHANNEL_B_TOKEN);

            const { facet } = await adminClient.query(getFacetWithValuesDocument, { id: duplicatedFacetId });

            expect(facet?.values.length).toBe(globalValueCount - 1);
            expect(facet?.values.map(v => v.code)).not.toContain(`${CHANNEL_A_ONLY_VALUE_CODE}-copy`);

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });
    });

    // A Seller context which names no Store reads the Seller's own rows only, so it cannot copy a
    // Store's Promotion, even with a duplicator which does not scope its own lookup
    it("a Seller's administrator cannot duplicate a Store's Promotion", async () => {
        await adminClient.asUserWithCredentials(SELLER_ADMIN_IDENTIFIER, CHANNEL_B_ADMIN_PASSWORD);
        adminClient.setChannelToken(null);
        adminClient.setSellerHeader(sellerId);
        try {
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Promotion',
                    entityId: channelAPromotionId,
                    duplicatorInput: { code: unscopedPromotionDuplicator.code, arguments: [] },
                },
            });

            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        } finally {
            adminClient.setSellerHeader(undefined);
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    });

    // A Promotion is scoped by its owner, so a Channel row of another Store, as the deprecated
    // assign mutation wrote one, does not let that Store copy it
    it('a Store B administrator cannot duplicate a default Store Promotion which has a Store B Channel row', async () => {
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .relation(Promotion, 'channels')
            .of(channelAPromotionId.replace(/^T_/, ''))
            .add(channelBId.replace(/^T_/, ''));
        await asChannelBAdmin();
        try {
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Promotion',
                    entityId: channelAPromotionId,
                    duplicatorInput: { code: unscopedPromotionDuplicator.code, arguments: [] },
                },
            });
            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        } finally {
            await adminClient.asSuperAdmin();
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    });

    // Every Order also has a row for the default Channel, so an Order is scoped by its Store
    it('a default Store administrator cannot duplicate a Store B Order', async () => {
        const storeBCtx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', channelOrToken: CHANNEL_B_TOKEN });
        const storeBOrder = await server.app.get(OrderService).create(storeBCtx);
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'default-store-orders',
                description: 'Orders in the default Store',
                permissions: [Permission.ReadOrder, Permission.CreateOrder, Permission.UpdateOrder],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Default',
                lastName: 'Orders',
                emailAddress: DEFAULT_STORE_ADMIN_IDENTIFIER,
                password: CHANNEL_B_ADMIN_PASSWORD,
                roleAssignments: [{ roleId: createRole.id, scope: storeScope('T_1') }],
            },
        });
        await adminClient.asUserWithCredentials(DEFAULT_STORE_ADMIN_IDENTIFIER, CHANNEL_B_ADMIN_PASSWORD);
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        try {
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Order',
                    entityId: `T_${storeBOrder.id}`,
                    duplicatorInput: { code: unscopedOrderDuplicator.code, arguments: [] },
                },
            });
            duplicateEntityGuard.assertErrorResult(duplicateEntity);
            expect(duplicateEntity.duplicationError).toBe(ENTITY_NOT_FOUND_ERROR);
        } finally {
            await adminClient.asSuperAdmin();
        }
    });
});

const CREATE_SELLER = graphql(`
    mutation CreateDuplicateScopeSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const setProductsStoreListingDocument = graphql(`
    mutation DuplicateEntitySetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`);

const setProductVariantsStoreListingDocument = graphql(`
    mutation DuplicateEntitySetVariantsStoreListing($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
        }
    }
`);
