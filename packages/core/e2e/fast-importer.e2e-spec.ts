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
    ProductStore,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { initialData } from '../mock-data/data-sources/initial-data';

import { createChannelDocument, getProductWithVariantsDocument } from './graphql/shared-definitions';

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
        await adminClient.query(createChannelDocument, {
            input: {
                code: 'second-channel',
                token: 'second-channel',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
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
});
