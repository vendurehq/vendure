import { expect, test } from '@playwright/test';

import { withOwnSession } from '../../utils/own-session.js';
import {
    E2E_ADMIN_PASSWORD,
    ScopeFixtures,
    startInAllStores,
    startInStore,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import {
    addStoreFilter,
    changeStoreFilter,
    openNewStoreFilter,
    removeStoreFilter,
    storeFilterChip,
} from '../../utils/store-filter.js';

test.describe('Listings', () => {
    test.describe.configure({ mode: 'serial' });

    test('a Seller admin creates a Listing, a Store admin approves it, and it shows Listed', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        let sellerProductId: string | undefined;
        try {
            const storeId = await fixtures.createStore('b3-listings-store');
            const sellerId = await fixtures.createSeller('B3 Listings Seller');

            const { createProduct } = await fixtures.gql(
                `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
                {
                    input: {
                        owner: { kind: 'SELLER', sellerId },
                        translations: [
                            {
                                languageCode: 'en',
                                name: 'B3 Listing Mug',
                                slug: 'b3-listing-mug',
                                description: '',
                            },
                        ],
                    },
                },
            );
            sellerProductId = createProduct.id as string;

            await fixtures.gql(
                `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
                {
                    input: [
                        {
                            productId: sellerProductId,
                            sku: 'B3-MUG-1',
                            translations: [{ languageCode: 'en', name: 'B3 Listing Mug' }],
                        },
                    ],
                },
            );

            const sellerRoleId = await fixtures.createRole(
                {
                    code: 'b3-seller-listings-role',
                    description: 'B3 seller listings role',
                    permissions: [
                        'ReadCatalog',
                        'ReadProduct',
                        'ReadSeller',
                        'CreateListing',
                        'UpdateListing',
                    ],
                },
                { sellerId },
            );
            const sellerEmail = `b3-seller-${Date.now()}`;
            await fixtures.createAdministrator(sellerEmail, [
                { roleId: sellerRoleId, scope: { kind: 'SELLER', sellerId } },
            ]);

            const storeRoleId = await fixtures.createRole(
                {
                    code: 'b3-store-listings-role',
                    description: 'B3 store listings role',
                    permissions: [
                        'ReadCatalog',
                        'ReadProduct',
                        'ApproveListing',
                        'UpdateListing',
                        'ReadSeller',
                    ],
                },
                { storeToken: 'b3-listings-store' },
            );
            const storeEmail = `b3-store-${Date.now()}`;
            await fixtures.createAdministrator(storeEmail, [
                { roleId: storeRoleId, scope: { kind: 'STORE', storeId } },
            ]);

            await test.step('Seller admin creates a Listing in My listings', async () => {
                await withOwnSession(
                    browser,
                    async sellerPage => {
                        await sellerPage.goto('/listings');
                        await expect(
                            sellerPage.getByRole('heading', { name: 'My listings', exact: true }),
                        ).toBeVisible({ timeout: 15_000 });

                        await sellerPage.getByRole('button', { name: 'New listing' }).click();
                        const dialog = sellerPage.getByRole('dialog', { name: 'New listing' });
                        await expect(dialog).toBeVisible();

                        await dialog.getByRole('combobox', { name: /Select variant/i }).click();
                        await sellerPage.getByPlaceholder('Search variants...').fill('B3 Listing Mug');
                        await sellerPage.getByRole('option', { name: /B3 Listing Mug/i }).click();

                        await dialog.locator('#listing-store-id').click();
                        await sellerPage.getByRole('option', { name: 'b3-listings-store' }).click();
                        await dialog.getByRole('button', { name: 'Create listing' }).click();
                        await expect(dialog).toBeHidden();

                        const row = sellerPage.locator('tbody tr').filter({ hasText: 'B3 Listing Mug' });
                        await expect(row).toBeVisible({ timeout: 15_000 });
                        await expect(row.getByTestId('listing-status-pending')).toBeVisible();
                        const headers = sellerPage.locator('thead th');
                        await expect(headers.filter({ hasText: /^Seller$/ })).toHaveCount(0);
                        await expect(headers.filter({ hasText: /^Store$/ })).toBeVisible();

                        await expect(row.getByRole('button', { name: /^Set stock/ })).toBeVisible();

                        await expect(row.getByRole('cell', { name: 'b3-listings-store' })).toBeVisible();

                        await saveScreenshot(sellerPage, 'b3-seller-my-listings');

                        // A Seller may not look up the Stores, so the page of the Seller reads their names with its Listings
                        await sellerPage.goto(`/sellers/${sellerId}`);
                        const sellerPageRow = sellerPage
                            .getByTestId('seller-listings-table')
                            .locator('tbody tr')
                            .filter({ hasText: 'B3 Listing Mug' });
                        await expect(
                            sellerPageRow.getByRole('cell', { name: 'b3-listings-store' }),
                        ).toBeVisible({ timeout: 15_000 });
                    },
                    { username: `${sellerEmail}@test.com`, password: E2E_ADMIN_PASSWORD },
                );
            });

            await test.step('Store admin filters Pending and approves the Listing', async () => {
                await withOwnSession(
                    browser,
                    async storePage => {
                        await startInStore(storePage, storeId);
                        await storePage.goto('/listings');
                        await expect(
                            storePage.getByRole('heading', { name: 'Listings', exact: true }),
                        ).toBeVisible({ timeout: 15_000 });

                        const pendingPreset = storePage.getByTestId('listings-pending-preset');
                        await pendingPreset.click();
                        await expect(pendingPreset).toHaveAttribute('aria-pressed', 'true');
                        const row = storePage.locator('tbody tr').filter({ hasText: 'B3 Listing Mug' });
                        await expect(row).toBeVisible({ timeout: 15_000 });
                        await expect(row).toContainText('B3 Listings Seller');
                        // The stock is the Seller's own, for its offers in every Store
                        await expect(row.getByRole('button', { name: /^Set stock/ })).toHaveCount(0);
                        await expect(row.getByTestId('listing-status-pending')).toBeVisible();

                        await saveScreenshot(storePage, 'b3-listings-pending');

                        await row.getByRole('button', { name: 'Approve' }).click();
                        // After approval the row leaves the Pending preset; turn off Pending to confirm Listed.
                        await expect(row).toBeHidden({ timeout: 10_000 });

                        await storePage.getByTestId('listings-pending-preset').click();
                        const approvedRow = storePage
                            .locator('tbody tr')
                            .filter({ hasText: 'B3 Listing Mug' });
                        await expect(approvedRow).toBeVisible({ timeout: 15_000 });
                        await expect(approvedRow.getByTestId('listing-status-listed')).toBeVisible();

                        // Pause and resume
                        await approvedRow.getByRole('button', { name: 'Pause' }).click();
                        await expect(approvedRow.getByTestId('listing-status-paused')).toBeVisible({
                            timeout: 10_000,
                        });
                        await approvedRow.getByRole('button', { name: 'Resume' }).click();
                        await expect(approvedRow.getByTestId('listing-status-listed')).toBeVisible({
                            timeout: 10_000,
                        });
                    },
                    { username: `${storeEmail}@test.com`, password: E2E_ADMIN_PASSWORD },
                );
            });

            await test.step('Visiting a Store first does not persist its hidden columns into All Stores', async () => {
                await withOwnSession(browser, async page => {
                    await startInAllStores(page);
                    await page.goto(`/listings?store=${storeId}`);
                    await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                        timeout: 15_000,
                    });
                    await expect(page.locator('thead th').filter({ hasText: /^Seller$/ })).toBeVisible();
                    await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toHaveCount(0);

                    await page.goto('/listings');
                    await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                        timeout: 15_000,
                    });
                    await expect(page.locator('thead th').filter({ hasText: /^Seller$/ })).toBeVisible();
                    await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toBeVisible();
                });
            });
        } finally {
            if (sellerProductId) {
                await fixtures.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                    id: sellerProductId,
                });
            }
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — the Store filter of the Listings page sets the Store which the list shows and approves in
    test('lets an administrator of all Stores filter the list by Store', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `listings-picked-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const defaultStoreId = await fixtures.defaultStoreId();
            const sellerId = await fixtures.createSeller(`Listings Picker Seller ${suffix}`);
            const variantName = `Listings Picker Mug ${suffix}`;
            const { variantId } = await fixtures.createProduct(variantName);
            for (const listingStoreId of [defaultStoreId, storeId]) {
                await fixtures.gql(
                    `mutation ($input: CreateListingInput!) { createListing(input: $input) { id } }`,
                    { input: { productVariantId: variantId, storeId: listingStoreId, sellerId } },
                );
            }

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/listings?store=${defaultStoreId}`);
                await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                const rows = page.locator('tbody tr').filter({ hasText: variantName });
                await expect(rows).toHaveCount(1, { timeout: 15_000 });
                await expect(storeFilterChip(page)).toContainText('default-store');
                await saveScreenshot(page, 'oss-2005-7b-listings-default-store');

                await changeStoreFilter(page, storeCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(rows).toHaveCount(1, { timeout: 15_000 });
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toHaveCount(0);

                // The approval runs in the Store of the filter, while the Dashboard stays on All Stores
                const approval = page.waitForRequest(
                    request =>
                        request.url().includes('/admin-api') &&
                        (request.postData() ?? '').includes('setListingStatus'),
                );
                await rows.getByRole('button', { name: 'Approve' }).click();
                expect((await approval).headers()['vendure-store']).toBe(storeId);
                await expect(rows.getByTestId('listing-status-listed')).toBeVisible({ timeout: 10_000 });
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-7b-listings-picked-store');

                await removeStoreFilter(page);
                await expect(page).not.toHaveURL(/[?&]store=/);
                await expect(rows).toHaveCount(2, { timeout: 15_000 });
                await expect(rows.getByTestId('listing-status-listed')).toHaveCount(1);
                await expect(rows.getByTestId('listing-status-pending')).toHaveCount(1);
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toBeVisible();
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — an administrator of two Stores, without a global role assignment, filters by
    // the Store in which the Dashboard does not work
    test('lets an administrator of two Stores filter by the other one', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `listings-two-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const defaultStoreId = await fixtures.defaultStoreId();
            const sellerId = await fixtures.createSeller(`Listings Two Seller ${suffix}`);
            const variantName = `Listings Two Mug ${suffix}`;
            const { variantId } = await fixtures.createProduct(variantName);
            for (const listingStoreId of [defaultStoreId, storeId]) {
                await fixtures.gql(
                    `mutation ($input: CreateListingInput!) { createListing(input: $input) { id } }`,
                    { input: { productVariantId: variantId, storeId: listingStoreId, sellerId } },
                );
            }
            const roleId = await fixtures.createRole({
                code: `listings-two-stores-${suffix}`,
                description: 'Listings in two Stores',
                permissions: ['ReadCatalog', 'ReadProduct', 'ApproveListing', 'UpdateListing', 'ReadSeller'],
            });
            const name = `listings-two-admin-${suffix}`;
            await fixtures.createAdministrator(name, [
                { roleId, scope: { kind: 'STORE', storeId: defaultStoreId } },
                { roleId, scope: { kind: 'STORE', storeId } },
            ]);
            const { page, close } = await fixtures.signIn(browser, `${name}@test.com`);
            try {
                await startInStore(page, defaultStoreId);
                await page.goto('/listings');
                await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                const rows = page.locator('tbody tr').filter({ hasText: variantName });
                await expect(rows).toHaveCount(1, { timeout: 15_000 });

                await openNewStoreFilter(page);
                await expect(page.getByRole('option', { name: storeCode, exact: true })).toBeVisible();
                // Without a global role assignment there is no "All Stores"
                await expect(page.getByRole('option', { name: 'All Stores', exact: true })).toHaveCount(0);
                await page.keyboard.press('Escape');
                await addStoreFilter(page, storeCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(rows).toHaveCount(1, { timeout: 15_000 });

                const approval = page.waitForRequest(
                    request =>
                        request.url().includes('/admin-api') &&
                        (request.postData() ?? '').includes('setListingStatus'),
                );
                await rows.getByRole('button', { name: 'Approve' }).click();
                expect((await approval).headers()['vendure-store']).toBe(storeId);
                await expect(rows.getByTestId('listing-status-listed')).toBeVisible({ timeout: 10_000 });
                await saveScreenshot(page, 'oss-2005-7b-listings-two-store-admin');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});
