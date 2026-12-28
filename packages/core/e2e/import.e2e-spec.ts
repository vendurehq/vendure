/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    AssortmentMode,
    CurrencyCode,
    LanguageCode,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { ID, Type } from '@vendure/common/lib/shared-types';
import {
    DefaultAssetImportStrategy,
    Facet,
    FacetValue,
    Importer,
    Listing,
    ListingStatus,
    PriceList,
    PriceListEntry,
    Product,
    ProductAsset,
    ProductOptionGroup,
    ProductStore,
    ProductVariant,
    RequestContextService,
    Seller,
    StockLocation,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import type { ResultOf } from 'gql.tada';
import gql from 'graphql-tag';
import * as fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { lastValueFrom } from 'rxjs';
import { In, IsNull, ObjectLiteral } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import { graphql as shopGraphql } from './graphql/graphql-shop';
import {
    deleteProductVariantDocument,
    duplicateEntityDocument,
    setGlobalCatalogDocument,
    updateVariantDocument,
} from './graphql/shared-definitions';
import { listVariantsInStores } from './utils/store-catalog-listing';
import { assignStockLocationsToStores } from './utils/store-stock-locations';

describe('Import resolver', () => {
    const baseConfig = testConfig();
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...baseConfig,
        importExportOptions: {
            ...baseConfig.importExportOptions,
            // The "asset urls" suite below spins up a local static server on
            // localhost and imports from it. The default strategy blocks
            // loopback/private IPs to mitigate SSRF (see assert-public-url.ts),
            // so the test needs the documented escape hatch enabled.
            assetImportStrategy: new DefaultAssetImportStrategy({ allowPrivateNetworks: true }),
        },
        customFields: {
            Product: [
                { type: 'string', name: 'pageType' },
                {
                    name: 'owner',
                    public: true,
                    nullable: true,
                    type: 'relation',
                    entity: User,
                    eager: true,
                },
                {
                    name: 'keywords',
                    public: true,
                    nullable: true,
                    type: 'string',
                    list: true,
                },
                {
                    name: 'localName',
                    type: 'localeString',
                },
            ],
            ProductVariant: [
                { type: 'boolean', name: 'valid' },
                { type: 'int', name: 'weight' },
                { type: 'string', name: 'storeNote', scope: 'store', nullable: true },
            ],
        },
    });

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-empty.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('imports products', async () => {
        // TODO: waste a few more hours actually fixing this for real
        // Forgive me this abomination of a work-around.
        // On the inital run (as in CI), when the sqlite db has just been populated,
        // this test will fail due to an "out of memory" exception originating from
        // SqljsQueryRunner.ts:79:22, which is part of the findOne() operation on the
        // Session repository called from the AuthService.validateSession() method.
        // After several hours of fruitless hunting, I did what any desperate JavaScript
        // developer would do, and threw in a setTimeout. Which of course "works"...
        const timeout = process.env.CI ? 2000 : 1000;
        await new Promise(resolve => {
            setTimeout(resolve, timeout);
        });

        const csvFile = path.join(__dirname, 'fixtures', 'product-import.csv');
        const result = await adminClient.fileUploadMutation({
            mutation: importProductsDocument1,
            filePaths: [csvFile],
            mapVariables: () => ({ csvFile: null }),
        });

        expect(result.importProducts.errors).toEqual([
            'Invalid Record Length: header length is 20, got 1 on line 8',
        ]);
        expect(result.importProducts.imported).toBe(4);
        expect(result.importProducts.processed).toBe(4);

        const productResult = await adminClient.query(getProductsDocument1, {
            options: {},
        });

        expect(productResult.products.totalItems).toBe(4);
        // An import in the default Channel is a shared import: a single-Store install lists the
        // global catalog with no Store rows
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        expect(await rawConnection.getRepository(ProductStore).count()).toBe(0);
        expect(await rawConnection.getRepository(Listing).count()).toBe(0);

        const paperStretcher = productResult.products.items.find(
            (p: any) => p.name === 'Perfect Paper Stretcher',
        );
        const easel = productResult.products.items.find((p: any) => p.name === 'Mabef M/02 Studio Easel');
        const pencils = productResult.products.items.find((p: any) => p.name === 'Giotto Mega Pencils');
        const smock = productResult.products.items.find((p: any) => p.name === 'Artists Smock');

        if (!paperStretcher || !easel || !pencils || !smock) {
            throw new Error('Expected all products to be found');
        }

        // Omit FacetValues & options due to variations in the ordering between different DB engines
        expect(omit(paperStretcher, ['facetValues', 'options'], true)).toMatchSnapshot();
        expect(omit(easel, ['facetValues', 'options'], true)).toMatchSnapshot();
        expect(omit(pencils, ['facetValues', 'options'], true)).toMatchSnapshot();
        expect(omit(smock, ['facetValues', 'options'], true)).toMatchSnapshot();

        const byName = (e: { name: string }) => e.name;
        const byCode = (e: { code: string }) => e.code;

        expect(paperStretcher.facetValues).toEqual([]);
        expect(easel.facetValues).toEqual([]);
        expect(pencils.facetValues).toEqual([]);
        expect(smock.facetValues.map(byName).sort()).toEqual(['Denim', 'clothes']);

        expect(paperStretcher.variants[0].facetValues.map(byName).sort()).toEqual(['Accessory', 'KB']);
        expect(paperStretcher.variants[1].facetValues.map(byName).sort()).toEqual(['Accessory', 'KB']);
        expect(paperStretcher.variants[2].facetValues.map(byName).sort()).toEqual(['Accessory', 'KB']);
        expect(paperStretcher.variants[0].options.map(byCode).sort()).toEqual(['half-imperial']);
        expect(paperStretcher.variants[1].options.map(byCode).sort()).toEqual(['quarter-imperial']);
        expect(paperStretcher.variants[2].options.map(byCode).sort()).toEqual(['full-imperial']);
        expect(easel.variants[0].facetValues.map(byName).sort()).toEqual(['Easel', 'Mabef']);
        expect(pencils.variants[0].facetValues.map(byName).sort()).toEqual(['Xmas Sale']);
        expect(pencils.variants[1].facetValues.map(byName).sort()).toEqual(['Xmas Sale']);
        expect(pencils.variants[0].options.map(byCode).sort()).toEqual(['box-of-8']);
        expect(pencils.variants[1].options.map(byCode).sort()).toEqual(['box-of-12']);
        expect(smock.variants[0].facetValues.map(byName).sort()).toEqual([]);
        expect(smock.variants[1].facetValues.map(byName).sort()).toEqual([]);
        expect(smock.variants[2].facetValues.map(byName).sort()).toEqual([]);
        expect(smock.variants[3].facetValues.map(byName).sort()).toEqual([]);
        expect(smock.variants[0].options.map(byCode).sort()).toEqual(['beige', 'small']);
        expect(smock.variants[1].options.map(byCode).sort()).toEqual(['beige', 'large']);
        expect(smock.variants[2].options.map(byCode).sort()).toEqual(['navy', 'small']);
        expect(smock.variants[3].options.map(byCode).sort()).toEqual(['large', 'navy']);

        // Import relation custom fields
        expect(paperStretcher.customFields.owner.id).toBe('T_1');
        expect(easel.customFields.owner.id).toBe('T_1');
        expect(pencils.customFields.owner.id).toBe('T_1');
        expect(smock.customFields.owner.id).toBe('T_1');

        // Import non-list custom fields
        expect(smock.variants[0].customFields.valid).toEqual(true);
        expect(smock.variants[0].customFields.weight).toEqual(500);
        expect(smock.variants[1].customFields.valid).toEqual(false);
        expect(smock.variants[1].customFields.weight).toEqual(500);
        expect(smock.variants[2].customFields.valid).toEqual(null);
        expect(smock.variants[2].customFields.weight).toEqual(500);
        expect(smock.variants[3].customFields.valid).toEqual(true);
        expect(smock.variants[3].customFields.weight).toEqual(500);
        expect(smock.variants[4].customFields.valid).toEqual(false);
        expect(smock.variants[4].customFields.weight).toEqual(null);

        // Import list custom fields
        expect(paperStretcher.customFields.keywords).toEqual(['paper', 'stretching', 'watercolor']);
        expect(easel.customFields.keywords).toEqual([]);
        expect(pencils.customFields.keywords).toEqual([]);
        expect(smock.customFields.keywords).toEqual(['apron', 'clothing']);

        // Import localeString custom fields
        expect(paperStretcher.customFields.localName).toEqual('localPPS');
        expect(easel.customFields.localName).toEqual('localMabef');
        expect(pencils.customFields.localName).toEqual('localGiotto');
        expect(smock.customFields.localName).toEqual('localSmock');
    }, 20000);

    it('imports products with multiple languages', async () => {
        // TODO: see test above
        const timeout = process.env.CI ? 2000 : 1000;
        await new Promise(resolve => {
            setTimeout(resolve, timeout);
        });

        const csvFile = path.join(__dirname, 'fixtures', 'e2e-product-import-multi-languages.csv');
        const result = await adminClient.fileUploadMutation({
            mutation: importProductsDocument2,
            filePaths: [csvFile],
            mapVariables: () => ({ csvFile: null }),
        });

        expect(result.importProducts.errors).toEqual([]);
        expect(result.importProducts.imported).toBe(1);
        expect(result.importProducts.processed).toBe(1);

        const productResult = await adminClient.query(
            getProductsDocument2,
            {
                options: {},
            },
            {
                languageCode: 'zh_Hans',
            },
        );

        expect(productResult.products.totalItems).toBe(5);

        const paperStretcher = productResult.products.items.find((p: any) => p.name === '奇妙的纸张拉伸器');

        if (!paperStretcher) {
            throw new Error('Expected paperStretcher to be found');
        }

        // Omit FacetValues & options due to variations in the ordering between different DB engines
        expect(omit(paperStretcher, ['facetValues', 'options'], true)).toMatchSnapshot();

        const byName = (e: { name: string }) => e.name;

        expect(paperStretcher.facetValues.map(byName).sort()).toEqual(['KB', '饰品']);

        expect(paperStretcher.variants[0].options.map(byName).sort()).toEqual(['半英制']);
        expect(paperStretcher.variants[1].options.map(byName).sort()).toEqual(['四分之一英制']);
        expect(paperStretcher.variants[2].options.map(byName).sort()).toEqual(['全英制']);

        // Import list custom fields
        expect(paperStretcher.customFields.keywords).toEqual(['paper, stretch']);

        // Import localeString custom fields
        expect(paperStretcher.customFields.localName).toEqual('纸张拉伸器');
    }, 20000);

    // https://github.com/vendurehq/vendure/issues/4482
    it('imports products with shared option groups', async () => {
        const timeout = process.env.CI ? 2000 : 1000;
        await new Promise(resolve => {
            setTimeout(resolve, timeout);
        });

        const csvFile = path.join(__dirname, 'fixtures', 'product-import-shared-options.csv');
        const result = await adminClient.fileUploadMutation({
            mutation: importProductsDocument1,
            filePaths: [csvFile],
            mapVariables: () => ({ csvFile: null }),
        });

        expect(result.importProducts.errors).toEqual([]);
        expect(result.importProducts.imported).toBe(6);
        expect(result.importProducts.processed).toBe(6);

        const productResult = await adminClient.query(getSharedOptionsProductsDocument, {
            options: { take: 100 },
        });

        const hoodie = productResult.products.items.find((p: any) => p.slug === 'hoodie')!;
        const ramModule = productResult.products.items.find((p: any) => p.slug === 'ram-module')!;
        const shoeA = productResult.products.items.find((p: any) => p.slug === 'running-shoe-a')!;
        const shoeB = productResult.products.items.find((p: any) => p.slug === 'running-shoe-b')!;
        const shoeC = productResult.products.items.find((p: any) => p.slug === 'running-shoe-c')!;
        const tShirt = productResult.products.items.find((p: any) => p.slug === 't-shirt')!;

        expect(hoodie).toBeDefined();
        expect(ramModule).toBeDefined();
        expect(shoeA).toBeDefined();
        expect(shoeB).toBeDefined();
        expect(shoeC).toBeDefined();
        expect(tShirt).toBeDefined();

        // Running shoes A, B, C share the same "size" option group via explicit code "shoe-size"
        const shoeAGroupIds = shoeA.optionGroups.map((g: any) => g.id);
        const shoeBGroupIds = shoeB.optionGroups.map((g: any) => g.id);
        const shoeCGroupIds = shoeC.optionGroups.map((g: any) => g.id);
        expect(shoeAGroupIds).toEqual(shoeBGroupIds);
        expect(shoeBGroupIds).toEqual(shoeCGroupIds);
        expect(shoeA.optionGroups[0].code).toBe('shoe-size');

        // RAM module has "size" without an explicit code, so it gets a product-scoped group
        const ramGroupIds = ramModule.optionGroups.map((g: any) => g.id);
        expect(ramGroupIds).not.toEqual(shoeAGroupIds);
        expect(ramModule.optionGroups[0].code).toBe('ram-module-size');

        // T-Shirt and Hoodie should share the "size" group via explicit code "tshirt-size"
        const tShirtSizeGroup = tShirt.optionGroups.find((g: any) => g.code === 'tshirt-size');
        const hoodieSizeGroup = hoodie.optionGroups.find((g: any) => g.code === 'tshirt-size');
        expect(tShirtSizeGroup).toBeDefined();
        expect(hoodieSizeGroup).toBeDefined();
        expect(tShirtSizeGroup!.id).toBe(hoodieSizeGroup!.id);

        // T-Shirt and Hoodie should share the "color" group via explicit code "apparel-color"
        const tShirtColorGroup = tShirt.optionGroups.find((g: any) => g.code === 'apparel-color');
        const hoodieColorGroup = hoodie.optionGroups.find((g: any) => g.code === 'apparel-color');
        expect(tShirtColorGroup).toBeDefined();
        expect(hoodieColorGroup).toBeDefined();
        expect(tShirtColorGroup!.id).toBe(hoodieColorGroup!.id);

        // Verify variants have the correct option values
        expect(shoeA.variants.length).toBe(3);
        expect(shoeB.variants.length).toBe(3);
        const shoeAOptions = shoeA.variants.map((v: any) => v.options[0].code).sort();
        const shoeBOptions = shoeB.variants.map((v: any) => v.options[0].code).sort();
        expect(shoeAOptions).toEqual(shoeBOptions);

        // T-Shirt should have 4 variants with 2 options each
        expect(tShirt.variants.length).toBe(4);
        expect(tShirt.variants[0].options.length).toBe(2);
    }, 30000);

    // https://github.com/vendure-ecommerce/vendure/issues/4673
    it('imports facets and variantFacets when re-importing into a new Store', async () => {
        const SECOND_CHANNEL_TOKEN = 'second_channel_token';
        const byName = (e: { name: string }) => e.name;
        const idsByName = (facetValues: Array<{ id: string; name: string }>) =>
            [...facetValues].sort((a, b) => a.name.localeCompare(b.name)).map(fv => fv.id);

        // Capture the facet/facetValue ids that already exist globally in the default
        // channel (created by the earlier 'imports products' test) so we can assert the
        // re-import REUSES them rather than creating duplicates in the new channel.
        const defaultResult = await adminClient.query(getProductsDocument1, { options: {} });
        const defaultSmock = defaultResult.products.items.find((p: any) => p.name === 'Artists Smock');
        const defaultPaper = defaultResult.products.items.find(
            (p: any) => p.name === 'Perfect Paper Stretcher',
        );
        if (!defaultSmock || !defaultPaper) {
            throw new Error('Expected products to exist in the default channel from the earlier import');
        }
        const defaultSmockFacetValueIds = idsByName(defaultSmock.facetValues);
        const defaultPaperVariantFacetValueIds = idsByName(defaultPaper.variants[0].facetValues);

        // Create a new channel
        const secondStore = await createStore(adminClient, {
            code: 'second-channel',
            token: SECOND_CHANNEL_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        });
        // A new Store has no StockLocation, so it uses the default one for the imported stock
        await assignStockLocationsToStores(adminClient, ['T_1'], [secondStore.storeId]);

        try {
            // Switch to the new channel
            adminClient.setSalesChannelToken(SECOND_CHANNEL_TOKEN);

            // Import the same CSV into the new channel
            const csvFile = path.join(__dirname, 'fixtures', 'product-import.csv');
            const result = await adminClient.fileUploadMutation({
                mutation: importProductsDocument1,
                filePaths: [csvFile],
                mapVariables: () => ({ csvFile: null }),
            });

            expect(result.importProducts.errors).toEqual([
                'Invalid Record Length: header length is 20, got 1 on line 8',
            ]);
            expect(result.importProducts.imported).toBe(4);
            expect(result.importProducts.processed).toBe(4);

            // Query products in the new channel
            const productResult = await adminClient.query(getProductsDocument1, {
                options: {},
            });

            expect(productResult.products.totalItems).toBe(4);

            const paperStretcher = productResult.products.items.find(
                (p: any) => p.name === 'Perfect Paper Stretcher',
            );
            const smock = productResult.products.items.find((p: any) => p.name === 'Artists Smock');

            if (!paperStretcher || !smock) {
                throw new Error('Expected products to be found in second channel');
            }

            // Verify product-level facets are present in the new channel
            expect(smock.facetValues.map(byName).sort()).toEqual(['Denim', 'clothes']);

            // Verify variant-level facets are present in the new channel
            expect(paperStretcher.variants[0].facetValues.map(byName).sort()).toEqual(['Accessory', 'KB']);

            // Assert the facets/facetValues are the SAME entities as the default channel
            // (reused and assigned to this channel), not freshly-created duplicates.
            // This is the actual invariant of #4673 — name equality alone would still pass
            // if the importer wrongly created new facets in the second channel.
            expect(idsByName(smock.facetValues)).toEqual(defaultSmockFacetValueIds);
            expect(idsByName(paperStretcher.variants[0].facetValues)).toEqual(
                defaultPaperVariantFacetValueIds,
            );
        } finally {
            // Switch back to default channel even if an assertion above fails, so we don't
            // leave the shared client pointed at the second channel for later tests.
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }

        // The default channel must be unharmed by the re-import (entities shared, not moved).
        const defaultAfter = await adminClient.query(getProductsDocument1, { options: {} });
        const smockAfter = defaultAfter.products.items.find((p: any) => p.name === 'Artists Smock');
        const paperAfter = defaultAfter.products.items.find((p: any) => p.name === 'Perfect Paper Stretcher');
        if (!smockAfter || !paperAfter) {
            throw new Error('Expected products to still exist in the default channel after re-import');
        }
        expect(smockAfter.facetValues.map(byName).sort()).toEqual(['Denim', 'clothes']);
        expect(paperAfter.variants[0].facetValues.map(byName).sort()).toEqual(['Accessory', 'KB']);
    }, 30000);

    describe('asset urls', () => {
        let staticServer: http.Server;
        let csvFile: string;

        beforeAll(async () => {
            // Set up minimal static file server
            staticServer = http.createServer((req, res) => {
                const filePath = path.join(__dirname, 'fixtures/assets', req?.url ?? '');
                fs.readFile(filePath, (err, data) => {
                    if (err) {
                        res.writeHead(404);
                        res.end(JSON.stringify(err));
                        return;
                    }
                    res.writeHead(200);
                    res.end(data);
                });
            });
            // Port 0 picks a free port, so that the e2e tests of several checkouts can run at once.
            // The CSV fixture points at port 3456, so a copy of it points at the chosen port.
            await new Promise<void>(resolve => staticServer.listen(0, '127.0.0.1', resolve));
            const { port } = staticServer.address() as AddressInfo;
            const csvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-import-e2e-'));
            csvFile = path.join(csvDir, 'e2e-product-import-asset-urls.csv');
            const fixture = fs.readFileSync(
                path.join(__dirname, 'fixtures', 'e2e-product-import-asset-urls.csv'),
                'utf8',
            );
            fs.writeFileSync(csvFile, fixture.replace(/localhost:3456/g, `127.0.0.1:${port}`));
        });

        afterAll(() => {
            if (csvFile) {
                fs.rmSync(path.dirname(csvFile), { recursive: true, force: true });
            }
            if (staticServer) {
                return new Promise<void>((resolve, reject) => {
                    staticServer.close(err => {
                        if (err) {
                            reject(err);
                        } else {
                            resolve();
                        }
                    });
                });
            }
        });

        it('imports assets with url paths', async () => {
            const timeout = process.env.CI ? 2000 : 1000;
            await new Promise(resolve => {
                setTimeout(resolve, timeout);
            });

            const result = await adminClient.fileUploadMutation({
                mutation: importProductsDocument3,
                filePaths: [csvFile],
                mapVariables: () => ({ csvFile: null }),
            });

            expect(result.importProducts.errors).toEqual([]);
            expect(result.importProducts.imported).toBe(1);
            expect(result.importProducts.processed).toBe(1);

            const productResult = await adminClient.query(getProductsDocument3, {
                options: {
                    filter: {
                        name: { contains: 'guitar' },
                    },
                },
            });

            expect(productResult.products.items.length).toBe(1);
            expect(productResult.products.items[0].featuredAsset!.preview).toBe(
                'test-url/test-assets/guitar__preview.jpg',
            );
        });
    });

    // A shared import runs in a global context and writes only global data, so the state a Store
    // keeps for a global variant survives a reimport (the "supplier import" sequence of the v4
    // Channel redesign). Store A sells the whole global catalog (globalCatalog ALL_EXCEPT); the default
    // Store stands for a second Store which keeps no state of its own. The tests run in order: each
    // builds on the data the tests before it imported.
    describe('shared and Store imports', () => {
        const STORE_A_TOKEN = 'import-store-a';
        let storeAId: string;

        const numericId = (id: string) => Number(String(id).replace('T_', ''));
        // The e2e config gives the API ids a prefix; the rows read from the database have none
        const apiId = (id: ID) => `T_${String(id)}`;
        const basePrices = (productVariantId: ID) =>
            repository(PriceListEntry).find({
                where: { productVariantId, minQuantity: 1 },
                relations: { priceList: true },
            });
        const repository = <T extends ObjectLiteral>(entity: Type<T>) =>
            server.app.get(TransactionalConnection).rawConnection.getRepository(entity);

        // Without a token, the import is shared: it runs in a global context. An Admin API request
        // which names no Store has no Store once there are two, and stock needs the default stock
        // location of a Store, so a shared import runs through the Importer, in a global context
        // which has the default Store.
        async function importCsv(fileName: string, salesChannelToken: string | null = null) {
            if (salesChannelToken === null) {
                const connection = server.app.get(TransactionalConnection).rawConnection;
                const superAdmin = await connection
                    .getRepository(User)
                    .findOneOrFail({ where: { identifier: 'superadmin' } });
                const ctx = await server.app
                    .get(RequestContextService)
                    .create({ apiType: 'admin', store: 1, isGlobal: true, user: superAdmin });
                const result = await lastValueFrom(
                    server.app
                        .get(Importer)
                        .parseAndImport(
                            fs.readFileSync(path.join(__dirname, 'fixtures', fileName), 'utf-8'),
                            ctx,
                        ),
                );
                return { errors: result.errors, imported: result.imported };
            }
            adminClient.setSalesChannelToken(salesChannelToken);
            try {
                const result = await adminClient.fileUploadMutation({
                    mutation: importProductsDocument1,
                    filePaths: [path.join(__dirname, 'fixtures', fileName)],
                    mapVariables: () => ({ csvFile: null }),
                });
                return result.importProducts as { errors: string[]; imported: number };
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        }

        async function variantsBySku(sku: string) {
            return repository(ProductVariant).find({
                where: { sku, deletedAt: IsNull() },
                relations: { product: true },
                order: { id: 'ASC' },
            });
        }

        // Without a price, which a variant does not have in a Store that has not priced it
        async function adminVariant(
            id: ID,
            channelToken: string,
        ): Promise<ResultOf<typeof storeVariantDocument>['productVariant']>;
        async function adminVariant(
            id: ID,
            channelToken: string,
            document: typeof storeVariantWithPriceDocument,
        ): Promise<ResultOf<typeof storeVariantWithPriceDocument>['productVariant']>;
        async function adminVariant(
            id: ID,
            channelToken: string,
            document:
                | typeof storeVariantDocument
                | typeof storeVariantWithPriceDocument = storeVariantDocument,
        ): Promise<
            | ResultOf<typeof storeVariantDocument>['productVariant']
            | ResultOf<typeof storeVariantWithPriceDocument>['productVariant']
        > {
            adminClient.setSalesChannelToken(channelToken);
            try {
                // the overloads above give each document its own result type
                const { productVariant } = await adminClient.query(document, {
                    id: apiId(id),
                });
                return productVariant;
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
        }

        async function shopVariants(slug: string, channelToken: string) {
            shopClient.setSalesChannelToken(channelToken);
            const { product } = await shopClient.query(shopProductDocument, { slug });
            return (product?.variants ?? []) as Array<{ id: string; sku: string; price: number }>;
        }

        function listing(variantId: ID, storeId: string) {
            return repository(Listing).findOneBy({
                productVariantId: numericId(String(variantId)),
                storeId: numericId(storeId),
            });
        }

        beforeAll(async () => {
            const createdStore = await createStore(adminClient, {
                code: STORE_A_TOKEN,
                token: STORE_A_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            // A new Store has no StockLocation, so it uses the default one for the imported stock
            await assignStockLocationsToStores(adminClient, ['T_1'], [createdStore.storeId]);
            storeAId = createdStore.storeId;
            await adminClient.query(setGlobalCatalogDocument, {
                id: storeAId,
                globalCatalog: AssortmentMode.ALL_EXCEPT,
            });
        });

        it('a shared import writes global Products and variants with no Store rows', async () => {
            const result = await importCsv('product-import-store-state.csv');
            expect(result.errors).toEqual([]);

            const [black, white] = await variantsBySku('KETTLE-B').then(async b => [
                b[0],
                (await variantsBySku('KETTLE-W'))[0],
            ]);
            expect(black.product.ownerStoreId).toBeNull();
            expect(await repository(ProductStore).countBy({ productId: black.productId })).toBe(0);
            expect(await repository(Listing).countBy({ productVariantId: In([black.id, white.id]) })).toBe(0);
            // Both ALL_EXCEPT Stores list the variants without a row. The default Store sells them at the
            // global price.
            expect(await shopVariants('shared-kettle', E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual([
                expect.objectContaining({ sku: 'KETTLE-B', price: 10000 }),
                expect.objectContaining({ sku: 'KETTLE-W', price: 10000 }),
            ]);
            expect((await adminVariant(black.id, STORE_A_TOKEN))?.storeListingStatus).toBe(
                StoreListingStatus.LISTED,
            );
        });

        it("a Store's pause, price and Store-scoped value survive a reimport", async () => {
            const [black] = await variantsBySku('KETTLE-B');
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            try {
                await adminClient.query(updateVariantDocument, {
                    input: [
                        {
                            id: apiId(black.id),
                            price: 12000,
                            customFields: { storeNote: 'A note' },
                        },
                    ],
                });
                await listVariantsInStores(
                    adminClient,
                    [apiId(black.id)],
                    [storeAId],
                    StoreListingStatus.PAUSED,
                );
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
            expect((await listing(black.id, storeAId))?.status).toBe(ListingStatus.PAUSED);
            expect(await shopVariants('shared-kettle', STORE_A_TOKEN)).not.toContainEqual(
                expect.objectContaining({ sku: 'KETTLE-B' }),
            );

            const result = await importCsv('product-import-store-state-2.csv');
            expect(result.errors).toEqual([]);

            // Upserted by SKU: the same variants, updated in place, with no new option group
            const after = await variantsBySku('KETTLE-B');
            expect(after.map(v => v.id)).toEqual([black.id]);
            const product = await repository(Product).findOneOrFail({
                where: { id: black.productId },
                relations: { optionGroups: true, variants: true, translations: true },
            });
            expect(product.translations.map(t => t.name)).toEqual(['Shared Kettle 2']);
            expect(product.optionGroups.length).toBe(1);
            expect(product.variants.filter(v => v.deletedAt == null).length).toBe(2);
            expect(await repository(ProductStore).countBy({ productId: black.productId })).toBe(0);

            // The global price and stock change, so the default Store sells at the new price
            expect(await shopVariants('shared-kettle', E2E_DEFAULT_SALES_CHANNEL_TOKEN)).toEqual([
                expect.objectContaining({ sku: 'KETTLE-B', price: 9000 }),
                expect.objectContaining({ sku: 'KETTLE-W', price: 9000 }),
            ]);
            expect((await adminVariant(black.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN))?.stockOnHand).toBe(5);

            // Store A's pause, its own price and its Store-scoped value are unchanged
            expect((await listing(black.id, storeAId))?.status).toBe(ListingStatus.PAUSED);
            const inStoreA = await adminVariant(black.id, STORE_A_TOKEN, storeVariantWithPriceDocument);
            expect(inStoreA).toMatchObject({
                name: 'Shared Kettle 2 Black',
                storeListingStatus: StoreListingStatus.PAUSED,
                price: 12000,
                customFields: { storeNote: 'A note' },
            });
            // It is the entry of Store A's base list, which the reimport leaves alone
            expect(
                (await basePrices(black.id))
                    .filter(e => String(e.priceList.ownerStoreId) === String(numericId(storeAId)))
                    .map(e => e.price),
            ).toEqual([12000]);

            // Unpaused, Store A sells it at its own price again
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            try {
                await listVariantsInStores(
                    adminClient,
                    [apiId(black.id)],
                    [storeAId],
                    StoreListingStatus.LISTED,
                );
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
            expect(await shopVariants('shared-kettle', STORE_A_TOKEN)).toContainEqual(
                expect.objectContaining({ sku: 'KETTLE-B', price: 12000 }),
            );
        });

        it("deleting and recreating a variant drops every Store's exceptions", async () => {
            const [black] = await variantsBySku('KETTLE-B');
            adminClient.setSalesChannelToken(STORE_A_TOKEN);
            try {
                await listVariantsInStores(
                    adminClient,
                    [apiId(black.id)],
                    [storeAId],
                    StoreListingStatus.PAUSED,
                );
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            }
            await adminClient.query(deleteProductVariantDocument, { id: apiId(black.id) });

            const result = await importCsv('product-import-store-state-2.csv');
            expect(result.errors).toEqual([]);

            const [recreated] = await variantsBySku('KETTLE-B');
            expect(recreated.id).not.toEqual(black.id);
            expect(recreated.productId).toEqual(black.productId);
            expect(await listing(recreated.id, storeAId)).toBeNull();
            expect(await adminVariant(recreated.id, STORE_A_TOKEN)).toMatchObject({
                storeListingStatus: StoreListingStatus.LISTED,
                customFields: { storeNote: null },
            });
        });

        it('an empty cell leaves the value unchanged, and a new option value joins the group', async () => {
            const [white] = await variantsBySku('KETTLE-W');
            const before = await repository(ProductVariant).findOneOrFail({
                where: { id: white.id },
                relations: { taxCategory: true },
            });
            const result = await importCsv('product-import-store-state-empty-cells.csv');
            expect(result.errors).toEqual([]);

            const after = await adminVariant(
                white.id,
                E2E_DEFAULT_SALES_CHANNEL_TOKEN,
                storeVariantWithPriceDocument,
            );
            expect(after?.price).toBe(9000);
            expect((await adminVariant(white.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN))?.stockOnHand).toBe(5);
            const reloaded = await repository(ProductVariant).findOneOrFail({
                where: { id: white.id },
                relations: { taxCategory: true },
            });
            expect(reloaded.trackInventory).toBe(before.trackInventory);
            expect(reloaded.taxCategory.id).toEqual(before.taxCategory.id);

            // The new value Red is an option of the Product's own colour group
            const [red] = await variantsBySku('KETTLE-R');
            expect(red.productId).toEqual(white.productId);
            const product = await repository(Product).findOneOrFail({
                where: { id: white.productId },
                relations: { optionGroups: { options: { translations: true } } },
            });
            expect(product.optionGroups.length).toBe(1);
            expect(
                product.optionGroups[0].options
                    .filter(o => o.deletedAt == null)
                    .map(o => o.translations[0].name)
                    .sort(),
            ).toEqual(['Black', 'Red', 'White']);
        });

        it('a reimport without stock columns and with blank facet cells leaves them unchanged', async () => {
            const [white] = await variantsBySku('KETTLE-W');
            const load = () =>
                repository(ProductVariant).findOneOrFail({
                    where: { id: white.id },
                    relations: { facetValues: true, product: { facetValues: true, translations: true } },
                });
            const before = await load();
            expect(before.product.facetValues.length).toBe(1);
            const result = await importCsv('product-import-store-state-no-stock.csv');
            expect(result.errors).toEqual([]);

            const after = await load();
            expect((await adminVariant(white.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN))?.stockOnHand).toBe(5);
            expect(after.trackInventory).toBe(before.trackInventory);
            expect(after.product.facetValues.map(fv => fv.id)).toEqual(
                before.product.facetValues.map(fv => fv.id),
            );
            expect(after.facetValues.map(fv => fv.id)).toEqual(before.facetValues.map(fv => fv.id));
            expect(after.product.translations[0].description).toBe(
                before.product.translations[0].description,
            );
        });

        it('keeps the assets of a Product when the row names none, and replaces them when it names some', async () => {
            const [white] = await variantsBySku('KETTLE-W');
            // Asset names are translated, so they are read from the translations
            const assetNames = async () =>
                (
                    await repository(ProductAsset).find({
                        where: { productId: white.productId },
                        relations: { asset: { translations: true } },
                        order: { position: 'ASC' },
                    })
                ).map(pa => pa.asset.translations[0]?.name);
            expect((await importCsv('product-import-store-state-assets.csv')).errors).toEqual([]);
            expect(await assetNames()).toEqual(['pps1.jpg', 'pps2.jpg']);
            expect((await importCsv('product-import-store-state-empty-cells.csv')).errors).toEqual([]);
            expect(await assetNames()).toEqual(['pps1.jpg', 'pps2.jpg']);
            expect((await importCsv('product-import-store-state-assets-2.csv')).errors).toEqual([]);
            expect(await assetNames()).toEqual(['pps2.jpg']);
        });

        it('a shared import does not write Store-scoped values', async () => {
            const result = await importCsv('product-import-store-values.csv');
            expect(result.errors).toEqual([
                'The Store-scoped custom field "ProductVariant.storeNote" is not imported in a global ' +
                    'or a Seller context. Import it in the context of the Store it is for.',
            ]);
            expect(result.imported).toBe(1);
            const [mug] = await variantsBySku('MUG-1');
            expect(mug.product.ownerStoreId).toBeNull();
            expect(await repository(Listing).countBy({ productVariantId: mug.id })).toBe(0);
            expect(
                (await adminVariant(mug.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN))?.customFields.storeNote,
            ).toBeNull();
        });

        it('a Store import writes Store-owned rows and its Store-scoped values', async () => {
            const result = await importCsv('product-import-store-values.csv', STORE_A_TOKEN);
            expect(result.errors).toEqual([]);

            const storeOwned = (await variantsBySku('MUG-1')).filter(v => v.product.ownerStoreId != null);
            expect(storeOwned.length).toBe(1);
            const [mug] = storeOwned;
            expect(String(mug.product.ownerStoreId)).toBe(String(numericId(storeAId)));
            expect((await listing(mug.id, storeAId))?.status).toBe(ListingStatus.LISTED);
            expect((await adminVariant(mug.id, STORE_A_TOKEN))?.customFields.storeNote).toBe('partner value');

            // A Store import upserts among the Store's own variants
            await importCsv('product-import-store-values.csv', STORE_A_TOKEN);
            const again = (await variantsBySku('MUG-1')).filter(v => v.product.ownerStoreId != null);
            expect(again.map(v => v.id)).toEqual([mug.id]);
        });

        // A Seller import writes no Store rows, also in a context with a Store, and reports the
        // Store-scoped values it does not write. It assigns the global Facet values, and creates
        // none, since a Seller owns no Facets
        it('a Seller import writes Seller-owned rows and no Store rows', async () => {
            const seller = await repository(Seller).save(new Seller({ name: 'CSV import seller' }));
            // The Seller's stock is recorded in a location which it owns
            await repository(StockLocation).save(
                new StockLocation({
                    name: 'CSV import seller warehouse',
                    description: '',
                    ownerSellerId: seller.id,
                }),
            );
            await repository(PriceList).save(
                new PriceList({
                    name: 'CSV import seller USD',
                    code: 'csv-import-seller-usd',
                    currencyCode: CurrencyCode.USD,
                    isBase: true,
                    ownerSellerId: seller.id,
                }),
            );
            const ctx = await server.app.get(RequestContextService).create({
                apiType: 'admin',
                salesChannelToken: STORE_A_TOKEN,
                seller,
            });
            expect(ctx.isSellerContext).toBe(true);
            const csv = fs.readFileSync(
                path.join(__dirname, 'fixtures', 'product-import-seller.csv'),
                'utf-8',
            );
            const result = await lastValueFrom(server.app.get(Importer).parseAndImport(csv, ctx));
            expect(result.errors).toEqual([
                'The Store-scoped custom field "ProductVariant.storeNote" is not imported in a global ' +
                    'or a Seller context. Import it in the context of the Store it is for.',
                'The Facet value "origin:Mars" does not exist. A Seller import only assigns existing ' +
                    'global Facet values, so it was not assigned',
            ]);
            expect(result.imported).toBe(1);

            const [lamp] = await variantsBySku('SELLER-LAMP-1');
            expect([lamp.product.ownerStoreId, lamp.product.ownerSellerId]).toEqual([null, seller.id]);
            expect(await repository(ProductStore).countBy({ productId: lamp.productId })).toBe(0);
            expect(await repository(Listing).countBy({ productVariantId: lamp.id })).toBe(0);
            const product = await repository(Product).findOneOrFail({
                where: { id: lamp.productId },
                relations: { facetValues: { facet: true } },
            });
            const variant = await repository(ProductVariant).findOneOrFail({
                where: { id: lamp.id },
                relations: { facetValues: { facet: true } },
            });
            for (const facetValues of [product.facetValues, variant.facetValues]) {
                expect(
                    facetValues.map(fv => [fv.facet.code, fv.code, fv.ownerStoreId, fv.ownerSellerId]),
                ).toEqual([['brand', 'steam', null, null]]);
            }
            // Nothing was created for the missing value
            expect(await repository(Facet).countBy({ code: 'origin' })).toBe(0);
        });

        it('reimporting shared option groups reuses them', async () => {
            const sharedGroups = async () =>
                (
                    await repository(ProductOptionGroup).find({
                        where: {
                            code: In(['shoe-size', 'tshirt-size', 'apparel-color']),
                            deletedAt: IsNull(),
                        },
                        relations: { options: true },
                        order: { id: 'ASC' },
                    })
                ).map(g => ({ id: g.id, code: g.code, options: g.options.map(o => o.id).sort() }));
            expect((await importCsv('product-import-shared-options.csv')).errors).toEqual([]);
            const before = await sharedGroups();
            const groupCount = await repository(ProductOptionGroup).countBy({ deletedAt: IsNull() });
            expect(before.map(g => g.code).sort()).toEqual(['apparel-color', 'shoe-size', 'tshirt-size']);

            expect((await importCsv('product-import-shared-options.csv')).errors).toEqual([]);
            expect(await sharedGroups()).toEqual(before);
            expect(await repository(ProductOptionGroup).countBy({ deletedAt: IsNull() })).toBe(groupCount);
        });

        it('reports the rows it cannot match, and imports the others', async () => {
            expect((await importCsv('product-import-row-errors-base.csv')).errors).toEqual([]);
            const [beta] = await variantsBySku('BETA-1');

            const result = await importCsv('product-import-row-errors.csv');
            expect(result.errors).toEqual([
                'A variant of product "Alpha" has no SKU, so it cannot be matched to a variant of the existing ' +
                    'Product, and the row is not imported',
                'The SKUs of product "Alpha again" were imported by an earlier row of the file, so the row is not imported',
                expect.stringContaining('The SKUs of product "Mixed" belong to variants of several Products'),
                'The option groups of product "Beta" do not match those of the existing Product, so ' +
                    "the row is not imported. Change the Product's options in the Admin.",
            ]);
            // Only the first row is imported
            expect(result.imported).toBe(1);
            // ALPHA-1 is updated once, by the first row; BETA-1 stays with its own Product
            const [alpha] = await variantsBySku('ALPHA-1');
            expect((await variantsBySku('ALPHA-1')).length).toBe(1);
            expect(
                (await adminVariant(alpha.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN, storeVariantWithPriceDocument))
                    ?.price,
            ).toBe(1100);
            expect((await variantsBySku('BETA-1')).map(v => v.productId)).toEqual([beta.productId]);
            expect(
                (await adminVariant(beta.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN, storeVariantWithPriceDocument))
                    ?.price,
            ).toBe(2000);
            expect(
                await repository(ProductVariant).countBy({ productId: alpha.productId, deletedAt: IsNull() }),
            ).toBe(1);
        });

        it('a reimport which would add an option to a shared group is reported, and writes nothing', async () => {
            expect((await importCsv('product-import-shared-size.csv')).errors).toEqual([]);
            const [jumperS] = await variantsBySku('JUMPER-S');
            const [scarfS] = await variantsBySku('SCARF-S');
            const groupsOf = async (productId: ID) =>
                (
                    await repository(Product).findOneOrFail({
                        where: { id: productId },
                        relations: { optionGroups: { options: { translations: true } } },
                    })
                ).optionGroups.map(g => ({
                    id: g.id,
                    code: g.code,
                    options: g.options
                        .filter(o => o.deletedAt == null)
                        .map(o => o.translations[0].name)
                        .sort(),
                }));
            const [sharedGroup] = await groupsOf(scarfS.productId);
            expect(sharedGroup.code).toBe('size');
            expect((await groupsOf(jumperS.productId)).map(g => g.id)).toEqual([sharedGroup.id]);

            // The second file names the group "size" without a code. It matches the shared group by its
            // name, but its new value XL would add an option to it
            const result = await importCsv('product-import-shared-size-2.csv');
            expect(result.errors).toEqual([
                'The option "XL" of product "Wool Jumper" would be added to the option group "size", which ' +
                    'other Products also use, so the row is not imported. Add the option in the Admin.',
            ]);
            expect(result.imported).toBe(0);

            expect(await groupsOf(scarfS.productId)).toEqual([sharedGroup]);
            expect(await groupsOf(jumperS.productId)).toEqual([sharedGroup]);
            expect(await variantsBySku('JUMPER-XL')).toEqual([]);
            // The skipped row creates no Facets or FacetValues
            expect(await repository(FacetValue).countBy({ code: In(['cashmere', 'merino']) })).toBe(0);
        });

        it('a blank list custom field cell leaves the value unchanged', async () => {
            // The Product was imported by the test above, with keywords
            const result = await importCsv('product-import-shared-size-3.csv');
            expect(result.errors).toEqual([]);
            expect(result.imported).toBe(1);
            const [jumperS] = await variantsBySku('JUMPER-S');
            const { product } = await adminClient.query(
                gql`
                    query ($id: ID!) {
                        product(id: $id) {
                            customFields {
                                keywords
                            }
                        }
                    }
                `,
                { id: apiId(jumperS.productId) },
            );
            expect(product.customFields.keywords).toEqual(['warm', 'wool']);
        });

        it('reimports a Product duplicated in the Admin, which shares the option groups of the original', async () => {
            const [white] = await variantsBySku('KETTLE-W');
            const { duplicateEntity } = await adminClient.query(duplicateEntityDocument, {
                input: {
                    entityName: 'Product',
                    entityId: apiId(white.productId),
                    duplicatorInput: {
                        code: 'product-duplicator',
                        arguments: [{ name: 'includeVariants', value: 'true' }],
                    },
                },
            });
            expect(duplicateEntity).toHaveProperty('newEntityId');

            const result = await importCsv('product-import-duplicate.csv');
            expect(result.errors).toEqual([]);
            expect(result.imported).toBe(1);
            const [copy] = await variantsBySku('KETTLE-W-copy');
            // The copy was made in the default Store, so it has that Store's price, which a shared
            // import leaves alone. The import writes the global price.
            expect(
                (await adminVariant(copy.id, E2E_DEFAULT_SALES_CHANNEL_TOKEN, storeVariantWithPriceDocument))
                    ?.price,
            ).toBe(9000);
            expect(
                (await basePrices(copy.id)).map(e => ({
                    ownerStoreId: e.priceList.ownerStoreId,
                    price: e.price,
                })),
            ).toEqual(
                expect.arrayContaining([
                    { ownerStoreId: null, price: 7700 },
                    { ownerStoreId: expect.anything(), price: 9000 },
                ]),
            );

            // A new value would add an option to the group which the original also uses
            const second = await importCsv('product-import-duplicate-2.csv');
            expect(second.errors).toEqual([
                'The option "Green" of product "Shared Kettle (copy)" would be added to the option group ' +
                    '"shared-kettle-colour", which other Products also use, so the row is not imported. Add the option in the Admin.',
            ]);
            expect(second.imported).toBe(0);
            expect(await variantsBySku('KETTLE-G-copy')).toEqual([]);
        });

        it("a Store import writes the price in the Store's own currency", async () => {
            const createdStore = await createStore(adminClient, {
                code: 'import-store-eur',
                token: 'import-store-eur',
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: false,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            const eurStoreId = numericId(createdStore.storeId);
            await assignStockLocationsToStores(adminClient, ['T_1'], [createdStore.storeId]);
            expect((await importCsv('product-import-store-values.csv', 'import-store-eur')).errors).toEqual(
                [],
            );
            const [mug] = (await variantsBySku('MUG-1')).filter(
                v => String(v.product.ownerStoreId) === String(eurStoreId),
            );
            // The price goes to the Store's base list in its currency, and to no global list
            const prices = await basePrices(mug.id);
            expect(
                prices.map(e => ({
                    storeId: String(e.priceList.ownerStoreId),
                    isBase: e.priceList.isBase,
                    currencyCode: e.priceList.currencyCode,
                })),
            ).toEqual([{ storeId: String(eurStoreId), isBase: true, currencyCode: CurrencyCode.EUR }]);
        });
    });
});

const importProductsDocument1 = graphql(`
    mutation ImportProducts($csvFile: Upload!) {
        importProducts(csvFile: $csvFile) {
            imported
            processed
            errors
        }
    }
`);

const getProductsDocument1 = graphql(`
    query GetProducts($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                id
                name
                slug
                description
                featuredAsset {
                    id
                    name
                    preview
                    source
                }
                assets {
                    id
                    name
                    preview
                    source
                }
                optionGroups {
                    id
                    code
                    name
                }
                facetValues {
                    id
                    name
                    facet {
                        id
                        name
                    }
                }
                customFields {
                    pageType
                    owner {
                        id
                    }
                    keywords
                    localName
                }
                variants {
                    id
                    name
                    sku
                    price
                    taxCategory {
                        id
                        name
                    }
                    options {
                        id
                        code
                    }
                    assets {
                        id
                        name
                        preview
                        source
                    }
                    featuredAsset {
                        id
                        name
                        preview
                        source
                    }
                    facetValues {
                        id
                        code
                        name
                        facet {
                            id
                            name
                        }
                    }
                    stockOnHand
                    trackInventory
                    stockMovements {
                        items {
                            ... on StockMovement {
                                id
                                type
                                quantity
                            }
                        }
                    }
                    customFields {
                        valid
                        weight
                    }
                }
            }
        }
    }
`);

const getSharedOptionsProductsDocument = graphql(`
    query GetSharedOptionsProducts($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                id
                name
                slug
                optionGroups {
                    id
                    code
                    name
                }
                variants {
                    id
                    name
                    sku
                    options {
                        id
                        code
                        name
                    }
                }
            }
        }
    }
`);

const importProductsDocument2 = graphql(`
    mutation ImportProducts($csvFile: Upload!) {
        importProducts(csvFile: $csvFile) {
            imported
            processed
            errors
        }
    }
`);

const getProductsDocument2 = graphql(`
    query GetProducts($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                id
                name
                slug
                description
                featuredAsset {
                    id
                    name
                    preview
                    source
                }
                assets {
                    id
                    name
                    preview
                    source
                }
                optionGroups {
                    id
                    code
                    name
                }
                facetValues {
                    id
                    name
                    facet {
                        id
                        name
                    }
                }
                customFields {
                    pageType
                    owner {
                        id
                    }
                    keywords
                    localName
                }
                variants {
                    id
                    name
                    sku
                    price
                    taxCategory {
                        id
                        name
                    }
                    options {
                        id
                        code
                        name
                    }
                    assets {
                        id
                        name
                        preview
                        source
                    }
                    featuredAsset {
                        id
                        name
                        preview
                        source
                    }
                    facetValues {
                        id
                        code
                        name
                        facet {
                            id
                            name
                        }
                    }
                    stockOnHand
                    trackInventory
                    stockMovements {
                        items {
                            ... on StockMovement {
                                id
                                type
                                quantity
                            }
                        }
                    }
                    customFields {
                        weight
                    }
                }
            }
        }
    }
`);

const importProductsDocument3 = graphql(`
    mutation ImportProducts($csvFile: Upload!) {
        importProducts(csvFile: $csvFile) {
            imported
            processed
            errors
        }
    }
`);

const getProductsDocument3 = graphql(`
    query GetProducts($options: ProductListOptions) {
        products(options: $options) {
            totalItems
            items {
                id
                name
                featuredAsset {
                    id
                    name
                    preview
                }
            }
        }
    }
`);

const storeVariantDocument = graphql(`
    query ImportStoreVariant($id: ID!) {
        productVariant(id: $id) {
            id
            name
            stockOnHand
            storeListingStatus
            customFields {
                storeNote
            }
        }
    }
`);

const storeVariantWithPriceDocument = graphql(`
    query ImportStoreVariantWithPrice($id: ID!) {
        productVariant(id: $id) {
            id
            name
            price
            storeListingStatus
            customFields {
                storeNote
            }
        }
    }
`);

const shopProductDocument = shopGraphql(`
    query ImportShopProduct($slug: String!) {
        product(slug: $slug) {
            id
            variants {
                id
                sku
                price
            }
        }
    }
`);
