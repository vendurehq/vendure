import { expect, type Locator, type Page, test } from '@playwright/test';

import { DEFAULT_STORE_ID, DEFAULT_STORE_SALES_CHANNEL_TOKEN } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { closePopup } from '../../utils/base-ui-popups.js';
import { withOwnSession } from '../../utils/own-session.js';
import { serveSettingsStore } from '../../utils/saved-views.js';
import {
    ScopeFixtures,
    setDashboardScope,
    showOnlyDefaultStore,
    startInAllStores,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import {
    addStoreFilter,
    changeStoreFilter,
    removeStoreFilter,
    storeFilterChip,
} from '../../utils/store-filter.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

const USER_SETTINGS_KEY = 'vendure.dashboard.userSettings';

const productDetailConfig = {
    newPath: '/products/new',
    pathPrefix: '/products/',
    newTitle: 'New product',
};

/**
 * The row of a Store on the Availability card of the variant page. With many Stores
 * ({@link ScopeFixtures.hasManyStores}), the card shows only some of them and has a search.
 */
async function availabilityRow(page: Page, storeCode: string, manyStores: boolean) {
    const card = page.getByTestId('variant-stores-block');
    await expect(card).toBeVisible({ timeout: 15_000 });
    const search = card.getByTestId('store-listings-search');
    if (manyStores) {
        await search.fill(storeCode);
    } else {
        await expect(card.getByTestId(/^store-listing-row-/).first()).toBeVisible();
        await expect(search).toHaveCount(0);
    }
    return card.getByTestId(`store-listing-row-${storeCode}`);
}

/** Picks an action from the menu of a Store on the Availability card. */
async function chooseStoreAction(row: Locator, action: string) {
    await row.getByRole('button', { name: /^More actions for / }).click();
    await row.page().getByRole('menuitem', { name: action, exact: true }).click();
}

// #4478 — Product option groups & variant generation flow
test.describe('product variant generation', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;

    test('should create a product for variant testing', async ({ page }) => {
        const detail = new BaseDetailPage(page, productDetailConfig);
        await detail.gotoNew();
        await detail.expectNewPageLoaded();
        await detail.fillFields([{ label: 'Product name', value: 'E2E Variant Test Product' }]);
        // Wait for slug auto-generation
        await expect(detail.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
        await detail.clickCreate();
        await detail.expectSuccessToast(/created/i);
        await detail.expectNavigatedToExisting();

        // Extract the product ID from the URL
        const url = page.url();
        const match = url.match(/\/products\/([^/]+)$/);
        expect(match).not.toBeNull();
        productId = (match as RegExpMatchArray)[1];
    });

    // An option group is created with the Product's owner, so it can't be saved without it
    test('should not save an option group while the product owner could not be loaded', async ({ page }) => {
        await page.route('**/admin-api**', async route => {
            if ((route.request().postData() ?? '').includes('query ProductOwnerForOptionGroup(')) {
                await route.fulfill({ json: { errors: [{ message: 'Simulated owner failure' }] } });
                return;
            }
            await route.continue();
        });
        await page.goto(`/products/${productId}`);
        await page.getByRole('button', { name: /Product with options/i }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('tab', { name: 'Create new' }).click();
        await dialog.getByPlaceholder('e.g. Size').fill('Colour');
        const optionInput = dialog.getByPlaceholder('Enter value and press Enter');
        await optionInput.fill('Red');
        await optionInput.press('Enter');

        await expect(dialog.getByText('Simulated owner failure')).toBeVisible({ timeout: 20_000 });
        const save = dialog.getByRole('button', { name: 'Save option group' });
        await expect(save).toBeDisabled();

        // Once the owner loads, the option group can be saved
        await page.unroute('**/admin-api**');
        await dialog.getByRole('button', { name: 'Try again' }).click();
        await expect(save).toBeEnabled();
        await page.keyboard.press('Escape');
    });

    test('should add an option group to the product via the sidebar dialog', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('heading', { name: 'E2E Variant Test Product' })).toBeVisible({
            timeout: 10_000,
        });

        // The variant choice cards should be visible — click "Product with options"
        // to open the Add Option Group dialog
        await expect(page.getByRole('button', { name: /Product with options/i })).toBeVisible();
        await page.getByRole('button', { name: /Product with options/i }).click();

        // The dialog should open with "Assign existing" and "Create new" tabs
        await expect(page.getByRole('dialog')).toBeVisible();

        // Switch to the "Create new" tab
        await page.getByRole('tab', { name: 'Create new' }).click();

        // Fill in the option group name
        await page.getByPlaceholder('e.g. Size').fill('Size');

        // Add option values by typing and pressing Enter
        const optionInput = page.getByPlaceholder('Enter value and press Enter');
        await optionInput.fill('Small');
        await optionInput.press('Enter');
        await optionInput.fill('Medium');
        await optionInput.press('Enter');
        await optionInput.fill('Large');
        await optionInput.press('Enter');

        // Verify badges appeared for the option values
        await expect(
            page.getByRole('dialog').locator('[data-slot="chip"]', { hasText: 'Small' }),
        ).toBeVisible();
        await expect(
            page.getByRole('dialog').locator('[data-slot="chip"]', { hasText: 'Medium' }),
        ).toBeVisible();
        await expect(
            page.getByRole('dialog').locator('[data-slot="chip"]', { hasText: 'Large' }),
        ).toBeVisible();

        // Save the option group
        await page.getByRole('button', { name: 'Save option group' }).click();

        // Wait for success toast
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /created/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    test('should show the generate variants panel after adding an option group', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('heading', { name: 'E2E Variant Test Product' })).toBeVisible({
            timeout: 10_000,
        });

        // The "Product variants" block should now show the GenerateVariantsPanel
        // with rows for each option value (Small, Medium, Large)
        await expect(page.getByText('Product variants', { exact: true })).toBeVisible();
        await expect(page.locator('table').first()).toBeVisible();

        // Each variant row should have a SKU input
        const skuInputs = page.getByTestId('variant-sku-input');
        await expect(skuInputs).toHaveCount(3);
    });

    // #4608 — unchecked variant rows should not trigger validation errors
    test('should not validate unchecked variant rows', async ({ page }) => {
        // The stock of a new variant goes to a location of a Store, so All Stores has no stock field
        await page.goto(`/products/${productId}?store=${DEFAULT_STORE_ID}`);
        await expect(page.getByRole('heading', { name: 'E2E Variant Test Product' })).toBeVisible({
            timeout: 10_000,
        });

        const table = page.locator('table');
        const rows = table.locator('tbody tr');

        // Uncheck Large (row 2), leave Small (row 0) and Medium (row 1) checked
        await rows.nth(2).getByRole('checkbox').click();

        // Fill in only the checked rows (Small and Medium), leave Large empty
        const skuInputs = page.getByTestId('variant-sku-input');
        await skuInputs.nth(0).fill('EVTP-SM');
        await skuInputs.nth(1).fill('EVTP-MD');
        const stockInputs = page.getByTestId('variant-stock-input');
        await stockInputs.nth(0).fill('10');
        await stockInputs.nth(1).fill('10');

        // Button should say "Create 2 variants"
        await expect(page.getByRole('button', { name: /Create 2 variants/i })).toBeVisible();

        // Click Create — should NOT show validation errors on the unchecked Large row
        await page.getByRole('button', { name: /Create 2 variants/i }).click();

        // Wait for success toast — proves form submitted without validation blocking it
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /created/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // Verify no validation errors appeared on the unchecked row (role="alert" is the ARIA role for field errors)
        await expect(rows.nth(2).getByRole('alert')).toHaveCount(0);
    });

    test('should show only the created variants in the product variants table', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('heading', { name: 'E2E Variant Test Product' })).toBeVisible({
            timeout: 10_000,
        });

        // Only Small and Medium were created (Large was unchecked)
        const variantLink = page.getByRole('link', { name: /E2E Variant Test Product Small/i });
        await variantLink.scrollIntoViewIfNeeded();
        await expect(variantLink).toBeVisible({ timeout: 10_000 });
        await expect(page.getByRole('link', { name: /E2E Variant Test Product Medium/i })).toBeVisible();

        // Large should NOT exist as a variant
        await expect(page.getByRole('link', { name: /E2E Variant Test Product Large/i })).toHaveCount(0);

        // The "Manage variants" link should be visible
        const manageLink = page.getByRole('link', { name: /Manage variants/i });
        await manageLink.scrollIntoViewIfNeeded();
        await expect(manageLink).toBeVisible();
    });

    // Clean up the test product via the Admin API
    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// #4478 — Add and delete individual variants on the manage variants page
test.describe('manage product variants', () => {
    test.describe.configure({ mode: 'serial' });

    // Use "Laptop" from seed data — it already has option groups and variants
    let laptopId: string;
    let uniqueOptionId: string;
    let firstGroupId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        // Find the Laptop product and its option groups
        const result = await client.gql(`
            query {
                products(options: { filter: { name: { eq: "Laptop" } }, take: 1 }) {
                    items {
                        id
                        optionGroups {
                            id
                            code
                            options { id code name }
                        }
                    }
                }
            }
        `);
        laptopId = result.products.items[0].id;
        firstGroupId = result.products.items[0].optionGroups[0].id;

        // Create a unique option in the first group so we have a guaranteed non-duplicate combo
        const optionResult = await client.gql(
            `mutation ($input: CreateProductOptionInput!) {
                createProductOption(input: $input) { id code name }
            }`,
            {
                input: {
                    productOptionGroupId: firstGroupId,
                    code: 'e2e-unique-test',
                    translations: [{ languageCode: 'en', name: 'E2E Unique Test' }],
                },
            },
        );
        uniqueOptionId = optionResult.createProductOption.id;
        await page.close();
    });

    test('should display the manage variants page with existing variants', async ({ page }) => {
        await page.goto(`/products/${laptopId}/variants`);

        // Wait for the page to load
        await expect(page.getByRole('heading', { name: /Manage variants/i })).toBeVisible();

        // The option groups section should show the existing groups (scoped to main to avoid breadcrumb match)
        await expect(page.getByRole('main').getByText('Option Groups')).toBeVisible();

        // The variants table should show existing variants
        const table = page.locator('table');
        await expect(table).toBeVisible();
        const rows = table.locator('tbody tr');
        await expect(rows.first()).toBeVisible();
    });

    test('should delete a variant using the confirmation dialog', async ({ page }) => {
        await page.goto(`/products/${laptopId}/variants`);
        await expect(page.getByRole('heading', { name: /Manage variants/i })).toBeVisible();

        // Count initial variants
        const table = page.locator('table');
        await expect(table).toBeVisible();
        const initialRowCount = await table.locator('tbody tr').count();

        // Click the delete button (trash icon) on the last variant row
        const lastRow = table.locator('tbody tr').last();
        await lastRow.getByTestId('variant-delete-btn').click();

        // The confirmation dialog should appear (AlertDialog, not native window.confirm)
        const alertDialog = page.locator('[role="alertdialog"]');
        await expect(alertDialog).toBeVisible();
        await expect(alertDialog.getByRole('heading', { name: 'Delete variant' })).toBeVisible();
        await expect(alertDialog.getByText('The deletion applies to every Store.')).toBeVisible();

        // Confirm the deletion
        await alertDialog.getByRole('button', { name: 'Delete variant' }).click();

        // Wait for success toast
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /deleted/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // Verify one fewer row in the table
        await expect(table.locator('tbody tr')).toHaveCount(initialRowCount - 1);
    });

    test('should add a new variant via the Add variant dialog', async ({ page }) => {
        await page.goto(`/products/${laptopId}/variants`);
        await expect(page.getByRole('heading', { name: /Manage variants/i })).toBeVisible();

        const initialRowCount = await page.locator('table tbody tr').count();

        // Click "Add variant" button
        await page.getByRole('button', { name: 'Add variant' }).click();

        // The dialog should open and show its form once the product has reloaded
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('button', { name: 'Create variant' })).toBeVisible();

        // Select an option for each option group using the combobox selectors.
        // For the first group, select our unique option ("E2E Unique Test") created in beforeAll.
        // For the remaining groups, select the first available option.
        const comboboxes = dialog.getByRole('combobox');
        const comboboxCount = await comboboxes.count();

        for (let i = 0; i < comboboxCount; i++) {
            await comboboxes.nth(i).click();
            if (i === 0) {
                // Select our unique option that's guaranteed not to be a duplicate
                await page.getByRole('option', { name: 'E2E Unique Test' }).click();
            } else {
                await page.getByRole('option').first().click();
            }
        }

        // Fill in the SKU
        const skuInput = dialog
            .locator('[data-slot="field"]')
            .filter({
                has: page.locator('[data-slot="field-label"]').getByText('SKU', { exact: true }),
            })
            .getByRole('textbox');
        await skuInput.fill('E2E-LAPTOP-UNIQUE');

        // Submit the form
        await dialog.getByRole('button', { name: 'Create variant' }).click();

        // Wait for success toast
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /created/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // Verify the new variant appears in the table
        await expect(page.locator('table tbody tr')).toHaveCount(initialRowCount + 1);
    });

    // Clean up the unique test option
    test.afterAll(async ({ browser }) => {
        if (!uniqueOptionId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProductOption(id: $id) { result } }`, {
            id: uniqueOptionId,
        });
        await page.close();
    });
});

// #4703 / OSS-521 — a wrongly-added option group could not be removed from the
// product detail page (only "remove all" via the variant setup back button, or
// via the manage-variants page which is only linked once variants exist). The
// Product Options badge now has a per-group remove control.
test.describe('remove option group from product detail (#4703)', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;

    test('create a product and add an option group', async ({ page }) => {
        const detail = new BaseDetailPage(page, productDetailConfig);
        await detail.gotoNew();
        await detail.expectNewPageLoaded();
        await detail.fillFields([{ label: 'Product name', value: 'E2E Remove Option Group Product' }]);
        await expect(detail.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
        await detail.clickCreate();
        await detail.expectSuccessToast(/created/i);
        await detail.expectNavigatedToExisting();
        productId = (page.url().match(/\/products\/([^/]+)$/) as RegExpMatchArray)[1];

        // Add an option group via the "Product with options" dialog.
        await page.getByRole('button', { name: /Product with options/i }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.getByRole('tab', { name: 'Create new' }).click();
        await page.getByPlaceholder('e.g. Size').fill('Size');
        const optionInput = page.getByPlaceholder('Enter value and press Enter');
        await optionInput.fill('Small');
        await optionInput.press('Enter');
        await page.getByRole('button', { name: 'Save option group' }).click();
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /created option group/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    test('removes the option group via the badge remove control', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('heading', { name: 'E2E Remove Option Group Product' })).toBeVisible({
            timeout: 10_000,
        });

        // The Product Options block shows the "Size" group badge with a remove control.
        const removeButton = page.getByRole('button', { name: 'Remove option group' });
        await expect(removeButton).toBeVisible();
        await removeButton.click();

        // Confirm in the AlertDialog.
        const alertDialog = page.locator('[role="alertdialog"]');
        await expect(alertDialog.getByText('Remove option group')).toBeVisible();
        await alertDialog.getByRole('button', { name: 'Confirm' }).click();

        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /removed/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // The group is gone: no remove control remains and the variant-setup choice
        // (which only appears with zero option groups) is shown again.
        await expect(page.getByRole('button', { name: 'Remove option group' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: /Product with options/i })).toBeVisible();
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// #4703 / OSS-521 — when the option group is still in use by a variant, a normal
// remove returns ProductOptionInUseError; the badge must surface the force-remove
// confirmation and, on confirm, force the removal through. This exercises the
// riskier half of the feature that the happy-path test above does not.
test.describe('force-remove an in-use option group (#4703)', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Force Remove Product',
                            slug: 'e2e-force-remove-product',
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;

        const group = await client.gql(
            `mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) { id options { id } }
            }`,
            {
                input: {
                    code: 'e2e-force-size',
                    translations: [{ languageCode: 'en', name: 'Size' }],
                    options: [
                        { code: 'e2e-force-small', translations: [{ languageCode: 'en', name: 'Small' }] },
                    ],
                },
            },
        );
        const optionGroupId = group.createProductOptionGroup.id;
        const optionId = group.createProductOptionGroup.options[0].id;

        await client.gql(
            `mutation ($productId: ID!, $optionGroupId: ID!) {
                addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
            }`,
            { productId, optionGroupId },
        );

        // A variant that uses the option makes the group "in use", so a normal
        // remove returns ProductOptionInUseError and the force dialog is required.
        await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) { ... on ProductVariant { id } }
            }`,
            {
                input: [
                    {
                        productId,
                        sku: 'E2E-FORCE-SM',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        optionIds: [optionId],
                        translations: [{ languageCode: 'en', name: 'E2E Force Remove Product Small' }],
                    },
                ],
            },
        );
        await page.close();
    });

    test('surfaces the force dialog and forces removal through', async ({ page }) => {
        await page.goto(`/products/${productId}`);
        await expect(page.getByRole('heading', { name: 'E2E Force Remove Product' })).toBeVisible({
            timeout: 10_000,
        });

        // Trigger the normal remove — the group is in use, so the mutation returns
        // ProductOptionInUseError instead of removing.
        const removeButton = page.getByRole('button', { name: 'Remove option group' });
        await expect(removeButton).toBeVisible();
        await removeButton.click();
        await page
            .locator('[role="alertdialog"]')
            .filter({ hasText: 'Are you sure you want to remove this option group' })
            .getByRole('button', { name: 'Confirm' })
            .click();

        // The force-remove confirmation appears because the group is in use.
        const forceDialog = page
            .locator('[role="alertdialog"]')
            .filter({ hasText: 'Force remove option group' });
        await expect(forceDialog).toBeVisible({ timeout: 10_000 });
        await forceDialog.getByRole('button', { name: 'Force remove' }).click();

        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /removed/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });

        // The group is gone, so its remove control no longer renders.
        await expect(page.getByRole('button', { name: 'Remove option group' })).toHaveCount(0);
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// #5325 — a forced option group removal can leave two variants on the same combination.
// Each must still save when the edit does not touch its options.
test.describe('variants that share a combination after a forced option group removal', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let variantId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Shared Combination Product',
                            slug: 'e2e-shared-combination-product',
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;

        const createGroup = (code: string, name: string, options: Array<{ code: string; name: string }>) =>
            client.gql(
                `mutation ($input: CreateProductOptionGroupInput!) {
                    createProductOptionGroup(input: $input) { id options { id code } }
                }`,
                {
                    input: {
                        code,
                        translations: [{ languageCode: 'en', name }],
                        options: options.map(o => ({
                            code: o.code,
                            translations: [{ languageCode: 'en', name: o.name }],
                        })),
                    },
                },
            );
        const size = (
            await createGroup('e2e-shared-size', 'Shared Size', [
                { code: 'e2e-shared-small', name: 'Small' },
                { code: 'e2e-shared-medium', name: 'Medium' },
            ])
        ).createProductOptionGroup;
        const colour = (
            await createGroup('e2e-shared-colour', 'Shared Colour', [
                { code: 'e2e-shared-red', name: 'Red' },
                { code: 'e2e-shared-blue', name: 'Blue' },
            ])
        ).createProductOptionGroup;

        for (const group of [size, colour]) {
            await client.gql(
                `mutation ($productId: ID!, $optionGroupId: ID!) {
                    addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
                }`,
                { productId, optionGroupId: group.id },
            );
        }

        const variants = await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) { ... on ProductVariant { id } }
            }`,
            {
                input: colour.options.map((option: { id: string; code: string }) => ({
                    productId,
                    sku: `E2E-SHARED-${option.code}`,
                    prices: [{ currencyCode: 'USD', price: 1000 }],
                    optionIds: [
                        size.options.find((o: { code: string }) => o.code === 'e2e-shared-small').id,
                        option.id,
                    ],
                    translations: [{ languageCode: 'en', name: `E2E Shared ${option.code}` }],
                })),
            },
        );
        variantId = variants.createProductVariants[0].id;

        // Both variants now hold only "Small".
        await client.gql(
            `mutation ($productId: ID!, $optionGroupId: ID!) {
                removeOptionGroupFromProduct(productId: $productId, optionGroupId: $optionGroupId, force: true) {
                    ... on Product { id }
                }
            }`,
            { productId, optionGroupId: colour.id },
        );
        await page.close();
    });

    test('saves an edit that does not touch the options', async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);
        await expect(page.getByLabel('Shared Size', { exact: true })).toHaveValue('Small', {
            timeout: 10_000,
        });

        const skuInput = page
            .locator('[data-slot="field"]')
            .filter({ has: page.getByText('SKU', { exact: true }) })
            .getByRole('textbox');
        await skuInput.fill(`E2E-SHARED-${Date.now()}`);

        await expect(page.getByText(/already exists/i)).toHaveCount(0);
        await page.getByRole('button', { name: 'Update' }).click();
        await expect(page.getByText('Successfully updated product variant')).toBeVisible({ timeout: 15_000 });
    });

    test('retyping the held option in another case is not an edit', async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);
        const sizeInput = page.getByLabel('Shared Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        await sizeInput.fill('small');
        await page.keyboard.press('Escape');

        await expect(page.getByText(/already exists/i)).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled();
    });

    test('a failed option change is not sent with a later unrelated edit', async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);
        const sizeInput = page.getByLabel('Shared Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Fail the first update, which carries the move to "Medium".
        let failedOnce = false;
        await page.route('**/admin-api**', async route => {
            const isUpdate = (route.request().postData() ?? '').includes('mutation UpdateProductVariant(');
            if (isUpdate && !failedOnce) {
                failedOnce = true;
                await route.fulfill({ json: { errors: [{ message: 'Simulated failure' }] } });
                return;
            }
            await route.continue();
        });
        await sizeInput.fill('Medium');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Update' }).click();
        await expect.poll(() => failedOnce).toBe(true);

        // Back to the held option, then an edit that does not touch the options.
        await sizeInput.fill('Small');
        await page.keyboard.press('Escape');
        const skuInput = page
            .locator('[data-slot="field"]')
            .filter({ has: page.getByText('SKU', { exact: true }) })
            .getByRole('textbox');
        await skuInput.fill(`E2E-SHARED-${Date.now()}`);

        const updateRequest = page.waitForRequest(
            req =>
                req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateProductVariant('),
            { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Update' }).click();
        const input = (await updateRequest).postDataJSON()?.variables?.input;
        expect(input).not.toHaveProperty('optionIds');
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// Regression: each option group's label on the variant detail Options block is a link to
// the option group detail page (not a broken route, and no longer a separate pencil button).
test.describe('variant option group label link', () => {
    test('should navigate to option group detail when clicking the group label on variant page', async ({
        page,
    }) => {
        // Navigate to product variants list and click a Laptop variant (seed data, has options)
        await page.goto('/product-variants');
        await expect(page.getByRole('heading', { name: 'Product Variants' })).toBeVisible({
            timeout: 10_000,
        });

        // Click a variant that has options (Laptop variants have screen size + RAM)
        await page
            .locator('table')
            .getByRole('link', { name: /Laptop/ })
            .first()
            .click();
        await expect(page).toHaveURL(/\/product-variants\/[^/]+$/);

        // The Options block should be visible with the editable option comboboxes
        const optionsBlock = page.getByRole('main');
        await expect(optionsBlock.getByText('Options', { exact: true })).toBeVisible({
            timeout: 10_000,
        });

        // The option group label itself is the link to the option group detail
        await optionsBlock.locator('a[href*="/option-groups/"]').first().click();

        // Should navigate to the option group detail page
        await expect(page).toHaveURL(/\/option-groups\/[^/]+$/);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 });
    });
});

// The Product Variants list has a parent product column which links to the product detail page. It
// is hidden by default, because the name of a variant starts with the name of its product.
test.describe('product variants list parent product column', () => {
    test('shows a linked parent product column when the user turns it on', async ({ page }) => {
        await serveSettingsStore(page);
        await page.goto('/product-variants');
        await expect(page.getByRole('heading', { name: 'Product Variants' })).toBeVisible({
            timeout: 10_000,
        });
        const header = page.getByRole('columnheader', { name: 'Product', exact: true });
        await expect(page.getByRole('columnheader', { name: 'SKU' })).toBeVisible();
        await expect(header).toHaveCount(0);
        await page.getByTestId('dt-column-settings-trigger').click();
        await page.getByRole('menuitemcheckbox', { name: 'Product', exact: true }).click();
        await page.keyboard.press('Escape');
        await expect(header).toBeVisible();

        // The first row links to the parent product detail page (href distinguishes it
        // from the variant-name column, which links to /product-variants/...).
        const productLink = page.locator('table tbody tr').first().locator('a[href^="/products/"]').first();
        await expect(productLink).toBeVisible();
        expect(await productLink.getAttribute('href')).toMatch(/^\/products\/[^/]+$/);
    });
});

/**
 * How a focused link draws its focus ring, and how far each side of the ring reaches past the
 * area that ancestors clipping their overflow leave visible. Read while the link holds focus.
 */
function readFocusRing(link: Locator) {
    return link.evaluate(element => {
        const style = getComputedStyle(element);
        const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        // The link's own box. A child box in the flow, such as a label box that is taller than
        // the link's line, counts too: the ring goes around it. Boxes out of the flow (the
        // chevrons) and boxes with no size do not.
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const box = { left, top, right, bottom };
        for (const child of Array.from(element.children)) {
            const childStyle = getComputedStyle(child);
            if (childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
            const partBox = child.getBoundingClientRect();
            if (partBox.width === 0 || partBox.height === 0) continue;
            box.left = Math.min(box.left, partBox.left);
            box.top = Math.min(box.top, partBox.top);
            box.right = Math.max(box.right, partBox.right);
            box.bottom = Math.max(box.bottom, partBox.bottom);
        }
        // The area that ancestors clipping their overflow leave visible, per clipping axis.
        const clip = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const parentStyle = getComputedStyle(parent);
            const parentBox = parent.getBoundingClientRect();
            if (parentStyle.overflowX !== 'visible') {
                clip.left = Math.max(clip.left, parentBox.left + parseFloat(parentStyle.borderLeftWidth));
                clip.right = Math.min(clip.right, parentBox.right - parseFloat(parentStyle.borderRightWidth));
            }
            if (parentStyle.overflowY !== 'visible') {
                clip.top = Math.max(clip.top, parentBox.top + parseFloat(parentStyle.borderTopWidth));
                clip.bottom = Math.min(
                    clip.bottom,
                    parentBox.bottom - parseFloat(parentStyle.borderBottomWidth),
                );
            }
        }
        // Layout positions are whole multiples of 1/64px: round off floating-point noise only.
        const layoutUnits = (value: number) => Math.round(value * 64) / 64;
        return {
            focusVisible: element.matches(':focus-visible'),
            style: style.outlineStyle,
            width: parseFloat(style.outlineWidth),
            color: style.outlineColor,
            // How far each side of the ring reaches past the visible area.
            cut: {
                left: layoutUnits(clip.left - (box.left - extent)),
                top: layoutUnits(clip.top - (box.top - extent)),
                right: layoutUnits(box.right + extent - clip.right),
                bottom: layoutUnits(box.bottom + extent - clip.bottom),
            },
        };
    });
}

/** Checks that a focused link draws its whole focus ring: visible, and cut off on no side. */
function expectWholeFocusRing(ring: Awaited<ReturnType<typeof readFocusRing>>) {
    expect(ring.focusVisible).toBe(true);
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThan(0);
    // Not fully transparent: `transparent`, `rgba(…, 0)` or a `/ 0` alpha.
    expect(ring.color).not.toMatch(/^transparent$|^rgba\(.*,\s*0(\.0+)?\)$|\/\s*0(\.0+)?\)$/);
    for (const [side, overflow] of Object.entries(ring.cut)) {
        expect.soft(overflow, `focus ring cut off on the ${side}`).toBeLessThanOrEqual(0);
    }
}

// OSS-1993 — while a row is selected, the variant name link draws its focus ring around the
// name; the cell that cuts long names off used to cut the ring off too, leaving only one edge.
test.describe('product variants list selected row focus ring', () => {
    test('shows the whole focus ring on a variant name in a selected row', async ({ page }) => {
        await page.goto('/product-variants');
        await expect(page.getByRole('heading', { name: 'Product Variants' })).toBeVisible({
            timeout: 10_000,
        });

        // A seed Laptop variant row: its name links to the variant, its Product cell to "Laptop".
        const variantName = /^Laptop /;
        const row = page
            .getByRole('row')
            .filter({ has: page.getByRole('link', { name: variantName }) })
            .first();
        const link = row.getByRole('link', { name: variantName });
        await expect(link).toHaveAttribute('href', /\/product-variants\/[^/]+$/);
        const checkbox = row.getByRole('checkbox');

        await checkbox.focus();
        await page.keyboard.press('Space');
        await expect(checkbox).toBeChecked();
        await page.keyboard.press('Tab');
        await expect(link).toBeFocused();

        expectWholeFocusRing(await readFocusRing(link));
    });
});

// OSS-2019 — while a row is selected, a product name cut off to the Product column draws its
// focus ring around the visible name; the end of the ring fell outside the cell, past the cut.
test.describe('product variants list selected row cut product link focus ring', () => {
    // Longer than any seed product name, so the 10rem Product column cuts it off.
    const productName = 'E2E Product Link With A Name Far Too Long For Its Column';
    const variantName = 'E2E Cut Product Link Variant';
    let productId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        try {
            const client = new VendureAdminClient(page);
            await client.login();
            const product = await client.gql(
                `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
                {
                    input: {
                        translations: [
                            {
                                languageCode: 'en',
                                name: productName,
                                slug: 'e2e-product-link-name-too-long',
                                description: '',
                            },
                        ],
                    },
                },
            );
            productId = product.createProduct.id;
            await client.gql(
                `mutation ($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) { ... on ProductVariant { id } }
                }`,
                {
                    input: [
                        {
                            productId,
                            sku: 'E2E-CUT-PRODUCT-LINK',
                            prices: [{ currencyCode: 'USD', price: 1000 }],
                            optionIds: [],
                            translations: [{ languageCode: 'en', name: variantName }],
                        },
                    ],
                },
            );
        } finally {
            await page.close();
        }
    });

    test('shows the whole focus ring on a cut product name in a selected row', async ({ page }) => {
        // The Product column is hidden by default
        const columnVisibility = { product: true };
        await serveSettingsStore(page, {
            [USER_SETTINGS_KEY]: { tableSettings: { 'product-variant-list': { columnVisibility } } },
        });
        await page.goto('/product-variants');
        await expect(page.getByRole('heading', { name: 'Product Variants' })).toBeVisible({
            timeout: 10_000,
        });
        await page
            .getByRole('textbox', { name: /^Search(?: .+)?\.\.\.$/ })
            .first()
            .fill(variantName);

        // The variant name is the row's primary link; the Product cell links to the product.
        const variantLink = page.getByRole('link', { name: variantName, exact: true });
        const row = page.getByRole('row').filter({ has: variantLink });
        await expect(row).toHaveCount(1);
        await expect(variantLink).toHaveAttribute('href', /\/product-variants\/[^/]+$/);
        const productLink = row.getByRole('link', { name: productName, exact: true });
        await expect(productLink).toHaveAttribute('href', `/products/${productId}`);

        // The whole name is one text in the link, wider than the cell's content box: the cell cuts
        // it off. The link's cell is in the Product column.
        const readCut = () =>
            productLink.evaluate((element, name) => {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                let text: Node | null = walker.nextNode();
                while (text && text.textContent !== name) text = walker.nextNode();
                if (!text) throw new Error(`The product link has no single text node "${name}"`);
                const cell = element.closest<HTMLElement>('[data-slot="fit-to-column"]');
                if (!cell) throw new Error('The product link is not in a fit-to-column cell');
                const column = element.closest('td');
                if (!column) throw new Error('The product link is not in a table cell');
                const headers = Array.from(column.closest('table')?.querySelectorAll('thead th') ?? []);
                const range = document.createRange();
                range.selectNodeContents(text);
                const cellStyle = getComputedStyle(cell);
                return {
                    textWidth: range.getBoundingClientRect().width,
                    contentWidth:
                        cell.clientWidth -
                        parseFloat(cellStyle.paddingLeft) -
                        parseFloat(cellStyle.paddingRight),
                    column: headers[column.cellIndex]?.textContent?.trim(),
                };
            }, productName);
        const expectCut = async () => {
            const cut = await readCut();
            expect(cut.textWidth).toBeGreaterThan(cut.contentWidth);
            return cut;
        };
        await expectCut();

        const checkbox = row.getByRole('checkbox');
        await checkbox.focus();
        await page.keyboard.press('Space');
        await expect(checkbox).toBeChecked();
        await expectCut();
        await page.keyboard.press('Tab');
        await expect(variantLink).toBeFocused();
        // The SKU's copy chip sits between the name and the Product column.
        await page.keyboard.press('Tab');
        await expect(row.getByRole('button', { name: 'Copy E2E-CUT-PRODUCT-LINK' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(productLink).toBeFocused();

        expect((await expectCut()).column).toBe('Product');
        expectWholeFocusRing(await readFocusRing(productLink));
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        try {
            const client = new VendureAdminClient(page);
            await client.login();
            await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, {
                id: productId,
            });
        } finally {
            await page.close();
        }
    });
});

// product-variants-option-groups-ux PRD (Nigel review) — the new-variant breadcrumb has no
// parent entity yet, so it must fall back to the variants list rather than linking a broken
// /products/undefined.
test.describe('new variant breadcrumb', () => {
    test('falls back to the variants list, with no broken parent-product link', async ({ page }) => {
        await page.goto('/product-variants/new');
        await expect(page.getByRole('heading', { name: 'New product variant' })).toBeVisible({
            timeout: 10_000,
        });

        // The pre-fix breadcrumb linked the (undefined) parent product — assert no such
        // broken link exists anywhere on the page.
        await expect(page.locator('a[href*="/products/undefined"]')).toHaveCount(0);

        // The breadcrumb falls back to the variants list, in the section's page menu.
        await page
            .getByRole('navigation', { name: 'breadcrumb' })
            .getByRole('button', { name: /Product Variants/ })
            .click();
        await expect(
            page.getByRole('menuitemradio', { name: 'Product Variants', checked: true }),
        ).toHaveAttribute('href', /\/product-variants$/);
    });
});

// product-variants-option-groups-ux PRD — in-place option editing (reassign + inline
// create + duplicate-combination rejection) and stock settings inherited from the Store on
// the variant detail page.
test.describe('variant detail option & stock editing (PRD)', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let smallVariantId: string;
    let mediumVariantId: string;
    let secondLocationId: string;
    let storeThreshold: number;

    // Locates the field wrapper carrying a given (exact) label, so its control can be scoped.
    const fieldByLabel = (page: import('@playwright/test').Page, label: string) =>
        page.locator('[data-slot="field"]').filter({ has: page.getByText(label, { exact: true }) });

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const { stores } = await client.gql(
            `query { stores(options: { sort: { id: ASC }, take: 1 }) { items { outOfStockThreshold } } }`,
        );
        storeThreshold = stores.items[0].outOfStockThreshold;

        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Variant Options Product',
                            slug: 'e2e-variant-options-product',
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;

        const group = await client.gql(
            `mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) { id options { id name } }
            }`,
            {
                input: {
                    code: 'e2e-vo-size',
                    translations: [{ languageCode: 'en', name: 'Size' }],
                    options: [
                        { code: 'e2e-vo-small', translations: [{ languageCode: 'en', name: 'Small' }] },
                        { code: 'e2e-vo-medium', translations: [{ languageCode: 'en', name: 'Medium' }] },
                        { code: 'e2e-vo-large', translations: [{ languageCode: 'en', name: 'Large' }] },
                    ],
                },
            },
        );
        const optionGroupId = group.createProductOptionGroup.id;
        const optionByName: Record<string, string> = {};
        for (const option of group.createProductOptionGroup.options) {
            optionByName[option.name] = option.id;
        }

        await client.gql(
            `mutation ($productId: ID!, $optionGroupId: ID!) {
                addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
            }`,
            { productId, optionGroupId },
        );

        // The Product is global, so its stock is given per location: each variant gets a row in
        // the stock table
        const { stockLocations } = await client.gql(
            `query { stockLocations(options: { sort: { id: ASC }, take: 1 }) { items { id } } }`,
        );
        const stockLevels = [{ stockLocationId: stockLocations.items[0].id, stockOnHand: 0 }];
        const { createStockLocation } = await client.gql(
            `mutation ($input: CreateStockLocationInput!) { createStockLocation(input: $input) { id } }`,
            { input: { name: 'E2E Variant Options Depot' } },
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        secondLocationId = createStockLocation.id;
        const variants = await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) { id name }
            }`,
            {
                input: [
                    {
                        productId,
                        sku: 'E2E-VO-SM',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        stockLevels,
                        optionIds: [optionByName.Small],
                        // Distinct own threshold with Store inheritance ON, to prove the input
                        // shows the Store's value while the switch is on and the variant's own
                        // value reappears when it is off.
                        outOfStockThreshold: 7,
                        useStoreOutOfStockThreshold: true,
                        trackInventory: 'INHERIT',
                        translations: [{ languageCode: 'en', name: 'E2E Variant Options Product Small' }],
                    },
                    {
                        productId,
                        sku: 'E2E-VO-MD',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        stockLevels: [...stockLevels, { stockLocationId: secondLocationId, stockOnHand: 5 }],
                        optionIds: [optionByName.Medium],
                        translations: [{ languageCode: 'en', name: 'E2E Variant Options Product Medium' }],
                    },
                ],
            },
        );
        for (const variant of variants.createProductVariants) {
            if (variant.name.endsWith('Small')) smallVariantId = variant.id;
            if (variant.name.endsWith('Medium')) mediumVariantId = variant.id;
        }
        await page.close();
    });

    // product-variants-option-groups-ux PRD (user decision) — Enter pressed inside an option
    // combobox must NOT submit the page form; it only keeps the typed value locally. (Enter in
    // a plain field like SKU still saves — covered by the tests below.)
    test('pressing Enter in an option field does not submit the form', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Free text + Enter: the value is kept in the field and the form is not submitted.
        await sizeInput.click();
        await sizeInput.fill('ZZZ');
        await sizeInput.press('Enter');
        await expect(sizeInput).toHaveValue('ZZZ');
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: /updated/i })).toHaveCount(0);

        // Picking a suggestion with Enter (popup open) still works — and still no submit.
        await sizeInput.fill('La');
        await sizeInput.press('ArrowDown');
        await sizeInput.press('Enter');
        await expect(sizeInput).toHaveValue('Large');
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: /updated/i })).toHaveCount(0);

        // Definitive: a reload shows the original option — nothing was persisted.
        await page.reload();
        await expect(page.getByLabel('Size', { exact: true })).toHaveValue('Small', {
            timeout: 10_000,
        });
    });

    // product-variants-option-groups-ux PRD — reassigning to an option combination that a
    // sibling variant already uses is rejected client-side and blocks saving.
    test('rejects a duplicate option combination', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Reassign the "Small" variant to "Medium" — already used by the sibling variant.
        await sizeInput.fill('Medium');
        await page.keyboard.press('Escape');

        await expect(page.getByText(/already exists/i)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled();
    });

    // product-variants-option-groups-ux PRD (Codex review) — a real Enter keypress in a text
    // field triggers the native form submit, which must go through the same guards as the
    // Update button and must NOT persist a duplicate combination the button refuses.
    test('does not persist a duplicate combination when pressing Enter', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Set a duplicate combination (Medium is used by the sibling variant).
        await sizeInput.fill('Medium');
        await page.keyboard.press('Escape');
        await expect(page.getByText(/already exists/i)).toBeVisible();

        // Press Enter from a plain text field (SKU) — the guard must block the submit.
        const skuInput = fieldByLabel(page, 'SKU').getByRole('textbox');
        await skuInput.click();
        await skuInput.press('Enter');

        // No success toast, and a reload shows the option unchanged.
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: /updated/i })).toHaveCount(0);
        await page.reload();
        await expect(page.getByLabel('Size', { exact: true })).toHaveValue('Small', {
            timeout: 10_000,
        });
    });

    // product-variants-option-groups-ux PRD — reassigning to a free option persists.
    test('reassigns a variant option to a different existing option', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        await sizeInput.fill('Large');
        await page.keyboard.press('Escape');
        await expect(sizeInput).toHaveValue('Large');

        const updateButton = page.getByRole('button', { name: 'Update' });
        await expect(updateButton).toBeEnabled();
        await updateButton.click();
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    // product-variants-option-groups-ux PRD (Codex review) — a real Enter keypress persists a
    // valid change through the guarded save path.
    test('persists a valid change when pressing Enter', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        // The reassign test left this variant on "Large"; move it back to "Small" via Enter.
        await expect(sizeInput).toHaveValue('Large', { timeout: 10_000 });
        await sizeInput.fill('Small');
        await page.keyboard.press('Escape');
        await expect(sizeInput).toHaveValue('Small');

        // Press Enter from a plain text field (SKU) — the native submit must save.
        const skuInput = fieldByLabel(page, 'SKU').getByRole('textbox');
        await skuInput.click();
        await skuInput.press('Enter');

        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
        await page.reload();
        await expect(page.getByLabel('Size', { exact: true })).toHaveValue('Small', {
            timeout: 10_000,
        });
    });

    // product-variants-option-groups-ux PRD — creating a new option inline assigns it to
    // the variant and can be saved.
    test('creates a new option inline and assigns it', async ({ page }) => {
        await page.goto(`/product-variants/${mediumVariantId}`);
        const sizeInput = page.getByLabel('Size', { exact: true });
        await expect(sizeInput).toHaveValue('Medium', { timeout: 10_000 });

        // Type a value that matches no existing option — it is created on save. No
        // suggestions open for an unmatched value, so there is no popup to dismiss.
        await sizeInput.fill('XXL');
        await expect(sizeInput).toHaveValue('XXL');

        const updateButton = page.getByRole('button', { name: 'Update' });
        await expect(updateButton).toBeEnabled();
        await updateButton.click();
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    // product-variants-option-groups-ux PRD, #2908 — the track-inventory select shows the value
    // resolved from the Store in the closed trigger, not just the bare "Inherit" text.
    test('shows the resolved Store value in the track-inventory select', async ({ page }) => {
        await page.goto(`/product-variants/${mediumVariantId}`);
        const trackField = fieldByLabel(page, 'Track inventory');
        await expect(trackField).toContainText(/Inherit from Store \((Track|Do not track)\)/, {
            timeout: 10_000,
        });
    });

    // #2908, OSS-1610 — each stock location is a row of the stock table, with its own tracking
    // setting that inherits the variant's
    test('shows a per-location track-inventory select inheriting from the variant', async ({ page }) => {
        await page.goto(`/product-variants/${mediumVariantId}`);
        const locationTracking = page.getByRole('combobox', { name: /^Tracking at / });
        await expect(locationTracking).toHaveCount(2, { timeout: 10_000 });
        await expect(locationTracking.first()).toContainText(/Inherit from variant \((Track|Do not track)\)/);

        // With one location, the setting of the variant is the only one
        await page.goto(`/product-variants/${smallVariantId}`);
        await expect(page.getByRole('spinbutton', { name: /^On hand at / })).toHaveCount(1);
        await expect(locationTracking).toHaveCount(0);
    });

    // OSS-1609 — the threshold is one field: "Store default (<value>)" or "Custom", and "Custom"
    // shows the variant's own stored value beside the select.
    test('threshold select shows the Store value, and the own value when custom', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);

        const thresholdSelect = fieldByLabel(page, 'Out-of-stock threshold').getByRole('combobox');
        const customInput = page.getByRole('spinbutton', { name: 'Custom out-of-stock threshold' });

        await expect(thresholdSelect).toContainText(`Store default (${storeThreshold})`, {
            timeout: 10_000,
        });
        await expect(customInput).toHaveCount(0);

        await thresholdSelect.click();
        await page.getByRole('option', { name: 'Custom' }).click();
        await expect(customInput).toHaveValue('7');
    });

    // OSS-1610 — saleable is on hand minus allocated minus the threshold that applies
    test('shows the saleable stock of each location', async ({ page }) => {
        await page.goto(`/product-variants/${mediumVariantId}`);
        const onHand = page.getByRole('spinbutton', { name: /^On hand at / }).first();
        await onHand.fill('20');
        const row = page.getByRole('row').filter({ has: onHand });
        await expect(row.getByRole('cell').nth(3)).toHaveText(String(20 - storeThreshold));
    });

    // OSS-1609, OSS-1610 — a custom threshold and an edited stock level are saved and come back
    test('saves a custom threshold and a stock level', async ({ page }) => {
        await page.goto(`/product-variants/${smallVariantId}`);
        const thresholdSelect = fieldByLabel(page, 'Out-of-stock threshold').getByRole('combobox');
        await expect(thresholdSelect).toContainText('Store default', { timeout: 10_000 });
        await thresholdSelect.click();
        await page.getByRole('option', { name: 'Custom' }).click();
        await page.getByRole('spinbutton', { name: 'Custom out-of-stock threshold' }).fill('3');
        await page
            .getByRole('spinbutton', { name: /^On hand at / })
            .first()
            .fill('12');

        await page.getByRole('button', { name: 'Update' }).click();
        await expect(page.getByText('Successfully updated product variant')).toBeVisible();

        await page.reload();
        await expect(thresholdSelect).toContainText('Custom', { timeout: 10_000 });
        await expect(page.getByRole('spinbutton', { name: 'Custom out-of-stock threshold' })).toHaveValue(
            '3',
        );
        await expect(page.getByRole('spinbutton', { name: /^On hand at / }).first()).toHaveValue('12');
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await client.gql(`mutation ($id: ID!) { deleteStockLocation(input: { id: $id }) { result } }`, {
            id: secondLocationId,
        });
        await page.close();
    });
});

// product-variants-option-groups-ux PRD (Codex review) — a variant on a product with no
// option groups must not render a broken Options block and must still save.
test.describe('variant with no option groups', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let variantId: string;

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E No Option Groups Product',
                            slug: 'e2e-no-option-groups-product',
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;
        const variants = await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) { id }
            }`,
            {
                input: [
                    {
                        productId,
                        sku: 'E2E-NOG-1',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        optionIds: [],
                        translations: [{ languageCode: 'en', name: 'E2E No Option Groups Variant' }],
                    },
                ],
            },
        );
        variantId = variants.createProductVariants[0].id;
        await page.close();
    });

    test('does not render an Options block and can still be saved', async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);
        await expect(page.getByRole('heading', { name: 'E2E No Option Groups Variant' })).toBeVisible({
            timeout: 10_000,
        });

        // No Options block renders for a variant without option groups.
        await expect(page.getByRole('main').getByText('Options', { exact: true })).toHaveCount(0);

        // A simple field change still saves — the empty options state must not block it.
        const skuInput = page
            .locator('[data-slot="field"]')
            .filter({ has: page.getByText('SKU', { exact: true }) })
            .getByRole('textbox');
        await skuInput.fill('E2E-NOG-1-EDITED');
        await page.getByRole('button', { name: 'Update' }).click();
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// OSS-567 — the form engine must submit only the fields the user actually
// changed, so an untouched field's stale page-load value cannot silently
// overwrite a concurrent edit by another admin or the API.
test.describe('variant update sends only changed fields (OSS-567)', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let variantId: string;

    // Create a dedicated product + variant instead of editing a seed variant: this test renames
    // and saves, and mutating shared seed data (a "Laptop" variant) pollutes other specs. Seed the
    // variant with a non-empty `facetValueIds` so the assertion below proves the unchanged non-empty
    // replace-array is *omitted* (not merely that an empty one is).
    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        const { facetValues } = await client.gql(
            `query { facetValues(options: { take: 1 }) { items { id } } }`,
        );
        const facetValueId = facetValues.items[0].id as string;
        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'OSS567 Variant Product',
                            slug: `oss567-variant-product-${Date.now()}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;
        const variants = await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
            {
                input: [
                    {
                        productId,
                        sku: `OSS567-SEED-${Date.now()}`,
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        optionIds: [],
                        facetValueIds: [facetValueId],
                        translations: [{ languageCode: 'en', name: 'OSS567 Variant' }],
                    },
                ],
            },
        );
        variantId = variants.createProductVariants[0].id;
        await page.close();
    });

    test('editing only the SKU submits just id + sku', async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);

        // Locate the SKU field on the detail form and change only that.
        const skuField = page
            .getByRole('main')
            .locator('[data-slot="field"]')
            .filter({
                has: page.locator('[data-slot="field-label"]').getByText('SKU', { exact: true }),
            })
            .getByRole('textbox');
        await expect(skuField).toBeVisible({ timeout: 10_000 });
        const newSku = `OSS567-${Date.now()}`;
        await skuField.fill(newSku);

        // Capture the update mutation payload. `mutation UpdateProductVariant(` (with the
        // paren) avoids matching the plural `UpdateProductVariants` mutation.
        const updateRequest = page.waitForRequest(
            req =>
                req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateProductVariant('),
            { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Update' }).click();
        const request = await updateRequest;
        const input = request.postDataJSON()?.variables?.input;

        // Only the non-nullable id and the changed sku should be present — every other
        // replace-semantics field (facetValueIds, assetIds, translations, price, …) is omitted.
        // The exhaustive key assertion below already proves each of those is absent.
        expect(input).toBeTruthy();
        expect(Object.keys(input).sort()).toEqual(['id', 'sku']);
        expect(input.sku).toBe(newSku);

        // Confirm the save succeeded.
        await expect(
            page
                .locator('[data-sonner-toast]')
                .filter({ hasText: /updated/i })
                .first(),
        ).toBeVisible({ timeout: 10_000 });
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// An option group may hold two options with the same display name and different
// codes. The suggestion list keys its rows on the display name, so it cannot tell those two
// rows apart. Picking one must never move the variant onto the other option's id, which the
// duplicate-combination guard would not see because the displayed text does not change.
test.describe('two options in a group share a display name', () => {
    test.describe.configure({ mode: 'serial' });

    let productId: string;
    let variantOnSecondOptionId: string;

    // Reads the option codes actually stored against a variant, so an assertion cannot be
    // satisfied by the page merely displaying the right name.
    async function storedOptionCodes(page: import('@playwright/test').Page, variantId: string) {
        const client = new VendureAdminClient(page);
        await client.login();
        const data = await client.gql(`query ($id: ID!) { productVariant(id: $id) { options { code } } }`, {
            id: variantId,
        });
        return (data.productVariant.options as Array<{ code: string }>).map(option => option.code).sort();
    }

    test.beforeAll(async ({ browser }) => {
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();

        const product = await client.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: 'E2E Duplicate Option Name Product',
                            slug: 'e2e-duplicate-option-name-product',
                            description: '',
                        },
                    ],
                },
            },
        );
        productId = product.createProduct.id;

        const group = await client.gql(
            `mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) { id options { id code } }
            }`,
            {
                input: {
                    code: 'e2e-dupname-size',
                    translations: [{ languageCode: 'en', name: 'Collision Size' }],
                    options: [
                        { code: 'e2e-dupname-a', translations: [{ languageCode: 'en', name: 'Small' }] },
                        { code: 'e2e-dupname-b', translations: [{ languageCode: 'en', name: 'Small' }] },
                    ],
                },
            },
        );
        const optionIdByCode: Record<string, string> = {};
        for (const option of group.createProductOptionGroup.options) {
            optionIdByCode[option.code] = option.id;
        }

        // A second group, so a test can edit one group while the ambiguous one stays untouched.
        const colourGroup = await client.gql(
            `mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) { id options { id code } }
            }`,
            {
                input: {
                    code: 'e2e-dupname-colour',
                    translations: [{ languageCode: 'en', name: 'Collision Colour' }],
                    options: [
                        { code: 'e2e-dupname-red', translations: [{ languageCode: 'en', name: 'Red' }] },
                        { code: 'e2e-dupname-blue', translations: [{ languageCode: 'en', name: 'Blue' }] },
                    ],
                },
            },
        );
        for (const option of colourGroup.createProductOptionGroup.options) {
            optionIdByCode[option.code] = option.id;
        }

        for (const optionGroupId of [
            group.createProductOptionGroup.id,
            colourGroup.createProductOptionGroup.id,
        ]) {
            await client.gql(
                `mutation ($productId: ID!, $optionGroupId: ID!) {
                    addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) { id }
                }`,
                { productId, optionGroupId },
            );
        }

        const variants = await client.gql(
            `mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) { id sku }
            }`,
            {
                input: [
                    {
                        productId,
                        sku: 'E2E-DUPNAME-A',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        optionIds: [optionIdByCode['e2e-dupname-a'], optionIdByCode['e2e-dupname-red']],
                        translations: [{ languageCode: 'en', name: 'E2E Duplicate Option Name A' }],
                    },
                    {
                        productId,
                        sku: 'E2E-DUPNAME-B',
                        prices: [{ currencyCode: 'USD', price: 1000 }],
                        optionIds: [optionIdByCode['e2e-dupname-b'], optionIdByCode['e2e-dupname-red']],
                        translations: [{ languageCode: 'en', name: 'E2E Duplicate Option Name B' }],
                    },
                ],
            },
        );
        variantOnSecondOptionId = variants.createProductVariants.find(
            (variant: { sku: string }) => variant.sku === 'E2E-DUPNAME-B',
        ).id;
        await page.close();
    });

    test('picking the identically named row leaves the variant on its own option', async ({ page }) => {
        await page.goto(`/product-variants/${variantOnSecondOptionId}`);
        const sizeInput = page.getByLabel('Collision Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Open the suggestions and pick the first row, which is the option this variant does
        // not hold. Both rows read "Small".
        await sizeInput.click();
        const suggestions = page.locator('[data-slot="combobox-item"]');
        await expect(suggestions).toHaveCount(2);
        await suggestions.first().click();

        // Nothing the admin can see has changed, so there must be nothing to save.
        await expect(sizeInput).toHaveValue('Small');
        await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled();
    });

    test('editing another group keeps the ambiguous group on its stored option', async ({ page }) => {
        await page.goto(`/product-variants/${variantOnSecondOptionId}`);
        const sizeInput = page.getByLabel('Collision Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        // Change only Colour. Size still reads "Small", which two options in its group share.
        const colourInput = page.getByLabel('Collision Colour', { exact: true });
        await colourInput.fill('Blue');
        await page.getByRole('option', { name: 'Blue' }).click();
        await page.getByRole('button', { name: 'Update' }).click();
        await expect(page.getByText('Successfully updated product variant')).toBeVisible({ timeout: 15_000 });

        expect(await storedOptionCodes(page, variantOnSecondOptionId)).toEqual([
            'e2e-dupname-b',
            'e2e-dupname-blue',
        ]);
    });

    test('editing only the SKU submits no option ids', async ({ page }) => {
        await page.goto(`/product-variants/${variantOnSecondOptionId}`);
        const sizeInput = page.getByLabel('Collision Size', { exact: true });
        await expect(sizeInput).toHaveValue('Small', { timeout: 10_000 });

        const skuInput = page
            .locator('[data-slot="field"]')
            .filter({ has: page.getByText('SKU', { exact: true }) })
            .getByRole('textbox');
        const newSku = `E2E-DUPNAME-B-${Date.now()}`;
        await skuInput.fill(newSku);

        const updateRequest = page.waitForRequest(
            req =>
                req.method() === 'POST' && (req.postData() ?? '').includes('mutation UpdateProductVariant('),
            { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Update' }).click();
        const input = (await updateRequest).postDataJSON()?.variables?.input;

        expect(Object.keys(input).sort()).toEqual(['id', 'sku']);
        expect(await storedOptionCodes(page, variantOnSecondOptionId)).toEqual([
            'e2e-dupname-b',
            'e2e-dupname-blue',
        ]);
    });

    test.afterAll(async ({ browser }) => {
        if (!productId) return;
        const page = await browser.newPage();
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: productId });
        await page.close();
    });
});

// v4 Stores redesign: the Variant "Stores" block replaces the Channel availability
test.describe('Availability card on the product variant detail page', () => {
    test('lists Stores and supports list, pause, resume and unlist for a variant', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-variant-stores-${stamp}`;
        const name = `E2E Variant Stores Block ${stamp}`;
        try {
            await fixtures.createStore(storeCode);
            const { variantId } = await fixtures.createProduct(name);
            const email = await fixtures.createAdministratorWithRole(
                `e2e-variant-stores-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto(`/product-variants/${variantId}`);
                await setDashboardScope(page, { kind: 'GLOBAL' });
                const manyStores = await fixtures.hasManyStores(variantId);
                const row = await availabilityRow(page, storeCode, manyStores.all);
                await expect(row).toHaveAttribute('data-status', 'NOT_LISTED');
                await expect(row).toContainText('Not listed');

                await chooseStoreAction(row, 'List');
                await expect(row).toHaveAttribute('data-status', 'LISTED');
                await expect(row).toContainText('1 Market');

                await chooseStoreAction(row, 'Pause');
                await expect(row).toHaveAttribute('data-status', 'PAUSED');
                await expect(row).toContainText('Paused');

                await chooseStoreAction(row, 'Resume');
                await expect(row).toHaveAttribute('data-status', 'LISTED');

                await chooseStoreAction(row, 'Unlist');
                await expect(row).toHaveAttribute('data-status', 'NOT_LISTED');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// v4 Stores redesign: the purchasable status exists per Store, the base prices for all of them
test.describe('purchasable status of variants', () => {
    test('shows why a Store cannot sell a variant, and its base price in the global scope', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const name = `E2E Out Of Stock ${stamp}`;
        try {
            const { variantId } = await fixtures.createProduct(name, {
                stockOnHand: 0,
                trackInventory: true,
            });
            const email = await fixtures.createAdministratorWithRole(
                `e2e-purchasable-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                const lp = new BaseListPage(page, {
                    path: '/product-variants',
                    title: 'Product Variants',
                    newButtonLabel: 'New',
                });
                await setDashboardScope(page, { kind: 'GLOBAL' });
                // The purchasable status is per Store, so it is shown in the default Store
                await page.goto(`/product-variants?store=${await fixtures.defaultStoreId()}`);
                await lp.expectLoaded();
                await lp.search(name);
                const row = lp.getRows().filter({ hasText: name });
                await expect(row.getByTestId('purchasable-status')).toHaveAttribute(
                    'data-reason',
                    'OUT_OF_STOCK',
                );
                await expect(row).toContainText('Out of stock');
                await saveScreenshot(page, 'b2a-variant-list-purchasable-column');

                // The variant page shows the status of every Store and Market (OSS-2004)
                await page.goto(`/product-variants/${variantId}`);
                const manyStores = await fixtures.hasManyStores(variantId);
                const storeRow = await availabilityRow(page, 'default-store', manyStores.all);
                await expect(storeRow).toContainText('Out of stock');
                await chooseStoreAction(storeRow, 'Show buyer preview');
                const status = page.getByTestId(/^availability-row-default-store-/).first();
                await expect(status).toHaveAttribute('data-outcome', 'OUT_OF_STOCK');
                await expect(status).toContainText(
                    'The variant tracks its inventory and has no saleable stock.',
                );
                await saveScreenshot(page, 'b2a-variant-purchasable');

                await lp.goto();
                await lp.expectLoaded();
                await lp.search(name);
                await expect(row).toContainText('$10.00');
                await expect(row.getByTestId('purchasable-status')).toHaveCount(0);
                await expect(row.getByTestId('pick-a-store-prompt')).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('shows PRICE_MISSING in a second Market with no price in that currency', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-price-missing-${stamp}`;
        const marketCode = `eur-${stamp}`;
        const name = `E2E Missing Price ${stamp}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            await fixtures.createMarket(storeCode, marketCode, 'EUR');
            const { variantId } = await fixtures.createProduct(name, {
                salesChannelToken: storeCode,
                stockOnHand: 10,
                trackInventory: true,
            });
            const email = await fixtures.createAdministratorWithRole(
                `e2e-price-missing-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'STORE', storeId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto(`/product-variants/${variantId}`);
                await setDashboardScope(page, { kind: 'STORE', storeId, marketCode });
                await page.getByRole('tab', { name: 'Buyer preview' }).click();
                const status = page
                    .getByTestId('variant-availability')
                    .getByTestId(`availability-row-${storeCode}-${marketCode}`);
                await expect(status).toHaveAttribute('data-outcome', 'PRICE_MISSING');
                await expect(status).toContainText('Price missing');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2004 — the variant page says why the variant cannot sell in each Market, and links to the fix
    test('explains why a variant cannot sell in each Market and returns from the fix', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-availability-${stamp}`;
        const name = `E2E Availability ${stamp}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            const eurId = await fixtures.createMarket(storeCode, `eur-${stamp}`, 'EUR');
            const chfId = await fixtures.createMarket(storeCode, `chf-${stamp}`, 'CHF');
            const { variantId } = await fixtures.createProduct(name, {
                salesChannelToken: storeCode,
                stockOnHand: 10,
                trackInventory: true,
            });
            await fixtures.gql(
                `mutation ($input: MarketAssortmentInput!) { addToMarketAssortment(input: $input) { id } }`,
                { input: { marketId: chfId, productVariantIds: [variantId] } },
                storeCode,
            );
            // A Market that no sales channel of the Store sells into
            const { store } = await fixtures.gql(
                `query ($id: ID!) { store(id: $id) { defaultMarket { id } defaultSalesChannel { id } } }`,
                { id: storeId },
                storeCode,
            );
            await fixtures.createMarket(storeCode, `gbp-${stamp}`, 'GBP');
            await fixtures.gql(
                `mutation ($input: UpdateSalesChannelInput!) { updateSalesChannel(input: $input) { id } }`,
                {
                    input: {
                        id: store.defaultSalesChannel.id,
                        defaultMarketId: store.defaultMarket.id,
                        allowedMarketIds: [store.defaultMarket.id, eurId, chfId],
                    },
                },
                storeCode,
            );
            const email = await fixtures.createAdministratorWithRole(
                `e2e-availability-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'STORE', storeId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto(`/product-variants/${variantId}`);
                await setDashboardScope(page, { kind: 'STORE', storeId });
                await page.getByRole('tab', { name: 'Buyer preview' }).click();
                const preview = page.getByTestId('variant-availability');
                const row = (marketCode: string) =>
                    preview.getByTestId(`availability-row-${storeCode}-${marketCode}`);
                // The router writes an id that reads as a number in JSON quotes: `?variantId=%2212%22`
                const returnTo = `\\?variantId=(%22)?${variantId}(%22)?$`;

                await expect(row(storeCode)).toHaveAttribute('data-outcome', 'purchasable');

                await expect(row(`eur-${stamp}`)).toHaveAttribute('data-outcome', 'PRICE_MISSING');
                await expect(row(`eur-${stamp}`)).toContainText(
                    'The variant has a price in this Store, but not in the currency of this Market.',
                );
                await expect(
                    row(`eur-${stamp}`).getByRole('link', { name: 'Add a price in EUR', exact: true }),
                ).toHaveAttribute('href', new RegExp(`/product-variants/${variantId}#variant-prices$`));

                await expect(row(`gbp-${stamp}`)).toHaveAttribute('data-outcome', 'no-sales-channel');
                await expect(
                    row(`gbp-${stamp}`).getByRole('link', { name: 'Open the Store' }),
                ).toHaveAttribute('href', new RegExp(`/stores/${storeId}${returnTo}`));

                await expect(row(`chf-${stamp}`)).toHaveAttribute('data-outcome', 'NOT_IN_MARKET');

                // The Availability card of the only Store names the Market without a price. A Market
                // that leaves the variant out is a choice, as long as another one sells it.
                const card = page.getByTestId('variant-stores-block');
                await expect(card.getByTestId(/^availability-row-/)).toHaveCount(1);
                await expect(card.getByTestId(`availability-row-${storeCode}-eur-${stamp}`)).toContainText(
                    'Price missing',
                );
                await saveScreenshot(page, 'oss-2004-variant-availability');
                await row(`chf-${stamp}`).getByRole('link', { name: 'Open the Market' }).click();
                await expect(page).toHaveURL(new RegExp(`/markets/${chfId}${returnTo}`));
                await page.getByRole('link', { name: 'Return to variant' }).first().click();
                await expect(page).toHaveURL(new RegExp(`/product-variants/${variantId}$`));
                await page.getByRole('tab', { name: 'Buyer preview' }).click();
                await expect(row(`chf-${stamp}`)).toHaveAttribute('data-outcome', 'NOT_IN_MARKET');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('lists the variants of a Seller without a Store, and asks for none', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const sellerName = `E2E Seller ${stamp}`;
        try {
            const sellerId = await fixtures.createSeller(sellerName);
            const email = await fixtures.createAdministratorWithRole(
                `e2e-seller-variants-${stamp}`,
                ['ReadCatalog', 'CreateCatalog', 'UpdateCatalog'],
                { kind: 'SELLER', sellerId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                // Create a Seller-owned product+variant directly through the API
                const { createProduct } = await fixtures.gql(
                    `mutation ($input: CreateProductInput!) {
                        createProduct(input: $input) { id }
                    }`,
                    {
                        input: {
                            translations: [
                                {
                                    languageCode: 'en',
                                    name: `Seller Variant Product ${stamp}`,
                                    slug: `seller-variant-product-${stamp}`,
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
                                sku: `seller-var-${stamp}`,
                                translations: [{ languageCode: 'en', name: `Seller Variant ${stamp}` }],
                            },
                        ],
                    },
                    undefined,
                    { 'vendure-seller': sellerId },
                );
                const lp = new BaseListPage(page, {
                    path: '/product-variants',
                    title: 'Product Variants',
                    newButtonLabel: 'New',
                });
                await lp.goto();
                await lp.expectLoaded();
                const row = lp.getRows().filter({ hasText: `Seller Variant ${stamp}` });
                await expect(row).toHaveCount(1);
                await expect(page.getByRole('columnheader', { name: /^Prices?$/ })).toBeVisible();
                await expect(row.getByTestId('pick-a-store-prompt')).toHaveCount(0);
                await expect(row.getByTestId('purchasable-status')).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('filters variants by purchasable status in a Store and hides/strips the filter in Global scope', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const prefix = `E2E PurchFilter ${stamp}`;
        const purchasableName = `${prefix} InStock`;
        const notPurchasableName = `${prefix} OutOfStock`;
        try {
            const { variantId: purchasableVariantId } = await fixtures.createProduct(purchasableName, {
                stockOnHand: 10,
                trackInventory: true,
            });
            const { variantId: notPurchasableVariantId } = await fixtures.createProduct(notPurchasableName, {
                stockOnHand: 0,
                trackInventory: true,
            });

            // Wait for DefaultSearchPlugin to index both variants with their purchasable status, which
            // is per Store
            await expect
                .poll(
                    async () => {
                        const [yesRes, noRes] = await Promise.all([
                            fixtures.gql(
                                `query ($input: SearchInput!) { search(input: $input) { items { productVariantId } } }`,
                                {
                                    input: {
                                        term: prefix,
                                        groupByProduct: false,
                                        purchasable: true,
                                        take: 50,
                                    },
                                },

                                DEFAULT_STORE_SALES_CHANNEL_TOKEN,
                            ),
                            fixtures.gql(
                                `query ($input: SearchInput!) { search(input: $input) { items { productVariantId } } }`,
                                {
                                    input: {
                                        term: prefix,
                                        groupByProduct: false,
                                        purchasable: false,
                                        take: 50,
                                    },
                                },

                                DEFAULT_STORE_SALES_CHANNEL_TOKEN,
                            ),
                        ]);
                        const yesIds = yesRes.search.items.map(
                            (i: { productVariantId: string }) => i.productVariantId,
                        );
                        const noIds = noRes.search.items.map(
                            (i: { productVariantId: string }) => i.productVariantId,
                        );
                        return (
                            yesIds.includes(purchasableVariantId) && noIds.includes(notPurchasableVariantId)
                        );
                    },
                    { timeout: 15_000 },
                )
                .toBe(true);

            const email = await fixtures.createAdministratorWithRole(
                `e2e-purch-filter-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                const lp = new BaseListPage(page, {
                    path: '/product-variants',
                    title: 'Product Variants',
                    newButtonLabel: 'New',
                });
                const purchasableChip = page.locator('[data-slot="chip-edit"]', { hasText: 'Purchasable' });
                await setDashboardScope(page, { kind: 'GLOBAL' });
                // The purchasable status is per Store, so it is shown in the default Store
                await page.goto(`/product-variants?store=${await fixtures.defaultStoreId()}`);
                await lp.expectLoaded();
                await lp.search(prefix);
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(1);

                // Filter to Not purchasable via "+ Filter" → "Purchasable"
                await lp.openAddFilterMenu();
                await page.getByRole('menuitem', { name: 'Purchasable', exact: true }).click();
                await page.getByRole('option', { name: 'Not purchasable', exact: true }).click();
                await page.keyboard.press('Escape');

                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(0);
                await saveScreenshot(page, 'b4-purchasable-filter');

                // Switch filter to Purchasable only. Pick the new value first: a filter left without
                // values is removed.
                await purchasableChip.click();
                await page.getByRole('option', { name: 'Purchasable', exact: true }).click();
                await page.getByRole('option', { name: 'Not purchasable', exact: true }).click();
                await page.keyboard.press('Escape');

                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(0);

                // Selecting both Purchasable and Not purchasable shows both variants (no restriction)
                await purchasableChip.click();
                await page.getByRole('option', { name: 'Not purchasable', exact: true }).click();
                await page.keyboard.press('Escape');
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(1);

                // Narrow back to Purchasable only, then filter by a second Store where only the
                // out-of-stock (not purchasable) variant is listed. Store B, also after a reload,
                // must preserve the active Purchasable filter (0 rows while filtered, rather
                // than wiping the filter and showing the out-of-stock variant).
                await purchasableChip.click();
                await page.getByRole('option', { name: 'Not purchasable', exact: true }).click();
                await page.keyboard.press('Escape');
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(0);

                const secondStoreCode = `e2e-purch-store-b-${stamp}`;
                const secondStoreId = await fixtures.createStore(secondStoreCode, {
                    globalCatalog: 'ONLY',
                });
                await fixtures.gql(
                    `mutation ($input: SetProductVariantsStoreListingInput!) {
                        setProductVariantsStoreListing(input: $input) {
                            productVariantId
                        }
                    }`,
                    {
                        input: {
                            productVariantIds: [notPurchasableVariantId],
                            storeIds: [secondStoreId],
                            status: 'LISTED',
                        },
                    },
                );
                await changeStoreFilter(page, secondStoreCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${secondStoreId}\\b`));
                await page.reload();
                await lp.expectLoaded();
                await expect(purchasableChip).toBeVisible();
                await lp.search(prefix);
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(0);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(0);

                // Remove the Store filter while purchasableFilter is active: that filter is
                // hidden from "+ Filter", URL ?filters is cleaned, no broken purchasableFilter badge
                // remains, and both variants appear.
                await removeStoreFilter(page);
                await expect(page).not.toHaveURL(/[?&]store=/);
                await expect(page.getByText('purchasableFilter')).toHaveCount(0);
                await expect
                    .poll(() => new URL(page.url()).searchParams.get('filters') ?? '')
                    .not.toContain('purchasableFilter');
                await lp.openAddFilterMenu();
                await expect(page.getByRole('menuitem', { name: 'Purchasable', exact: true })).toHaveCount(0);
                await closePopup(page.getByTestId('dt-add-filter-trigger'));
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(1);

                // Filtering by Store B again must NOT revive a stale Purchasable chip: the listed
                // out-of-stock variant is now visible unfiltered.
                await addStoreFilter(page, secondStoreCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${secondStoreId}\\b`));
                await expect(purchasableChip).toHaveCount(0);
                await expect(lp.getRows().filter({ hasText: notPurchasableName })).toHaveCount(1);
                await expect(lp.getRows().filter({ hasText: purchasableName })).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2003 — the selected variants of the variant list open in the price editor
test.describe('Edit prices from the variant list', () => {
    const variantRows = (page: Page) =>
        page.locator('table tbody tr').filter({ has: page.locator('a[href*="/product-variants/"]') });
    const variantId = (row: Locator) =>
        row
            .locator('a[href*="/product-variants/"]')
            .first()
            .getAttribute('href')
            .then(href => href?.split('/').pop());
    const editorSource = (page: Page) => new URL(page.url()).searchParams.get('source');
    const openVariantList = async (page: Page) => {
        const list = new BaseListPage(page, {
            path: '/product-variants',
            title: 'Product Variants',
            newButtonLabel: 'New product variant',
        });
        await list.goto();
        await list.expectLoaded();
        // A stable order, so the next page holds other variants while other tests edit some.
        await list.clickColumnSort('SKU');
        await expect(variantRows(page)).toHaveCount(10);
        return list;
    };
    const openEditPrices = async (page: Page, selected: number) => {
        const bulk = page.getByRole('toolbar', { name: 'Bulk actions' });
        await expect(bulk.getByText(`${selected} selected`)).toBeVisible();
        await bulk.getByRole('button', { name: 'Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Edit prices' }).click();
        await expect(page).toHaveURL(/\/price-lists\/edit-prices\?/);
        await expect(page.getByTestId('price-editor')).toBeVisible();
    };

    test('opens the price editor on the selected variants', async ({ page }) => {
        await openVariantList(page);
        const ids = [await variantId(variantRows(page).nth(0)), await variantId(variantRows(page).nth(2))];
        await variantRows(page).nth(0).getByRole('checkbox').click();
        await variantRows(page).nth(2).getByRole('checkbox').click();
        await openEditPrices(page, 2);

        expect(editorSource(page)?.replace('variants:', '').split(',').sort()).toEqual(ids.sort());
        await expect(page.getByRole('rowheader')).toHaveCount(2);
    });

    test('keeps the variants selected on other pages', async ({ page }) => {
        const list = await openVariantList(page);
        const first = await variantId(variantRows(page).first());
        await variantRows(page).first().getByRole('checkbox').click();
        await list.clickNextPage();
        await expect.poll(() => variantId(variantRows(page).first())).not.toBe(first);
        const second = await variantId(variantRows(page).first());
        await variantRows(page).first().getByRole('checkbox').click();
        await openEditPrices(page, 2);

        expect(editorSource(page)?.replace('variants:', '').split(',').sort()).toEqual(
            [first, second].sort(),
        );
        await expect(page.getByRole('rowheader')).toHaveCount(2);
    });

    test('is not offered to a role that cannot change prices', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-no-price-edit-${Date.now()}`,
                ['ReadCatalog', 'UpdateProduct', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/product-variants');
                await variantRows(page).first().getByRole('checkbox').click();
                await page
                    .getByRole('toolbar', { name: 'Bulk actions' })
                    .getByRole('button', { name: 'Actions', exact: true })
                    .click();
                await expect(page.getByRole('menuitem', { name: 'Edit facet values' })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: 'Edit prices' })).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2005 — prices and stock show for the Store in the filter of the list or the table
test.describe('the Store whose prices the variants show', () => {
    test('shows the base prices of all Stores, and what a Store sells at with the Store filter', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-variants-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const variantName = `Sold In Vase ${suffix}`;
            await fixtures.createProduct(variantName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/product-variants?store=${storeId}`);
                const lp = new BaseListPage(page, {
                    path: '/product-variants',
                    title: 'Product Variants',
                    newButtonLabel: 'New',
                });
                await lp.expectLoaded();
                await lp.search(variantName);
                const row = lp.getRows().filter({ hasText: variantName });
                await expect(row).toHaveCount(1, { timeout: 15_000 });
                await expect(row).toContainText('$');
                await expect(row.getByTestId('purchasable-status')).toBeVisible();
                await expect(storeFilterChip(page)).toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-8-variants-sold-in-store');

                // Without the filter, a row has the base prices and the Stores of the variant
                await removeStoreFilter(page);
                await expect(page).not.toHaveURL(/[?&]store=/);
                await expect(row).toContainText(storeCode, { timeout: 15_000 });
                await expect(row).toContainText('$10.00');
                await expect(row.getByTestId('pick-a-store-prompt')).toHaveCount(0);
                await expect(row.getByTestId('purchasable-status')).toHaveCount(0);
                await addStoreFilter(page, storeCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(row.getByTestId('purchasable-status')).toBeVisible({ timeout: 15_000 });
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    test.describe('columns', () => {
        // In the order of the alphabet, as the column order is not part of these tests
        const DEFAULT_COLUMNS = [
            'Actions',
            'Featured asset',
            'Name',
            'Price with tax',
            'Purchasable',
            'SKU',
            'Status',
            'Stock levels',
        ];

        /**
         * Opens the list with the given saved columns. The user settings belong to the administrator,
         * so the changes of a test are not sent to the server.
         */
        async function openWithSavedColumns(
            page: Page,
            search: string,
            columnVisibility?: Record<string, boolean>,
        ) {
            const settings = {
                activeScope: { kind: 'GLOBAL' },
                tableSettings: { 'product-variant-list': { columnVisibility } },
            };
            await page.route('**/admin-api**', async route => {
                const request = route.request();
                const body = request.postData() ?? '';
                const { variables } = body.includes('SettingsStoreValue') ? request.postDataJSON() : {};
                const key = variables?.key ?? variables?.input?.key;
                if (key !== USER_SETTINGS_KEY) {
                    return route.continue();
                }
                return route.fulfill({
                    json: {
                        data: body.includes('SetSettingsStoreValue')
                            ? { setSettingsStoreValue: { key, result: true, error: null } }
                            : { getSettingsStoreValue: settings },
                    },
                });
            });
            await startInAllStores(page);
            await page.goto(`/product-variants${search}`);
        }

        async function expectColumns(page: Page, columns: string[]) {
            await expect(page.locator('tbody tr').first()).toContainText('$');
            const headers = page.locator('thead th').filter({ hasText: /\S/ });
            await expect
                .poll(async () => (await headers.allInnerTexts()).sort((a, b) => a.localeCompare(b)))
                .toEqual(columns);
        }

        test('shows the default columns of a Store after All Stores, and the column which the user adds', async ({
            browser,
            page,
        }) => {
            const fixtures = await ScopeFixtures.open(browser);
            try {
                await fixtures.createStore(`columns-${Date.now()}`);
                const storesHeader = page.getByRole('columnheader', { name: 'Stores', exact: true });
                await openWithSavedColumns(page, '');
                await expect(storesHeader).toBeVisible();
                await addStoreFilter(page, 'default-store');
                await expectColumns(page, DEFAULT_COLUMNS);

                await page.getByTestId('dt-column-settings-trigger').click();
                await page.getByRole('menuitemcheckbox', { name: 'Currency code' }).click();
                await page.keyboard.press('Escape');
                await removeStoreFilter(page);
                await expect(storesHeader).toBeVisible();
                await addStoreFilter(page, 'default-store');
                const [actions, ...others] = DEFAULT_COLUMNS;
                await expectColumns(page, [actions, 'Currency code', ...others]);
            } finally {
                await fixtures.cleanUp();
            }
        });

        test('shows the default of each column which the saved settings do not name', async ({ page }) => {
            // Saved in All Stores, where the list has other price columns than in a Store. The user has
            // hidden the SKU.
            await openWithSavedColumns(page, `?store=${DEFAULT_STORE_ID}`, {
                id: false,
                createdAt: false,
                updatedAt: false,
                featuredAsset: true,
                name: true,
                product: false,
                sku: false,
                enabled: true,
                basePriceSummaries: true,
                stockLevels: true,
                storeIds: true,
                trackInventory: false,
                outOfStockThreshold: false,
                useStoreOutOfStockThreshold: false,
            });
            await expectColumns(
                page,
                DEFAULT_COLUMNS.filter(name => name !== 'SKU'),
            );
        });
    });

    test('filters the variants table of the product page by Store, not the Dashboard', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-table-${suffix}`;
            await fixtures.createStore(storeCode);
            const productName = `Sold In Bowl ${suffix}`;
            const { productId } = await fixtures.createProduct(productName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/products/${productId}`);
                const row = page.locator('tbody tr').filter({ hasText: productName });
                await expect(row).toContainText('$10.00', { timeout: 15_000 });
                await expect(row).toContainText(storeCode);

                await addStoreFilter(page, storeCode);
                await expect(page.getByRole('columnheader', { name: 'Price with tax' })).toBeVisible({
                    timeout: 15_000,
                });
                await expect(row).toContainText('$');
                await expect(row).not.toContainText(storeCode);
                await expect(page).not.toHaveURL(/[?&]store=/);
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await row.evaluate(element => element.scrollIntoView({ block: 'center' }));
                await saveScreenshot(page, 'oss-2005-8-product-variants-table-store');
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — a variant of the Store picked opens in that Store, and the page saves its stock there
    test('opens a variant from the list of a Store and saves its stock', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `variant-open-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Variant Open Mug ${suffix}`;
            const { variantId } = await fixtures.createProduct(productName, {
                salesChannelToken: storeCode,
                stockOnHand: 5,
            });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: `/product-variants?store=${storeId}`,
                    title: 'Product Variants',
                    newButtonLabel: 'New',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                await lp.getRows().locator(`a[href*="/product-variants/${variantId}"]`).click();

                await expect(page).toHaveURL(
                    new RegExp(`/product-variants/${variantId}\\?(.*&)?store=${storeId}\\b`),
                );
                const onHand = page.getByRole('spinbutton', { name: /^On hand at / });
                await expect(onHand).toHaveValue('5', { timeout: 15_000 });
                await onHand.fill('42');
                const [response] = await Promise.all([
                    page.waitForResponse(
                        response =>
                            response.url().includes('/admin-api') &&
                            (response.request().postData() ?? '').includes('UpdateProductVariant'),
                    ),
                    page.getByRole('button', { name: 'Update' }).click(),
                ]);
                // The page shows all Stores, so it saves the variant itself, not one Store's view of it
                expect(response.request().headers()['vendure-store']).toBeUndefined();
                expect((await response.json()).errors).toBeUndefined();
                await saveScreenshot(page, 'oss-2005-8-variant-page-in-store');
            });

            const { productVariant } = await fixtures.gql(
                `query ($id: ID!) { productVariant(id: $id) { stockLevels { stockOnHand } } }`,
                { id: variantId },
                storeCode,
            );
            expect(productVariant.stockLevels[0].stockOnHand).toBe(42);
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — a link to the variant page can name a Store. The page still shows every Store, and
    // its links to other pages keep the Store.
    test('shows every Store on the variant page, also from a link that names one', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `variant-page-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const { productId, variantId } = await fixtures.createProduct(`Variant Page Jug ${suffix}`, {
                salesChannelToken: storeCode,
            });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/product-variants/${variantId}?store=${storeId}`);
                const { all: manyStores } = await fixtures.hasManyStores(variantId);
                await expect(await availabilityRow(page, storeCode, manyStores)).toBeVisible();
                await expect(await availabilityRow(page, 'default-store', manyStores)).toBeVisible();
                await expect(page.getByTestId('store-picker')).toHaveCount(0);
                // The Stores share their stock settings, so the page can name the inherited one
                await expect(page.locator('#field-trackInventory')).toContainText('Inherit from Store (');
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await saveScreenshot(page, 'variant-page-all-stores');

                // The product of the variant opens in the Store of the link
                await page
                    .getByRole('navigation', { name: 'breadcrumb' })
                    .locator(`a[href*="/products/${productId}"]`)
                    .click();
                await expect(page).toHaveURL(
                    new RegExp(`/products/${productId}\\?(.*&)?store=${storeId}\\b`),
                );
                await expect(page.getByTestId('page-store-label')).toContainText(storeCode);
            });
        } finally {
            await fixtures.cleanUp();
        }
    });
});

test.describe('the variant page of a small shop', () => {
    test('names no Store, Market or price list', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const { productVariants } = await client.gql(
            `query { productVariants(options: { filter: { sku: { eq: "L2201308" } } }) { items { id } } }`,
        );
        await showOnlyDefaultStore(page);
        await page.goto(`/product-variants/${productVariants.items[0].id}`);
        const price = page.getByTestId('variant-price-lists').getByRole('textbox', { name: /^Price/ });
        await expect(price).toHaveValue('1299.00', { timeout: 15_000 });
        await expect(page.getByRole('tab')).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'Edit prices' })).toHaveCount(0);
        await expect(page.getByTestId('variant-stores-block')).toHaveCount(0);
        await expect(page.getByTestId('store-custom-fields')).toHaveCount(0);
        await expect(page.getByRole('main')).not.toContainText('default-store');
        await saveScreenshot(page, 'variant-page-small-shop');
    });
});
