import { expect, test } from '@playwright/test';

import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';

test.describe('Sellers', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'seller',
        entityNamePlural: 'sellers',
        listPath: '/sellers',
        listTitle: 'Sellers',
        newButtonLabel: 'New Seller',
        newPageTitle: 'New seller',
        createFields: [{ label: 'Name', value: 'E2E Test Seller' }],
        updateFields: [{ label: 'Name', value: 'E2E Test Seller Updated' }],
        hasBulkDelete: true,
    });

    test('shows the seller Listings block on the seller detail page', async ({ browser, page }) => {
        const fixtures = await ScopeFixtures.open(browser);
        let sellerProductId: string | undefined;
        try {
            const defaultStoreId = await fixtures.defaultStoreId();
            const sellerId = await fixtures.createSeller('B3 Block Seller');

            const { createProduct } = await fixtures.gql(
                `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
                {
                    input: {
                        owner: { kind: 'SELLER', sellerId },
                        translations: [
                            {
                                languageCode: 'en',
                                name: 'B3 Block Kettle',
                                slug: 'b3-block-kettle',
                                description: '',
                            },
                        ],
                    },
                },
            );
            sellerProductId = createProduct.id as string;

            const { createProductVariants } = await fixtures.gql(
                `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
                {
                    input: [
                        {
                            productId: sellerProductId,
                            sku: 'B3-KETTLE-1',
                            translations: [{ languageCode: 'en', name: 'B3 Block Kettle' }],
                        },
                    ],
                },
            );
            const variantId = createProductVariants[0].id as string;

            await fixtures.gql(
                `mutation ($input: CreateListingInput!) { createListing(input: $input) { id } }`,
                {
                    input: { productVariantId: variantId, storeId: defaultStoreId, sellerId },
                },
            );

            await page.goto(`/sellers/${sellerId}`);
            await expect(page.getByRole('heading', { name: 'B3 Block Seller' })).toBeVisible({
                timeout: 15_000,
            });

            const listingsTable = page.getByTestId('seller-listings-table');
            await expect(listingsTable).toBeVisible({ timeout: 15_000 });
            const row = listingsTable.locator('tbody tr').filter({ hasText: 'B3 Block Kettle' });
            await expect(row).toBeVisible();
            await expect(row.getByTestId('listing-status-pending')).toBeVisible();

            await row.getByRole('button', { name: 'Approve' }).click();
            await expect(row.getByTestId('listing-status-approved')).toBeVisible({ timeout: 10_000 });
        } finally {
            if (sellerProductId) {
                await fixtures.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                    id: sellerProductId,
                });
            }
            await fixtures.cleanUp();
        }
    });
});
