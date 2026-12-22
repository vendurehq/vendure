import { type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { chooseOption } from '../../utils/base-ui-popups.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, setDashboardScope, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// Promotions require ConfigurableOperationMultiSelectors for conditions and actions.
// We use the simplest built-in operations:
//   Condition: "minimum_order_amount" (has default args)
//   Action: "free_shipping" (zero args)

test.describe('Promotions CRUD', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/promotions',
            title: 'Promotions',
            newButtonLabel: 'New Promotion',
        });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: `/promotions/new?store=${DEFAULT_STORE_ID}`,
            pathPrefix: '/promotions/',
            newTitle: 'New promotion',
        });

    test('should display the promotions list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should navigate to create form', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickNewButton();
        await expect(page).toHaveURL(/\/promotions\/new/);
        await expect(page.getByRole('heading', { name: 'New promotion' })).toBeVisible();
    });

    test('should create a new promotion', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', 'E2E Test Promotion');

        // Add a condition — ConfigurableOperationMultiSelector (DropdownMenu)
        await page.getByRole('button', { name: 'Add condition' }).click();
        await page.getByRole('menuitem', { name: /order total is greater than/ }).click();

        // Add an action — ConfigurableOperationMultiSelector (DropdownMenu)
        await page.getByRole('button', { name: 'Add action' }).click();
        await page.getByRole('menuitem', { name: /Free shipping/ }).click();

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created promotion/);
        await dp.expectNavigatedToExisting();
    });

    test('should find the created promotion via search', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Promotion');
        await expect(lp.getRows().filter({ hasText: 'E2E Test Promotion' }).first()).toBeVisible();
    });

    test('should navigate to promotion detail page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Promotion');
        await lp.clickEntity('E2E Test Promotion');
        await expect(page).toHaveURL(/\/promotions\/[^/]+$/);
    });

    test('should edit a condition arg via the sentence chip popover', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Promotion');
        await lp.clickEntity('E2E Test Promotion');
        await expect(page).toHaveURL(/\/promotions\/[^/]+$/);

        const dp = detailPage(page);

        // The condition renders as a sentence with the amount and active
        // channel currency as a chip (default value 100 minor units → $1.00).
        const amountChip = page.getByRole('button', { name: 'amount' });
        await expect(amountChip).toHaveText('$1.00');

        // Edit the amount in the chip popover — changes apply live.
        // (MoneyInput does not forward the name attribute, so locate the
        // input via its labelled field wrapper.)
        await amountChip.click();
        await page
            .locator('[data-slot="field"]')
            .filter({ hasText: 'amount' })
            .getByRole('textbox')
            .fill('50');
        await page.keyboard.press('Escape');
        await expect(amountChip).toHaveText('$50.00');

        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated promotion/);

        // The edited value persists across a reload
        await page.reload();
        await expect(page.getByRole('button', { name: 'amount' })).toHaveText('$50.00');
    });

    test('should update the promotion', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Promotion');
        await lp.clickEntity('E2E Test Promotion');
        await expect(page).toHaveURL(/\/promotions\/[^/]+$/);

        const dp = detailPage(page);
        await dp.fillInput('Name', 'E2E Updated Promotion');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated promotion/);
    });

    test('should show updated promotion in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Promotion');
        await expect(lp.getRows().filter({ hasText: 'E2E Updated Promotion' }).first()).toBeVisible();
    });

    test('should bulk-delete the test promotion', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Promotion');
        await lp.expectOnlyRows('E2E Updated Promotion');

        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});

// v4 Stores redesign (B4): picking products in promotions across Global ("All Stores") and Seller scopes
test.describe('Promotion product picker across scopes', () => {
    test('picks a product variant in "All Stores" scope', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-promo-global-${stamp}`,
                [
                    'ReadPromotion',
                    'CreatePromotion',
                    'UpdatePromotion',
                    'ReadCatalog',
                    'ReadSettings',
                    'ReadStore',
                ],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/promotions/new');
                await setDashboardScope(page, { kind: 'GLOBAL' });
                await expect(page.getByRole('heading', { name: 'New promotion' })).toBeVisible({
                    timeout: 10_000,
                });

                await page.getByRole('button', { name: 'Add condition' }).click();
                await page
                    .getByRole('menuitem', { name: /Buy at least.*of the specified products/i })
                    .click();

                // The "Product variants" chip popover opens automatically; click "+ Select product variants"
                await page.getByRole('combobox', { name: 'Select product variants' }).click();
                const searchInput = page.getByPlaceholder('Search product variants...');
                await expect(searchInput).toBeVisible({ timeout: 10_000 });
                await searchInput.fill('Laptop');
                const option = page.getByRole('option', { name: /Laptop/i }).first();
                await expect(option).toBeVisible({ timeout: 10_000 });
                await option.click();
                await page.keyboard.press('Escape');
                await page.keyboard.press('Escape');

                await expect(page.getByRole('button', { name: 'Product variants' })).toContainText(/Laptop/i);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('picks a Seller-owned product variant in a Seller scope', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const sellerName = `E2E Promo Seller ${stamp}`;
        const productName = `E2E Seller Promo Product ${stamp}`;
        const variantName = `E2E Seller Promo Variant ${stamp}`;
        try {
            const sellerId = await fixtures.createSeller(sellerName);
            const { createProduct } = await fixtures.gql(
                `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
                {
                    input: {
                        translations: [
                            {
                                languageCode: 'en',
                                name: productName,
                                slug: `e2e-seller-promo-product-${stamp}`,
                                description: '',
                            },
                        ],
                    },
                },
                undefined,
                { 'vendure-seller': sellerId },
            );
            await fixtures.gql(
                `mutation ($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) { id }
                }`,
                {
                    input: [
                        {
                            productId: createProduct.id,
                            sku: `e2e-seller-promo-${stamp}`,
                            translations: [{ languageCode: 'en', name: variantName }],
                        },
                    ],
                },
                undefined,
                { 'vendure-seller': sellerId },
            );

            const email = await fixtures.createAdministratorWithRole(
                `e2e-promo-seller-${stamp}`,
                ['ReadPromotion', 'CreatePromotion', 'UpdatePromotion', 'ReadCatalog'],
                { kind: 'SELLER', sellerId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/promotions/new');
                await expect(page.getByRole('heading', { name: 'New promotion' })).toBeVisible({
                    timeout: 10_000,
                });

                await page.getByRole('button', { name: 'Add condition' }).click();
                await page
                    .getByRole('menuitem', { name: /Buy at least.*of the specified products/i })
                    .click();

                await page.getByRole('combobox', { name: 'Select product variants' }).click();
                const searchInput = page.getByPlaceholder('Search product variants...');
                await expect(searchInput).toBeVisible({ timeout: 10_000 });
                await searchInput.fill(variantName);
                const option = page.getByRole('option', { name: new RegExp(variantName) }).first();
                await expect(option).toBeVisible({ timeout: 10_000 });
                await option.click();
                await page.keyboard.press('Escape');
                await page.keyboard.press('Escape');

                await expect(page.getByRole('button', { name: 'Product variants' })).toContainText(
                    variantName,
                );
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2005 — a global administrator picks the owner of a new Promotion on its page, not in the sidebar
test.describe('The owner of a new Promotion', () => {
    test.describe.configure({ mode: 'serial' });

    const stamp = Date.now();
    const storeCode = `e2e-promo-owner-${stamp}`;
    const sellerName = `E2E Promo Owner Seller ${stamp}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let sellerId: string;
    const promotionIds: string[] = [];

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/promotions/new',
            pathPrefix: '/promotions/',
            newTitle: 'New promotion',
        });

    async function fillPromotion(page: Page, name: string) {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await dp.fillInput('Name', name);
        await page.getByRole('button', { name: 'Add condition' }).click();
        await page.getByRole('menuitem', { name: /order total is greater than/ }).click();
        await page.getByRole('button', { name: 'Add action' }).click();
        await page.getByRole('menuitem', { name: /Free shipping/ }).click();
        return dp;
    }

    /** The id in the URL of a detail page, without its search params. */
    const idOf = (page: Page) => new URL(page.url()).pathname.split('/').pop() as string;
    /** The `store` search param of a Store, which the router quotes when it looks numeric. */
    const storeSearch = (id: string) => new RegExp(`[?&]store=(%22)?${id}(%22)?(&|$)`);

    async function ownerOf(id: string) {
        const { promotion } = await fixtures.gql(
            `query ($id: ID!) { promotion(id: $id) { owner { kind storeId sellerId } } }`,
            { id },
        );
        return promotion.owner;
    }

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
        sellerId = await fixtures.createSeller(sellerName);
    });

    test.afterAll(async () => {
        if (promotionIds.length) {
            await fixtures.gql(`mutation ($ids: [ID!]!) { deletePromotions(ids: $ids) { result } }`, {
                ids: promotionIds,
            });
        }
        await fixtures.cleanUp();
    });

    // The page ends in the Store, which the suite deletes, so the test runs in a session of its own
    test('creates a Promotion in the Store picked', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const name = `E2E Store-owned promotion ${stamp}`;
            const dp = await fillPromotion(page, name);

            // With several Stores, Create waits for one
            await expect(page.getByTestId('new-entity-owner-note')).toHaveText(
                'Pick a Store to create this in.',
            );
            await expect(dp.createButton).toBeDisabled();
            await saveScreenshot(page, 'oss-2005-3a-promotion-owner-store-pending');

            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(page.getByTestId('role-owner-picked')).toHaveText(storeCode);
            await expect(page.getByTestId('new-entity-owner-note')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-3a-promotion-owner-store-picked');

            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created promotion/);
            await dp.expectNavigatedToExisting();
            const id = idOf(page);
            promotionIds.push(id);
            // The page reads the new Promotion in its own Store
            await expect(page).toHaveURL(storeSearch(storeId));
            await expect(page.getByRole('heading', { name })).toBeVisible();
            expect(await ownerOf(id)).toEqual({ kind: 'STORE', storeId, sellerId: null });
        });
    });

    test('creates a Seller-owned Promotion', async ({ page }) => {
        await startInAllStores(page);
        const dp = await fillPromotion(page, `E2E Seller-owned promotion ${stamp}`);

        await chooseOption(page.getByRole('combobox', { name: 'Owner' }), 'A Seller');
        await expect(page.getByTestId('new-entity-owner-note')).toHaveText(
            'Pick a Seller to create this for.',
        );
        await expect(dp.createButton).toBeDisabled();
        await saveScreenshot(page, 'oss-2005-3a-promotion-owner-seller-pending');

        await page.getByRole('combobox', { name: 'Select Sellers' }).click();
        await page.getByRole('option', { name: sellerName, exact: true }).click();
        await expect(page.getByTestId('role-owner-picked')).toHaveText(sellerName);

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created promotion/);
        await dp.expectNavigatedToExisting();
        const id = idOf(page);
        promotionIds.push(id);
        await expect(page).toHaveURL(/[?&]store=all\b/);
        expect(await ownerOf(id)).toEqual({ kind: 'SELLER', storeId: null, sellerId });
    });

    // OSS-2005 — "New" on a list filtered by one Store creates the record in that Store. The page
    // ends in the Store, which the suite deletes, so the test runs in a session of its own.
    test('defaults a new Promotion to the Store the list is filtered by', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const filters = [{ id: 'ownerFilter', value: [`store:${storeId}`] }];
            await page.goto(`/promotions?filters=${encodeURIComponent(JSON.stringify(filters))}`);
            await page.getByRole('link', { name: 'New Promotion' }).click();

            await expect(page).toHaveURL(storeSearch(storeId));
            await expect(page.getByRole('heading', { name: 'New promotion' })).toBeVisible();
            await expect(page.getByTestId('role-owner-picked')).toHaveText(storeCode);
            await expect(page.getByTestId('new-entity-owner-note')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-3b-promotion-owner-from-list-filter');
        });
    });

    test('offers no owner to an administrator of one Store', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-promo-owner-store-${stamp}`,
            ['ReadPromotion', 'CreatePromotion', 'UpdatePromotion', 'ReadCatalog', 'ReadSettings'],
            { kind: 'STORE', storeId },
        );
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            const dp = await fillPromotion(page, `E2E Store admin promotion ${stamp}`);
            await expect(page.getByTestId('role-owner-picker')).toHaveCount(0);
            await expect(dp.createButton).toBeEnabled();
            await saveScreenshot(page, 'oss-2005-3a-promotion-store-admin');
        } finally {
            await close();
        }
    });
});

// The market and sales_channel conditions pick Markets and Sales Channels by code
test.describe('Promotion limited to a Market', () => {
    test('picks a Market for the market condition', async ({ page }) => {
        const dp = new BaseDetailPage(page, {
            newPath: `/promotions/new?store=${DEFAULT_STORE_ID}`,
            pathPrefix: '/promotions/',
            newTitle: 'New promotion',
        });
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await page.getByRole('button', { name: 'Add condition' }).click();
        await page.getByRole('menuitem', { name: /Order is placed in a Market/ }).click();

        await page.getByRole('combobox', { name: 'Select markets' }).click();
        const search = page.getByRole('combobox', { name: 'Search markets...' });
        const marketCode = (
            await page
                .getByRole('dialog', { name: 'Search markets...' })
                .getByRole('option')
                .first()
                .innerText()
        ).trim();
        await search.press('ArrowDown');
        await search.press('Enter');
        await page.keyboard.press('Escape');

        await expect(page.locator('form').getByText(marketCode, { exact: true })).toBeVisible();
        await saveScreenshot(page, 'promotion-market-condition');
    });
});
