import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CreateProductInput,
    CurrencyCode,
    ProductTranslationInput,
} from '@vendure/common/lib/generated-types';
import {
    ensureConfigLoaded,
    FastImporterService,
    LanguageCode,
    Listing,
    PriceList,
    PriceListEntry,
    Product,
    ProductStore,
    RequestContextService,
    Seller,
    StockLocation,
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../mock-data/data-sources/initial-data';

import { graphql } from './graphql/graphql-admin';
import { getProductWithVariantsDocument } from './graphql/shared-definitions';

// The Store has no price for the global variant, so the variant has no currency in it and this
// document does not select it
const getGlobalProductDocument = graphql(`
    query GetGlobalImportedProduct($id: ID!) {
        product(id: $id) {
            id
            variants {
                id
                sku
                stockOnHand
            }
        }
    }
`);

describe('FastImporterService resolver', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());

    let fastImporterService: FastImporterService;

    beforeAll(async () => {
        await ensureConfigLoaded();
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
        });
        await adminClient.asSuperAdmin();
        fastImporterService = server.app.get(FastImporterService);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('creates normalized slug', async () => {
        const productTranslation: ProductTranslationInput = {
            languageCode: LanguageCode.en,
            name: 'test product',
            slug: 'test product',
            description: 'test description',
        };
        const createProductInput: CreateProductInput = {
            translations: [productTranslation],
        };
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', store: 1 });
        const productId = await fastImporterService.createProduct(createProductInput, ctx);

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
            id: productId as string,
        });

        expect(product?.slug).toMatch('test-product');
    });

    // A global context imports global data, which no Store lists, also when there are several Stores
    it('imports global data in a global context when there are several Stores', async () => {
        await createStore(adminClient, {
            code: 'second-store',
            token: 'second-store',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        // A global context with the default Store, whose default stock location the import uses.
        const ctx = await server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', store: 1, isGlobal: true });
        expect(ctx.isGlobal).toBe(true);
        const productId = await fastImporterService.createProduct(
            {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'global product',
                        slug: 'global-product',
                        description: '',
                    },
                ],
            },
            ctx,
        );
        const variantId = await fastImporterService.createProductVariant(
            {
                productId,
                sku: 'GLOBAL-1',
                price: 100,
                stockOnHand: 3,
                taxCategoryId: 1,
                translations: [{ languageCode: LanguageCode.en, name: 'global product' }],
            },
            ctx,
        );

        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { product } = await adminClient.query(getGlobalProductDocument, {
            id: productId as string,
        });
        expect(product?.variants.map(v => ({ sku: v.sku, stockOnHand: v.stockOnHand }))).toEqual([
            { sku: 'GLOBAL-1', stockOnHand: 3 },
        ]);
        const connection = server.app.get(TransactionalConnection).rawConnection;
        expect(await connection.getRepository(ProductStore).countBy({ productId: productId as any })).toBe(0);
        expect(await connection.getRepository(Listing).countBy({ productVariantId: variantId as any })).toBe(
            0,
        );
    });

    // A Seller import owns what it creates, matches only the Seller's rows, prices into the
    // Seller's base list, and writes no Store rows, also in a context with a Store
    it('imports in a Seller context for the Seller', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const seller = await connection.getRepository(Seller).save(new Seller({ name: 'Import seller' }));
        // The Seller's stock is recorded in a location which it owns
        await connection.getRepository(StockLocation).save(
            new StockLocation({
                name: 'Import seller warehouse',
                description: '',
                ownerSellerId: seller.id,
            }),
        );
        const sellerList = await connection.getRepository(PriceList).save(
            new PriceList({
                name: 'Import seller USD',
                code: 'import-seller-usd',
                currencyCode: CurrencyCode.USD,
                isBase: true,
                ownerSellerId: seller.id,
            }),
        );
        const ctx = await server.app.get(RequestContextService).create({
            apiType: 'admin',
            store: 1,
            seller,
        });
        expect(ctx.isSellerContext).toBe(true);

        // The shop's variant of the earlier shared import is not the Seller's
        expect(await fastImporterService.findProductVariantsBySku(['GLOBAL-1'], ctx)).toEqual([]);

        const productId = await fastImporterService.createProduct(
            {
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'seller product',
                        slug: 'seller-product',
                        description: '',
                    },
                ],
            },
            ctx,
        );
        const variantId = await fastImporterService.createProductVariant(
            {
                productId,
                sku: 'GLOBAL-1',
                price: 250,
                stockOnHand: 1,
                taxCategoryId: 1,
                translations: [{ languageCode: LanguageCode.en, name: 'seller product' }],
            },
            ctx,
        );
        const product = await connection.getRepository(Product).findOneByOrFail({ id: productId });
        expect([product.ownerStoreId, product.ownerSellerId]).toEqual([null, seller.id]);
        expect(await connection.getRepository(ProductStore).countBy({ productId: productId as any })).toBe(0);
        expect(await connection.getRepository(Listing).countBy({ productVariantId: variantId as any })).toBe(
            0,
        );
        const entries = await connection
            .getRepository(PriceListEntry)
            .findBy({ productVariantId: variantId });
        expect(entries.map(e => [e.priceListId, e.price])).toEqual([[sellerList.id, 250]]);
        expect(
            (await fastImporterService.findProductVariantsBySku(['GLOBAL-1'], ctx)).map(v => v.id),
        ).toEqual([variantId]);
    });
});
