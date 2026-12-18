import { expect, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { withOwnSession } from '../../utils/own-session.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures, startInStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

test.describe('Listings', () => {
    test.describe.configure({ mode: 'serial' });

    test('a Seller admin creates a Listing, a Store admin approves it, and it shows Approved', async ({
        browser,
        page,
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
                    permissions: ['ReadCatalog', 'ReadProduct', 'UpdateListing'],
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

                        await dialog.locator('#listing-store-id').fill(storeId);
                        await dialog.getByRole('button', { name: 'Create listing' }).click();
                        await expect(dialog).toBeHidden();

                        const row = sellerPage.locator('tbody tr').filter({ hasText: 'B3 Listing Mug' });
                        await expect(row).toBeVisible({ timeout: 15_000 });
                        await expect(row.getByTestId('listing-status-pending')).toBeVisible();

                        await saveScreenshot(sellerPage, 'b3-seller-my-listings');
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
                        await expect(row.getByTestId('listing-status-pending')).toBeVisible();

                        await saveScreenshot(storePage, 'b3-listings-pending');

                        await row.getByRole('button', { name: 'Approve' }).click();
                        // After approval the row leaves the Pending preset; turn off Pending to confirm Approved.
                        await expect(row).toBeHidden({ timeout: 10_000 });

                        await storePage.getByTestId('listings-pending-preset').click();
                        const approvedRow = storePage
                            .locator('tbody tr')
                            .filter({ hasText: 'B3 Listing Mug' });
                        await expect(approvedRow).toBeVisible({ timeout: 15_000 });
                        await expect(approvedRow.getByTestId('listing-status-approved')).toBeVisible();

                        // Pause and resume
                        await approvedRow.getByRole('button', { name: 'Pause' }).click();
                        await expect(approvedRow.getByTestId('listing-status-paused')).toBeVisible({
                            timeout: 10_000,
                        });
                        await approvedRow.getByRole('button', { name: 'Resume' }).click();
                        await expect(approvedRow.getByTestId('listing-status-approved')).toBeVisible({
                            timeout: 10_000,
                        });
                    },
                    { username: `${storeEmail}@test.com`, password: E2E_ADMIN_PASSWORD },
                );
            });

            await test.step('Visiting Seller or Store scope first does not persist hidden columns into Global scope', async () => {
                const setScope = async (
                    activeScope:
                        | { kind: 'GLOBAL' }
                        | { kind: 'STORE'; storeId: string }
                        | { kind: 'SELLER'; sellerId: string },
                ) => {
                    await page.evaluate(
                        ({ key, settingsKey, nextScope }) => {
                            localStorage.setItem(key, JSON.stringify(nextScope));
                            const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
                            localStorage.setItem(
                                settingsKey,
                                JSON.stringify({ ...settings, activeScope: nextScope }),
                            );
                        },
                        {
                            key: LS_KEY_ACTIVE_SCOPE,
                            settingsKey: LS_KEY_USER_SETTINGS,
                            nextScope: activeScope,
                        },
                    );
                };

                await page.goto('/');
                await setScope({ kind: 'SELLER', sellerId });
                await page.goto('/listings');
                await expect(page.getByRole('heading', { name: 'My listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                await expect(page.locator('thead th').filter({ hasText: /^Seller$/ })).toHaveCount(0);
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toBeVisible();

                await setScope({ kind: 'STORE', storeId });
                await page.goto('/listings');
                await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                await expect(page.locator('thead th').filter({ hasText: /^Seller$/ })).toBeVisible();
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toHaveCount(0);

                await setScope({ kind: 'GLOBAL' });
                await page.goto('/listings');
                await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                await expect(page.locator('thead th').filter({ hasText: /^Seller$/ })).toBeVisible();
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toBeVisible();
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

    // OSS-2005 — the Store picker of the Listings page sets the Store which the list shows and approves in
    test('lets an administrator of all Stores pick the Store of the list', async ({ browser }) => {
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
                await startInStore(page, defaultStoreId);
                await page.goto('/listings');
                await expect(page.getByRole('heading', { name: 'Listings', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                const rows = page.locator('tbody tr').filter({ hasText: variantName });
                await expect(rows).toHaveCount(1, { timeout: 15_000 });
                const picker = page.getByTestId('store-picker');
                await expect(picker).toBeVisible();
                await saveScreenshot(page, 'oss-2005-7b-listings-default-store');

                await picker.click();
                await page.getByPlaceholder('Search stores...').fill(storeCode);
                await page.getByRole('option', { name: storeCode, exact: true }).click();
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(picker).toContainText(storeCode);
                await expect(rows).toHaveCount(1, { timeout: 15_000 });
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toHaveCount(0);

                // The approval runs in the picked Store, while the Dashboard stays in its own
                const approval = page.waitForRequest(
                    request =>
                        request.url().includes('/admin-api') &&
                        (request.postData() ?? '').includes('setListingStatus'),
                );
                await rows.getByRole('button', { name: 'Approve' }).click();
                expect((await approval).headers()['vendure-store']).toBe(storeId);
                await expect(rows.getByTestId('listing-status-approved')).toBeVisible({ timeout: 10_000 });
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-7b-listings-picked-store');

                await picker.click();
                await page.getByRole('option', { name: 'All Stores', exact: true }).click();
                await expect(page).toHaveURL(/[?&]store=all\b/);
                await expect(rows).toHaveCount(2, { timeout: 15_000 });
                await expect(rows.getByTestId('listing-status-approved')).toHaveCount(1);
                await expect(rows.getByTestId('listing-status-pending')).toHaveCount(1);
                await expect(page.locator('thead th').filter({ hasText: /^Store$/ })).toBeVisible();
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — an administrator of two Stores, without a global role assignment, picks between them
    test('lets an administrator of two Stores pick between them', async ({ browser }) => {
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

                const picker = page.getByTestId('store-picker');
                await picker.click();
                // Without a global role assignment there is no "All Stores"
                await expect(page.getByRole('option', { name: 'All Stores', exact: true })).toHaveCount(0);
                await page.getByPlaceholder('Search stores...').fill(storeCode);
                await page.getByRole('option', { name: storeCode, exact: true }).click();
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(rows).toHaveCount(1, { timeout: 15_000 });

                const approval = page.waitForRequest(
                    request =>
                        request.url().includes('/admin-api') &&
                        (request.postData() ?? '').includes('setListingStatus'),
                );
                await rows.getByRole('button', { name: 'Approve' }).click();
                expect((await approval).headers()['vendure-store']).toBe(storeId);
                await expect(rows.getByTestId('listing-status-approved')).toBeVisible({ timeout: 10_000 });
                await saveScreenshot(page, 'oss-2005-7b-listings-two-store-admin');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});
