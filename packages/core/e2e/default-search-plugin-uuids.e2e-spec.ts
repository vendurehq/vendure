/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ListingStatus, SortOrder } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    Listing,
    mergeConfig,
    ProductVariant,
    Seller,
    Store,
    TransactionalConnection,
    UuidIdStrategy,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestSearchVisibilityPlugin } from './fixtures/test-plugins/search-visibility-test-plugin';
import { facetValueFragment } from './graphql/fragments-admin';
import { FragmentOf } from './graphql/graphql-admin';
import { getCustomerListDocument, getFacetListDocument } from './graphql/shared-definitions';
import { searchProductsShopDocument } from './graphql/shop-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';

describe('Default search plugin with UUIDs', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [
                DefaultSearchPlugin.init({ indexStockStatus: true }),
                DefaultJobQueuePlugin,
                TestSearchVisibilityPlugin,
            ],
            entityOptions: {
                entityIdStrategy: new UuidIdStrategy(),
            },
        }),
    );

    let plantsFacetValue: FragmentOf<typeof facetValueFragment>;
    let furnitureFacetValue: FragmentOf<typeof facetValueFragment>;
    let photoFacetValue: FragmentOf<typeof facetValueFragment>;
    let electronicsFacetValue: FragmentOf<typeof facetValueFragment>;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-default-search.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        // A precaution against a race condition in which the index
        // rebuild is not completed in time for the first test.
        await new Promise(resolve => setTimeout(resolve, 5000));

        // We have extra time here because a lot of jobs are
        // triggered from all the product updates
        await awaitRunningJobs(adminClient, 10_000, 1000);

        const { facets } = await adminClient.query(getFacetListDocument, {
            options: {
                sort: {
                    name: SortOrder.ASC,
                },
            },
        });
        plantsFacetValue = facets.items[0].values.find(v => v.code === 'plants')!;
        furnitureFacetValue = facets.items[0].values.find(v => v.code === 'furniture')!;
        photoFacetValue = facets.items[0].values.find(v => v.code === 'photo')!;
        electronicsFacetValue = facets.items[0].values.find(v => v.code === 'electronics')!;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it('can filter by facetValueFilters', async () => {
        const result = await shopClient.query(searchProductsShopDocument, {
            input: {
                facetValueFilters: [{ and: plantsFacetValue.id }],
                groupByProduct: true,
                sort: { name: SortOrder.ASC },
            },
        });
        expect(result.search.items.map(i => i.productName)).toEqual([
            'Bonsai Tree',
            'Orchid',
            'Spiky Cactus',
        ]);
    });

    it('can filter by facetValueFilters', async () => {
        await adminClient.query(getFacetListDocument);
        const result = await shopClient.query(searchProductsShopDocument, {
            input: {
                facetValueFilters: [
                    { and: electronicsFacetValue.id },
                    { or: [plantsFacetValue.id, photoFacetValue.id] },
                ],
                sort: { name: SortOrder.ASC },
                groupByProduct: true,
            },
        });
        expect(result.search.items.map(i => i.productName)).toEqual([
            'Camera Lens',
            'Instant Camera',
            'Slr Camera',
            'Tripod',
        ]);
    });

    describe('filter by Seller', () => {
        const searchBySeller = async (sellerId: string) => {
            const { search } = await shopClient.query(searchProductsShopDocument, {
                input: { sellerId, groupByProduct: true },
            });
            expect(search.totalItems).toBe(search.items.length);
            return search.items.map(i => i.productName);
        };

        it('finds what the Seller offers', async () => {
            const connection = server.app.get(TransactionalConnection).rawConnection;
            const store = await connection.getRepository(Store).findOneByOrFail({});
            const variant = await connection
                .getRepository(ProductVariant)
                .findOneOrFail({ where: { product: { translations: { name: 'Orchid' } } } });
            const seller = await connection.getRepository(Seller).save(new Seller({ name: 'Orchid seller' }));
            await connection.getRepository(Listing).save(
                new Listing({
                    sellerId: seller.id,
                    storeId: store.id,
                    productVariantId: variant.id,
                    status: ListingStatus.LISTED,
                }),
            );
            expect(await searchBySeller(String(seller.id))).toEqual(['Orchid']);
        });

        it('finds nothing for a Seller which does not exist', async () => {
            expect(await searchBySeller('9f0c1f0e-7a43-4a53-9d0a-2f1d4d5b6c7e')).toEqual([]);
        });

        it('finds nothing for an id which is not a UUID', async () => {
            expect(await searchBySeller('abc')).toEqual([]);
        });
    });

    it('applies buyer visibility with UUID ids', async () => {
        const { customers } = await adminClient.query(getCustomerListDocument, { options: { take: 1 } });
        const customer = customers.items[0];
        const allPlants = await shopClient.query(searchProductsShopDocument, {
            input: {
                facetValueFilters: [{ and: plantsFacetValue.id }],
                groupByProduct: false,
                sort: { name: SortOrder.ASC },
            },
        });
        const bonsai = allPlants.search.items.find(i => i.productName === 'Bonsai Tree')!;

        const lift = await TestSearchVisibilityPlugin.restrictCustomer(server.app, customer.id, [
            bonsai.productVariantId,
        ]);
        try {
            await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
            const restricted = await shopClient.query(searchProductsShopDocument, {
                input: {
                    facetValueFilters: [{ and: plantsFacetValue.id }],
                    groupByProduct: true,
                    sort: { name: SortOrder.ASC },
                },
            });
            expect(restricted.search.items.map(i => i.productName)).toEqual(['Bonsai Tree']);
            expect(restricted.search.totalItems).toBe(1);
        } finally {
            await shopClient.asAnonymousUser();
            await lift();
        }

        const liftEmpty = await TestSearchVisibilityPlugin.restrictCustomer(server.app, customer.id, []);
        try {
            await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
            const none = await shopClient.query(searchProductsShopDocument, {
                input: {
                    facetValueFilters: [{ and: plantsFacetValue.id }],
                    groupByProduct: true,
                },
            });
            expect(none.search.items).toEqual([]);
            expect(none.search.totalItems).toBe(0);
        } finally {
            await shopClient.asAnonymousUser();
            await liftEmpty();
        }
    });
});
