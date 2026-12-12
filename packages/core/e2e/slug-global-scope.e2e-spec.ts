import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, StoreListingStatus } from '@vendure/common/lib/generated-types';
import { DefaultSlugStrategy, mergeConfig } from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';

// OSS-1000 — `new DefaultSlugStrategy({ uniqueness: 'global' })` keeps slugs unique across all Stores,
// for setups such as a marketplace where one storefront shows several Stores' products.
describe('Slug uniqueness: global', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            entityOptions: { slugStrategy: new DefaultSlugStrategy({ uniqueness: 'global' }) },
        }),
    );
    const B_TOKEN = 'slug-global-b';
    const C_TOKEN = 'slug-global-c';
    let bStoreId: string;

    const createProduct = graphql(`
        mutation GlobalSlugCreateProduct($input: CreateProductInput!) {
            createProduct(input: $input) {
                id
                slug
            }
        }
    `);
    const listProducts = graphql(`
        mutation GlobalSlugListProducts($input: SetProductsStoreListingInput!) {
            setProductsStoreListing(input: $input) {
                productId
            }
        }
    `);
    const slugForEntity = graphql(`
        query GlobalSlugForEntity($input: SlugForEntityInput!) {
            slugForEntity(input: $input)
        }
    `);

    async function newProduct(token: string, slug: string) {
        adminClient.setSalesChannelToken(token);
        const { createProduct: p } = await adminClient.query(createProduct, {
            input: { translations: [{ languageCode: LanguageCode.en, name: slug, slug, description: '' }] },
        });
        return p;
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['global-b', B_TOKEN],
            ['global-c', C_TOKEN],
        ]) {
            const createdStore = await createStore(adminClient, {
                code,
                token,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            if (code === 'global-b') {
                bStoreId = createdStore.storeId;
            }
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('a slug used in one Store is suffixed in another', async () => {
        expect((await newProduct(B_TOKEN, 'global-one')).slug).toBe('global-one');
        expect((await newProduct(C_TOKEN, 'global-one')).slug).toBe('global-one-2');
    });

    it('slugForEntity checks every Store', async () => {
        adminClient.setSalesChannelToken(C_TOKEN);
        const { slugForEntity: s } = await adminClient.query(slugForEntity, {
            input: { entityName: 'Product', fieldName: 'slug', inputValue: 'global one' },
        });
        expect(s).toBe('global-one-1');
    });

    it('listing in another Store never conflicts', async () => {
        const p = await newProduct(C_TOKEN, 'global-two');
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { setProductsStoreListing } = await adminClient.query(listProducts, {
            input: { storeIds: [bStoreId], productIds: [p.id], status: StoreListingStatus.LISTED },
        });
        expect(setProductsStoreListing.map(x => x.productId)).toEqual([p.id]);
    });
});
