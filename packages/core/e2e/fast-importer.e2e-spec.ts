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
    TransactionalConnection,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { initialData } from '../mock-data/data-sources/initial-data';

import { getProductWithVariantsDocument } from './graphql/shared-definitions';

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
        await fastImporterService.initialize();
        const productId = await fastImporterService.createProduct(createProductInput);

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
            id: productId as string,
        });

        expect(product?.slug).toMatch('test-product');
    });

    // Without an argument the import runs in the default Channel, in a global context, also when
    // there are other Channels: it needs the Channel for the default stock location
    it('initialize() without an argument imports global data when there are several Channels', async () => {
        await createStore(adminClient, {
            code: 'second-channel',
            token: 'second-channel',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        await fastImporterService.initialize();
        expect(fastImporterService.isSharedImport).toBe(true);
        const productId = await fastImporterService.createProduct({
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'global product',
                    slug: 'global-product',
                    description: '',
                },
            ],
        });
        const variantId = await fastImporterService.createProductVariant({
            productId,
            sku: 'GLOBAL-1',
            price: 100,
            stockOnHand: 3,
            taxCategoryId: 1,
            translations: [{ languageCode: LanguageCode.en, name: 'global product' }],
        });

        const { product } = await adminClient.query(getProductWithVariantsDocument, {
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
            channelOrToken: E2E_DEFAULT_CHANNEL_TOKEN,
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
