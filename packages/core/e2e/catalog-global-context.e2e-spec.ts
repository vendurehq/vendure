/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { JobState } from '@vendure/common/lib/generated-types';
import {
    Asset,
    AssetService,
    CollectionService,
    CurrencyCode,
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    FacetService,
    FacetValueService,
    Importer,
    LanguageCode,
    mergeConfig,
    Product,
    ProductStore,
    ProductOption,
    ProductOptionGroupService,
    ProductOptionService,
    ProductService,
    ProductVariant,
    ProductVariantService,
    StockLevelService,
    StockLocationService,
    RequestContext,
    RequestContextService,
    SearchService,
    Seller,
    TransactionalConnection,
} from '@vendure/core';
import {
    awaitRunningJobs,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import fs from 'node:fs';
import path from 'path';
import { lastValueFrom } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { searchProductsAdminDocument } from './graphql/admin-definitions';
import { getRunningJobsDocument } from './graphql/shared-definitions';
import { assignStockLocationsToStores } from './utils/store-stock-locations';

const STORE_A_TOKEN = 'global-ctx-store-a';
const STORE_B_TOKEN = 'global-ctx-store-b';

const CREATE_PRODUCT = gql`
    mutation CreateProductInStore($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`;

const GET_VARIANT_DETAIL = gql`
    query GetVariantDetail($id: ID!) {
        product(id: $id) {
            variants {
                id
                sku
                currencyCode
                price
                priceWithTax
                prices {
                    currencyCode
                    price
                }
                purchasable {
                    isPurchasable
                    reason
                }
                trackInventory
                tracksInventory
                outOfStockThreshold
                useGlobalOutOfStockThreshold
                stockReserved
                stockOnHand
                stockAllocated
                stockLevels {
                    id
                    stockOnHand
                    stockAllocated
                }
            }
        }
    }
`;

const UPDATE_OPTION_REF = gql`
    mutation UpdateProductOptionRef($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
            customFields {
                optionRef {
                    id
                }
            }
        }
    }
`;

const importCsv = (sku: string, facet: string, stockOnHand: number | '' = 5) =>
    [
        'name,slug,description,assets,facets,optionGroups,optionValues,sku,price,taxCategory,stockOnHand,trackInventory,variantAssets,variantFacets',
        `Item ${sku},item-${sku},,,${facet},,,${sku},10.00,standard,${stockOnHand},false,,`,
    ].join('\n');

// Creates and reads in a global context without a Store, as a job or a script makes it with
// `isGlobal: true`. Without the default Store fallback, an Admin API request which names no Store
// gets the same context.
describe('Catalog in a global context without a Store', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({ bufferUpdates: false }), DefaultJobQueuePlugin],
            customFields: {
                Product: [{ name: 'optionRef', type: 'relation', entity: ProductOption }],
            },
        }),
    );
    let ctx: RequestContext;
    let storeAId: string;
    let storeBId: string;

    const storeContext = (token: string, seller?: Seller) =>
        server.app.get(RequestContextService).create({ apiType: 'admin', salesChannelToken: token, seller });

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        storeAId = (await createStore(adminClient, { code: 'global-ctx-a', token: STORE_A_TOKEN })).storeId;
        storeBId = (await createStore(adminClient, { code: 'global-ctx-b', token: STORE_B_TOKEN })).storeId;
        // A new Store has no StockLocation, so it uses the default one for the imported stock
        await assignStockLocationsToStores(adminClient, ['T_1'], [storeAId, storeBId]);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', isGlobal: true });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('has no Store', () => {
        expect(ctx.isGlobal).toBe(true);
        expect(ctx.store).toBeUndefined();
    });

    describe('creates', () => {
        it('creates a global Product and ProductVariant', async () => {
            const product = await server.app.get(ProductService).create(ctx, {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Global ctx product',
                        slug: 'global-ctx-product',
                        description: '',
                    },
                ],
            });
            expect([product.ownerStoreId, product.ownerSellerId]).toEqual([null, null]);
            const variantInput = {
                productId: product.id,
                sku: 'GLOBAL-CTX-1',
                translations: [{ languageCode: LanguageCode.en, name: 'Global ctx variant' }],
            };
            // The context has no Market, so a price of a global Product needs its currency
            await expect(
                server.app
                    .get(TransactionalConnection)
                    .withTransaction(ctx, txCtx =>
                        server.app
                            .get(ProductVariantService)
                            .create(txCtx, [{ ...variantInput, price: 100 }]),
                    ),
            ).rejects.toThrow('error.global-price-needs-currency-code');
            // and its stock a StockLocation
            await expect(
                server.app.get(TransactionalConnection).withTransaction(ctx, txCtx =>
                    server.app.get(ProductVariantService).create(txCtx, [
                        {
                            ...variantInput,
                            prices: [{ price: 100, currencyCode: CurrencyCode.USD }],
                            stockOnHand: 5,
                        },
                    ]),
                ),
            ).rejects.toThrow('error.global-stock-needs-stock-location');
            const [variant] = await server.app
                .get(ProductVariantService)
                .create(ctx, [{ ...variantInput, prices: [{ price: 100, currencyCode: CurrencyCode.USD }] }]);
            expect(variant.sku).toBe('GLOBAL-CTX-1');
        });

        it("prices and stocks a Store-owned Product's variant in the owner Store's defaults", async () => {
            const storeACtx = await storeContext(STORE_A_TOKEN);
            const product = await server.app.get(ProductService).create(storeACtx, {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Store A owned',
                        slug: 'store-a-owned',
                        description: '',
                    },
                ],
            });
            const stockLocation = await server.app.get(StockLocationService).defaultStockLocation(storeACtx);
            // A global context names no Store: a plain price and stock go to the owner Store's
            // default Market and default StockLocation
            const [variant] = await server.app.get(ProductVariantService).create(ctx, [
                {
                    productId: product.id,
                    sku: 'STORE-A-OWNED-1',
                    price: 250,
                    stockOnHand: 7,
                    translations: [{ languageCode: LanguageCode.en, name: 'Store A owned variant' }],
                },
            ]);
            await server.app.get(ProductVariantService).update(ctx, [{ id: variant.id, price: 300 }]);
            const prices = await server.app
                .get(ProductVariantService)
                .getProductVariantPrices(storeACtx, variant.id);
            expect(prices.map(p => [p.currencyCode, p.price])).toEqual([[storeACtx.currencyCode, 300]]);
            const levels = await server.app
                .get(StockLevelService)
                .getStockLevelsForVariant(storeACtx, variant.id);
            expect(levels.map(l => [String(l.stockLocationId), l.stockOnHand])).toEqual([
                [String(stockLocation?.id), 7],
            ]);
        });

        it('creates a global Facet and FacetValue', async () => {
            const facet = await server.app.get(FacetService).create(ctx, {
                code: 'global-ctx-facet',
                isPrivate: false,
                translations: [{ languageCode: LanguageCode.en, name: 'Global ctx facet' }],
            });
            const value = await server.app.get(FacetValueService).create(ctx, facet, {
                code: 'value',
                translations: [{ languageCode: LanguageCode.en, name: 'Value' }],
            });
            expect([facet.ownerStoreId, facet.ownerSellerId]).toEqual([null, null]);
            expect([value.ownerStoreId, value.ownerSellerId]).toEqual([null, null]);
        });

        it('creates a global Collection', async () => {
            const collection = await server.app.get(CollectionService).create(ctx, {
                filters: [],
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Global ctx collection',
                        slug: 'global-ctx-collection',
                        description: '',
                    },
                ],
            });
            expect([collection.ownerStoreId, collection.ownerSellerId]).toEqual([null, null]);
        });

        it('creates a global ProductOptionGroup', async () => {
            const group = await server.app.get(ProductOptionGroupService).create(ctx, {
                code: 'global-ctx-group',
                translations: [{ languageCode: LanguageCode.en, name: 'Global ctx group' }],
            });
            const option = await server.app.get(ProductOptionService).create(ctx, group, {
                code: 'one',
                translations: [{ languageCode: LanguageCode.en, name: 'One' }],
            });
            expect([group.ownerStoreId, group.ownerSellerId]).toEqual([null, null]);
            expect(option.groupId).toBe(group.id);
        });

        it('creates a global Asset', async () => {
            const asset = await server.app
                .get(AssetService)
                .createFromFileStream(
                    fs.createReadStream(path.join(__dirname, 'fixtures/assets/box-of-8.jpg')),
                    ctx,
                );
            expect(asset).toBeInstanceOf(Asset);
            expect([(asset as Asset).ownerStoreId, (asset as Asset).ownerSellerId]).toEqual([null, null]);
        });

        // The prices of the import are in the currency of the context
        it('imports global data', async () => {
            const importCtx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', isGlobal: true, currencyCode: CurrencyCode.USD });
            expect(importCtx.store).toBeUndefined();
            const result = await lastValueFrom(
                server.app
                    .get(Importer)
                    .parseAndImport(importCsv('GLOBAL-CTX-IMPORT', 'brand:acme', ''), importCtx),
            );
            expect(result.errors).toEqual([]);
            expect(result.imported).toBe(1);
            // Stock needs a location of a Store, which a global context without a Store does not name,
            // so the import skips it
            const withStock = await lastValueFrom(
                server.app
                    .get(Importer)
                    .parseAndImport(importCsv('GLOBAL-CTX-STOCK', 'brand:acme'), importCtx),
            );
            expect(withStock.errors).toEqual([]);
            expect(withStock.imported).toBe(1);
            const stockLevels = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(ProductVariant)
                .find({ where: { sku: 'GLOBAL-CTX-STOCK' }, relations: { stockLevels: true } });
            expect(stockLevels.map(v => v.stockLevels.length)).toEqual([0]);
            const product = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Product)
                .findOneOrFail({ where: { translations: { slug: 'item-global-ctx-import' } } });
            expect([product.ownerStoreId, product.ownerSellerId]).toEqual([null, null]);
        });

        // An import given a language code runs in a global context, so it imports global Products.
        // Like the import above, it sets no stock, which needs a Store.
        it('imports global data when given a language code', async () => {
            const result = await lastValueFrom(
                server.app
                    .get(Importer)
                    .parseAndImport(importCsv('LANGUAGE-CODE-IMPORT', 'brand:acme', ''), LanguageCode.en),
            );
            expect(result.errors).toEqual([]);
            expect(result.imported).toBe(1);
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const product = await connection
                .getRepository(Product)
                .findOneOrFail({ where: { translations: { slug: 'item-language-code-import' } } });
            expect([product.ownerStoreId, product.ownerSellerId]).toEqual([null, null]);
            expect(await connection.getRepository(ProductStore).countBy({ productId: product.id })).toBe(0);
        });
    });

    // The index jobs of the creates above, and a rebuild of the whole index
    it('indexes the catalog', async () => {
        await server.app.get(SearchService).reindex(ctx);
        await awaitRunningJobs(adminClient);
        const { jobs } = await adminClient.query(getRunningJobsDocument, {
            options: { filter: { state: { eq: JobState.FAILED } } },
        });
        expect(jobs.items).toEqual([]);
        // The default Store lists what a global context without a Store creates, as the Store of
        // the global admin before the default Store fallback goes
        const { search } = await adminClient.query(searchProductsAdminDocument, {
            input: { term: 'Global ctx variant', groupByProduct: false },
        });
        // MySQL and MariaDB match any word of the term, so other variants may match too
        expect(search.items.map(i => i.sku)).toContain('GLOBAL-CTX-1');
    });

    describe('reads', () => {
        let storeAProductId: string;

        beforeAll(async () => {
            const storeACtx = await storeContext(STORE_A_TOKEN);
            const product = await server.app.get(ProductService).create(storeACtx, {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Store A product',
                        slug: 'store-a-product',
                        description: '',
                    },
                ],
            });
            storeAProductId = String(product.id);
            await server.app.get(ProductVariantService).create(storeACtx, [
                {
                    productId: product.id,
                    sku: 'STORE-A-1',
                    price: 100,
                    translations: [{ languageCode: LanguageCode.en, name: 'Store A variant' }],
                },
            ]);
            await server.app.get(CollectionService).create(storeACtx, {
                filters: [],
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'Store A collection',
                        slug: 'store-a-collection',
                        description: '',
                    },
                ],
            });
        });

        it('reads the Products, ProductVariants and Collections of every Store', async () => {
            const products = await server.app.get(ProductService).findAll(ctx, { take: 100 });
            const variants = await server.app.get(ProductVariantService).findAll(ctx, { take: 100 });
            const collections = await server.app.get(CollectionService).findAll(ctx, { take: 100 });
            expect(products.items.map(p => p.slug)).toEqual(
                expect.arrayContaining(['store-a-product', 'global-ctx-product']),
            );
            expect(variants.items.map(v => v.sku)).toEqual(
                expect.arrayContaining(['STORE-A-1', 'GLOBAL-CTX-1']),
            );
            expect(collections.items.map(c => c.slug)).toEqual(
                expect.arrayContaining(['store-a-collection', 'global-ctx-collection']),
            );
        });

        it('reads a Store-owned Product by id', async () => {
            const product = await server.app.get(ProductService).findOne(ctx, storeAProductId);
            expect(product?.slug).toBe('store-a-product');
        });

        // The Dashboard reads these fields on the ProductVariant detail page in the global scope
        it('reads the detail fields of a ProductVariant in a global request', async () => {
            adminClient.setSalesChannelToken(null);
            const { product } = await adminClient.query(GET_VARIANT_DETAIL, { id: storeAProductId });
            const [variant] = product.variants;
            expect(variant.sku).toBe('STORE-A-1');
            // A global request has no Market, so no catalog price and no currency
            expect([variant.price, variant.priceWithTax, variant.currencyCode]).toEqual([null, null, null]);
            expect(variant.prices).toEqual([{ currencyCode: 'USD', price: 100 }]);
        });

        it('does not read the Product of another Store in a Store', async () => {
            const storeBCtx = await storeContext(STORE_B_TOKEN);
            expect(await server.app.get(ProductService).findOne(storeBCtx, storeAProductId)).toBeUndefined();
        });
    });

    describe('option groups', () => {
        let sellerGroupId: string;
        let storeAOptionId: string;

        beforeAll(async () => {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const seller = await connection.getRepository(Seller).save(new Seller({ name: 'Group seller' }));
            const sellerCtx = await storeContext(STORE_A_TOKEN, seller);
            const sellerGroup = await server.app.get(ProductOptionGroupService).create(sellerCtx, {
                code: 'seller-group',
                translations: [{ languageCode: LanguageCode.en, name: 'Seller group' }],
            });
            sellerGroupId = String(sellerGroup.id);
            const storeACtx = await storeContext(STORE_A_TOKEN);
            const storeAGroup = await server.app.get(ProductOptionGroupService).create(storeACtx, {
                code: 'store-a-group',
                translations: [{ languageCode: LanguageCode.en, name: 'Store A group' }],
            });
            const option = await server.app.get(ProductOptionService).create(storeACtx, storeAGroup, {
                code: 'a',
                translations: [{ languageCode: LanguageCode.en, name: 'A' }],
            });
            storeAOptionId = String(option.id);
        });

        // A Seller context reads its own option groups only, also when it names a Store
        it('reads only its own option groups in a Seller context with a Store', async () => {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const seller = await connection.getRepository(Seller).findOneByOrFail({ name: 'Group seller' });
            const sellerCtx = await storeContext(STORE_A_TOKEN, seller);
            expect(sellerCtx.isSellerContext).toBe(true);
            expect(sellerCtx.store?.id).toBeDefined();
            const groups = await server.app.get(ProductOptionGroupService).findAll(sellerCtx, { take: 100 });
            expect(groups.items.map(g => String(g.id))).toEqual([sellerGroupId]);
        });

        // A ProductOption relation follows its group: a Store cannot link an option of another Store's group
        it('links a ProductOption in a relation custom field only where its group is readable', async () => {
            const update = (token: string, productId: string) => {
                adminClient.setSalesChannelToken(token);
                return adminClient.query(UPDATE_OPTION_REF, {
                    input: { id: productId, customFields: { optionRefId: storeAOptionId } },
                });
            };
            try {
                for (const token of [STORE_A_TOKEN, STORE_B_TOKEN]) {
                    adminClient.setSalesChannelToken(token);
                    await adminClient.query(CREATE_PRODUCT, {
                        input: {
                            translations: [
                                {
                                    languageCode: LanguageCode.en,
                                    name: `Ref ${token}`,
                                    slug: `ref-${token}`,
                                    description: '',
                                },
                            ],
                        },
                    });
                }
                adminClient.setSalesChannelToken(STORE_B_TOKEN);
                const storeBProduct = await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(Product)
                    .findOneOrFail({ where: { translations: { slug: `ref-${STORE_B_TOKEN}` } } });
                await expect(update(STORE_B_TOKEN, `T_${storeBProduct.id}`)).rejects.toThrow(
                    new RegExp(`No ProductOption with the id "(T_)?${storeAOptionId}" could be found`),
                );
                const storeAProduct = await server.app
                    .get(TransactionalConnection)
                    .rawConnection.getRepository(Product)
                    .findOneOrFail({ where: { translations: { slug: `ref-${STORE_A_TOKEN}` } } });
                const { updateProduct } = await update(STORE_A_TOKEN, `T_${storeAProduct.id}`);
                expect(updateProduct.customFields.optionRef).toEqual({ id: `T_${storeAOptionId}` });
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        });

        it('does not read the option groups of another Store or of a Seller', async () => {
            const storeBCtx = await storeContext(STORE_B_TOKEN);
            const groups = await server.app.get(ProductOptionGroupService).findAll(storeBCtx, { take: 100 });
            expect(groups.items.map(g => g.code)).not.toContain('store-a-group');
            expect(groups.items.map(g => g.code)).not.toContain('seller-group');
        });
    });

    // The lowest stockOnHand is the lowest out-of-stock threshold of the Stores which track the
    // variant, whichever Store the update comes from
    it('limits stockOnHand by the thresholds of every Store of the variant', async () => {
        const stores = [];
        for (const [code, outOfStockThreshold] of [
            ['limit-low', -5],
            ['limit-high', -2],
        ] as const) {
            const { token, storeId } = await createStore(adminClient, {
                code,
                trackInventory: true,
                outOfStockThreshold,
            });
            await assignStockLocationsToStores(adminClient, ['T_1'], [storeId]);
            stores.push(await storeContext(token));
        }
        const [lowCtx, highCtx] = stores;
        const product = await server.app.get(ProductService).create(ctx, {
            translations: [
                { languageCode: LanguageCode.en, name: 'Limit', slug: 'stock-limit', description: '' },
            ],
        });
        const [variant] = await server.app.get(ProductVariantService).create(ctx, [
            {
                productId: product.id,
                sku: 'STOCK-LIMIT',
                prices: [{ price: 100, currencyCode: CurrencyCode.USD }],
                translations: [{ languageCode: LanguageCode.en, name: 'Limit' }],
            },
        ]);
        for (const storeCtx of stores) {
            await server.app.get(ProductService).assignProductsToStore(ctx, [product.id], storeCtx.store!);
        }
        const setStockOnHand = (stockOnHand: number) =>
            server.app
                .get(TransactionalConnection)
                .withTransaction(highCtx, txCtx =>
                    server.app.get(ProductVariantService).update(txCtx, [{ id: variant.id, stockOnHand }]),
                );
        await expect(setStockOnHand(-6)).rejects.toThrow('error.stockonhand-cannot-be-negative');
        expect(lowCtx.store?.outOfStockThreshold).toBe(-5);
        // -4 is below the threshold of the Store of the request, but not below the lowest one
        await expect(setStockOnHand(-4)).resolves.toHaveLength(1);
    });

    // Each import keeps its own state, so imports in two Stores can run at the same time
    it('runs imports in two Stores at the same time', async () => {
        const importer = server.app.get(Importer);
        const [ctxA, ctxB] = await Promise.all([storeContext(STORE_A_TOKEN), storeContext(STORE_B_TOKEN)]);
        const [resultA, resultB] = await Promise.all([
            lastValueFrom(importer.parseAndImport(importCsv('CONCURRENT-A', 'colour:red'), ctxA)),
            lastValueFrom(importer.parseAndImport(importCsv('CONCURRENT-B', 'colour:red'), ctxB)),
        ]);
        expect([resultA.errors, resultB.errors]).toEqual([[], []]);
        expect([resultA.imported, resultB.imported]).toEqual([1, 1]);
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const products = await connection.getRepository(Product).find({
            where: [
                { translations: { slug: 'item-concurrent-a' } },
                { translations: { slug: 'item-concurrent-b' } },
            ],
            relations: { facetValues: { facet: true } },
            order: { id: 'ASC' },
        });
        // Each import creates the Facet in its own Store
        expect(
            products
                .map(p => ({
                    owner: String(p.ownerStoreId),
                    facets: p.facetValues.map(v => [v.facet.code, v.code, String(v.facet.ownerStoreId)]),
                }))
                .sort((a, b) => a.owner.localeCompare(b.owner)),
        ).toEqual(
            [storeAId, storeBId].map(id => ({
                owner: id.replace('T_', ''),
                facets: [['colour', 'red', id.replace('T_', '')]],
            })),
        );
    });
});
