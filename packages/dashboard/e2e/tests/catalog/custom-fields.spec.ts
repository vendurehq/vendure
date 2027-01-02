import { type Browser, type Locator, type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID, DEFAULT_STORE_SALES_CHANNEL_TOKEN } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { chooseOption } from '../../utils/base-ui-popups.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { emulateTouchScreen } from '../../utils/touch-screen.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// Custom fields are configured in global-setup.ts on the Product entity.
// This suite verifies rendering of all custom field types: scalar, list, struct,
// list-of-struct, and list-inside-struct. Tests cover tabs, display/edit modes,
// and persistence after save.
//
// IMPORTANT: All tests share a single "Laptop" product, so the outer describe
// must be serial to prevent concurrent mutations.

const listPage = (page: Page, search = '') =>
    new BaseListPage(page, {
        path: `/products${search}`,
        title: 'Products',
        newButtonLabel: 'New Product',
    });

const detailPage = (page: Page) =>
    new BaseDetailPage(page, {
        newPath: '/products/new',
        pathPrefix: '/products/',
        newTitle: 'New product',
    });

/**
 * Navigate to the first seeded product's detail page and wait for the form to load. `search` holds the
 * search params of the list, which the link to the product keeps, such as `?store=`.
 */
async function goToFirstProduct(page: Page, search?: string) {
    const lp = listPage(page, search);
    await lp.goto();
    await lp.expectLoaded();
    await lp.search('Laptop');
    await lp.clickEntity('Laptop');
    await expect(page).toHaveURL(/\/products\/[^/]+$/);
    // Wait for entity data AND custom fields to fully load before interacting.
    // Custom fields load via separate async queries after the main product data.
    const dp = detailPage(page);
    await expect(dp.formItem('Product name').getByRole('textbox')).toHaveValue('Laptop', { timeout: 10_000 });
    // Wait for all network requests to settle AND the Update button to be disabled
    // (disabled = form is clean with server data loaded, no pending changes).
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeDisabled({ timeout: 10_000 });
}

/**
 * Locate a form-item by label within a scoped container (e.g. inside a struct).
 * Same logic as BaseDetailPage.formItem but scoped to a parent locator.
 */
function scopedFormItem(container: Locator, page: Page, label: string): Locator {
    return container.locator('[data-slot="field"]').filter({
        has: page.locator('[data-slot="field-label"]').getByText(label, { exact: true }),
    });
}

test.describe('Custom Fields', () => {
    test.describe.configure({ mode: 'serial' });

    // ─── Scalar field types ──────────────────────────────────────────────

    test('should render all custom field types on a product detail page', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);

        // string → textbox
        await expect(dp.formItem('Info URL').getByRole('textbox')).toBeVisible();
        // float → spinbutton
        await expect(dp.formItem('Weight').getByRole('spinbutton')).toBeVisible();
        // int → spinbutton
        await expect(dp.formItem('Review Rating').getByRole('spinbutton')).toBeVisible();
        // boolean → switch
        await expect(dp.formItem('Downloadable').getByRole('switch')).toBeVisible();
        // datetime → button (calendar picker trigger)
        await expect(dp.formItem('Release Date').getByRole('button').first()).toBeVisible();
        // text → textbox
        await expect(dp.formItem('Additional Info').getByRole('textbox')).toBeVisible();
        // string with options → combobox
        await expect(dp.formItem('Priority').getByRole('combobox')).toBeVisible();
        await expect(dp.formItem('Feature Type').getByRole('combobox')).toBeVisible();
    });

    // ─── Nullable option select ──────────────────────────────────────────

    // #4801 — allow selecting and clearing nullable select items
    test('should allow selecting and clearing a nullable option select', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        const featureTypeCombobox = dp.formItem('Feature Type').getByRole('combobox');

        // Base UI Select shows placeholder state via data-placeholder on the trigger,
        // not as visible text in the combobox accessible name.
        await expect(featureTypeCombobox).toHaveAttribute('data-placeholder', '');

        await dp.selectOption('Feature Type', 'premium');
        await expect(featureTypeCombobox).toContainText('premium');

        await featureTypeCombobox.click();
        await page.getByRole('listbox').getByRole('option').first().click();
        await expect(featureTypeCombobox).toHaveAttribute('data-placeholder', '');
        await expect(featureTypeCombobox).not.toContainText('premium');
    });

    // #4801 — create product without setting a nullable option select
    test('should create a product without setting a nullable option select', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Product name', 'Nullable Feature Type Product');
        await expect(dp.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
        await expect(dp.formItem('Feature Type').getByRole('combobox')).toHaveAttribute(
            'data-placeholder',
            '',
        );
        await expect(dp.createButton).toBeEnabled({ timeout: 10_000 });

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created product/);
        await dp.expectNavigatedToExisting();
    });

    // ─── Non-nullable field with a default ───────────────────────────────

    // #5241 — an untouched non-nullable custom field must not block the create form
    test('should create a product without touching a non-nullable custom field', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Product name', 'Default Warranty Product');
        await expect(dp.formItem('Slug').getByRole('textbox')).not.toHaveValue('', { timeout: 5_000 });
        await expect(dp.formItem('Warranty Months').getByRole('spinbutton')).toHaveValue('');
        await expect(dp.createButton).toBeEnabled({ timeout: 10_000 });

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created product/);
        await dp.expectNavigatedToExisting();

        // The empty field is omitted from the payload, so the column's SQL DEFAULT is what lands.
        await page.reload();
        await expect(dp.formItem('Warranty Months').getByRole('spinbutton')).toHaveValue('12', {
            timeout: 10_000,
        });
    });

    // #5241 — the update form still requires a value for a non-nullable custom field
    test('should keep the Update button disabled after clearing a non-nullable custom field', async ({
        page,
    }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        const warrantyInput = dp.formItem('Warranty Months').getByRole('spinbutton');

        // A valid edit enables the button, so the assertion below is about validity, not dirtiness.
        await warrantyInput.fill('24');
        await expect(dp.updateButton).toBeEnabled({ timeout: 10_000 });

        await warrantyInput.fill('');
        await expect(dp.updateButton).toBeDisabled({ timeout: 10_000 });
    });

    // ─── Tab grouping ────────────────────────────────────────────────────

    test('should display custom field tabs', async ({ page }) => {
        await goToFirstProduct(page);

        const tabList = page.locator('[data-slot="tabs-list"]');
        await expect(tabList).toBeVisible();

        // Verify all tab triggers are present
        for (const tabName of ['General', 'SEO', 'Details', 'Lists', 'Struct']) {
            await expect(page.locator('[data-slot="tabs-trigger"]', { hasText: tabName })).toBeVisible();
        }

        // "General" should be the active tab by default
        // Base UI uses `data-active` (boolean) instead of Radix's `data-state="active"`
        await expect(page.locator('[data-slot="tabs-trigger"]', { hasText: 'General' })).toHaveAttribute(
            'data-active',
            '',
        );
    });

    test('should switch between custom field tabs', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);

        // Click "SEO" tab → SEO fields should be visible
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'SEO' }).click();
        await expect(dp.formItem('SEO Title')).toBeVisible();
        await expect(dp.formItem('SEO Description')).toBeVisible();

        // Click "Details" tab → Detail Notes should be visible
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Details' }).click();
        await expect(dp.formItem('Detail Notes')).toBeVisible();

        // Click "General" tab → original fields visible again
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'General' }).click();
        await expect(dp.formItem('Info URL').getByRole('textbox')).toBeVisible();
        await expect(dp.formItem('Weight').getByRole('spinbutton')).toBeVisible();
    });

    // #5246 — a localized custom field with no label falls back to the field's own
    // name, not the internal form path (which also changes with the content language).
    test('should label an unlabelled locale custom field with its field name', async ({ page }) => {
        await goToFirstProduct(page);

        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'SEO' }).click();

        const labels = page.locator('[data-slot="field-label"]');
        await expect(labels.getByText('seoKeywords', { exact: true })).toBeVisible();
        await expect(labels.filter({ hasText: 'customFields.seoKeywords' })).toHaveCount(0);
    });

    test('should render locale fields with language selector', async ({ page }) => {
        await goToFirstProduct(page);

        // Switch to SEO tab
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'SEO' }).click();

        const seoTitleItem = page.locator('[data-slot="field"]').filter({
            has: page.locator('[data-slot="field-label"]').getByText('SEO Title', { exact: true }),
        });
        await expect(seoTitleItem).toBeVisible();
        await expect(seoTitleItem.getByRole('textbox')).toBeVisible();
    });

    // ─── Scalar save & persist ───────────────────────────────────────────

    test('should save custom field values on a product', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);

        // Fill in custom field values on the General tab
        await dp.fillInput('Info URL', 'https://example.com');
        await dp.fillNumber('Weight', '2.5');
        await dp.fillNumber('Review Rating', '4');
        await dp.toggleSwitch('Downloadable', true);
        await dp.selectOption('Priority', 'high');

        // Save
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        // Reload and verify persistence
        await page.reload();
        await expect(dp.formItem('Info URL').getByRole('textbox')).toHaveValue('https://example.com');
        await expect(dp.formItem('Weight').getByRole('spinbutton')).toHaveValue('2.5');
        await expect(dp.formItem('Review Rating').getByRole('spinbutton')).toHaveValue('4');
        await expect(dp.formItem('Downloadable').getByRole('switch')).toBeChecked();
        await expect(dp.formItem('Priority').getByRole('combobox')).toContainText('high');
    });

    // #5408 — an update submits only the translation rows with an edited field. A localized custom
    // field lives inside a translation row, so editing only that field must still submit the row.
    test('should save a localized custom field when it is the only change', async ({ page }) => {
        await goToFirstProduct(page);
        const productId = new URL(page.url()).pathname.split('/').pop() as string;
        const dp = detailPage(page);
        const seoTitle = `SEO title ${Date.now()}`;

        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'SEO' }).click();
        await dp.fillInput('SEO Title', seoTitle);
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        const client = new VendureAdminClient(page);
        await client.login();
        const { product } = await client.gql(
            `query ($id: ID!) { product(id: $id) { translations { languageCode customFields { seoTitle } } } }`,
            { id: productId },
        );
        const en = product.translations.find((t: { languageCode: string }) => t.languageCode === 'en');
        expect(en?.customFields.seoTitle).toBe(seoTitle);
    });

    // ─── String list (tag-style input) ───────────────────────────────────

    test('should render a string list field with tag input', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Lists' }).click();

        const tagsField = detailPage(page).formItem('Tags');
        await expect(tagsField).toBeVisible();

        // StringListInput renders a text input with "Type and press Enter" placeholder
        await expect(tagsField.getByRole('textbox')).toBeVisible();
    });

    test('should add and remove tags via Enter key', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Lists' }).click();

        const tagsField = detailPage(page).formItem('Tags');
        const tagInput = tagsField.getByRole('textbox');

        // Add two tags by typing + Enter
        await tagInput.fill('electronics');
        await tagInput.press('Enter');
        await tagInput.fill('sale');
        await tagInput.press('Enter');

        // Tags should appear as badge elements
        await expect(tagsField.getByText('electronics')).toBeVisible();
        await expect(tagsField.getByText('sale')).toBeVisible();

        // Remove "electronics" via its remove button (aria-label "Remove electronics")
        await tagsField.getByLabel('Remove electronics').click();
        await expect(tagsField.getByText('electronics')).not.toBeVisible();
        await expect(tagsField.getByText('sale')).toBeVisible();
    });

    test('should save and persist tag list values', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Lists' }).click();

        const tagsField = dp.formItem('Tags');
        const tagInput = tagsField.getByRole('textbox');

        // Add three tags
        await tagInput.fill('premium');
        await tagInput.press('Enter');
        await tagInput.fill('featured');
        await tagInput.press('Enter');
        await tagInput.fill('new-arrival');
        await tagInput.press('Enter');

        // Save
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        // Reload and verify
        await page.reload();
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Lists' }).click();
        const reloadedTags = dp.formItem('Tags');
        await expect(reloadedTags.getByText('premium')).toBeVisible();
        await expect(reloadedTags.getByText('featured')).toBeVisible();
        await expect(reloadedTags.getByText('new-arrival')).toBeVisible();
    });

    // ─── Struct (single) ─────────────────────────────────────────────────

    test('should render a struct field in display mode', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const specField = detailPage(page).formItem('Specifications');
        await expect(specField).toBeVisible();

        // Display mode shows a definition list with dt/dd pairs for each struct field
        await expect(specField.locator('dt').getByText('Material')).toBeVisible();
        await expect(specField.locator('dt').getByText('Height')).toBeVisible();
        await expect(specField.locator('dt').getByText('Recyclable')).toBeVisible();
        await expect(specField.locator('dt').getByText('Certifications')).toBeVisible();

        // Edit button (pencil icon with sr-only "Edit" text) should be visible
        await expect(specField.getByRole('button', { name: 'Edit' })).toBeVisible();
    });

    test('should switch to edit mode and show form inputs', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const specField = detailPage(page).formItem('Specifications');
        await specField.getByRole('button', { name: 'Edit' }).click();

        // Edit mode should show form inputs for each struct sub-field
        const materialField = scopedFormItem(specField, page, 'Material');
        await expect(materialField.getByRole('textbox')).toBeVisible();

        const heightField = scopedFormItem(specField, page, 'Height');
        await expect(heightField.locator('input[type="number"]')).toBeVisible();

        const recyclableField = scopedFormItem(specField, page, 'Recyclable');
        await expect(recyclableField.getByRole('switch')).toBeVisible();

        // "Certifications" is list: true inside the struct → shows "Add item"
        const certsField = scopedFormItem(specField, page, 'Certifications');
        await expect(certsField.getByRole('button', { name: /Add item/i })).toBeVisible();

        // Done button should be visible
        await expect(specField.getByRole('button', { name: 'Done' })).toBeVisible();
    });

    test('should fill struct values and switch back to display mode', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const specField = detailPage(page).formItem('Specifications');
        await specField.getByRole('button', { name: 'Edit' }).click();

        // Fill in struct fields
        await scopedFormItem(specField, page, 'Material').getByRole('textbox').fill('Aluminium');
        await scopedFormItem(specField, page, 'Height').locator('input[type="number"]').fill('15.5');
        await scopedFormItem(specField, page, 'Recyclable').getByRole('switch').click();

        // Click Done to return to display mode
        await specField.getByRole('button', { name: 'Done' }).click();

        // Display mode should now show the entered values
        const ddElements = specField.locator('dd');
        await expect(ddElements.filter({ hasText: 'Aluminium' })).toBeVisible();
        await expect(ddElements.filter({ hasText: '15.5' })).toBeVisible();
    });

    test('should save struct values and persist after reload', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const specField = dp.formItem('Specifications');
        await specField.getByRole('button', { name: 'Edit' }).click();

        await scopedFormItem(specField, page, 'Material').getByRole('textbox').fill('Steel');
        await scopedFormItem(specField, page, 'Height').locator('input[type="number"]').fill('20');
        await scopedFormItem(specField, page, 'Recyclable').getByRole('switch').click();

        await specField.getByRole('button', { name: 'Done' }).click();

        // Save
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        // Reload and verify
        await page.reload();
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const reloadedSpec = dp.formItem('Specifications');
        const ddElements = reloadedSpec.locator('dd');
        await expect(ddElements.filter({ hasText: 'Steel' })).toBeVisible();
        await expect(ddElements.filter({ hasText: '20' })).toBeVisible();
    });

    // ─── List inside struct ──────────────────────────────────────────────

    test('should add items to a list field inside a struct', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const specField = dp.formItem('Specifications');
        await specField.getByRole('button', { name: 'Edit' }).click();

        // "Certifications" is list: true inside the struct
        const certsField = scopedFormItem(specField, page, 'Certifications');
        const addBtn = certsField.getByRole('button', { name: /Add item/i });

        // Add two certification items
        await addBtn.click();
        await addBtn.click();

        const inputs = certsField.getByRole('textbox');
        await expect(inputs).toHaveCount(2);

        await inputs.nth(0).fill('ISO-9001');
        await inputs.nth(1).fill('CE');

        // Switch to display mode — certifications should show as comma-joined string
        await specField.getByRole('button', { name: 'Done' }).click();
        await expect(specField.locator('dd').filter({ hasText: 'ISO-9001, CE' })).toBeVisible();

        // Save and verify persistence
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        await page.reload();
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const reloadedSpec = dp.formItem('Specifications');
        await expect(reloadedSpec.locator('dd').filter({ hasText: 'ISO-9001, CE' })).toBeVisible();
    });

    // ─── List of structs ─────────────────────────────────────────────────

    test('should render a struct list field with an "Add item" button', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const dimField = detailPage(page).formItem('Dimensions');
        await expect(dimField).toBeVisible();
        await expect(dimField.getByRole('button', { name: /Add item/i })).toBeVisible();
    });

    test('should add a struct item to the list and edit it', async ({ page }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const dimField = detailPage(page).formItem('Dimensions');

        // Add a new struct item
        await dimField.getByRole('button', { name: /Add item/i }).click();

        // A new struct appears in display mode with dashes. Click Edit.
        await dimField.getByRole('button', { name: 'Edit' }).first().click();

        // Fill in the struct fields (only one struct is in edit mode → .first())
        await scopedFormItem(dimField, page, 'Dimension Name').getByRole('textbox').first().fill('Width');
        await scopedFormItem(dimField, page, 'Dimension Value')
            .locator('input[type="number"]')
            .first()
            .fill('30');
        await scopedFormItem(dimField, page, 'Dimension Unit').getByRole('textbox').first().fill('cm');

        // Done editing
        await dimField.getByRole('button', { name: 'Done' }).first().click();

        // Display mode should show the values
        await expect(dimField.locator('dd').filter({ hasText: 'Width' })).toBeVisible();
        await expect(dimField.locator('dd').filter({ hasText: '30' })).toBeVisible();
        await expect(dimField.locator('dd').filter({ hasText: 'cm' })).toBeVisible();
    });

    // OSS-2110 — the remove button showed on hover only
    test('should show the remove button of a list item on keyboard focus and on a touch screen', async ({
        page,
    }) => {
        await goToFirstProduct(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();
        const dimField = detailPage(page).formItem('Dimensions');
        const addButton = dimField.getByRole('button', { name: /Add item/i });
        await addButton.click();
        const removeButton = dimField.getByRole('button', { name: 'Remove item' });

        await page.mouse.move(0, 0);
        await expect(removeButton).toHaveCSS('opacity', '0');

        await addButton.focus();
        await page.keyboard.press('Shift+Tab');
        await expect(removeButton).toBeFocused();
        await expect(removeButton).toHaveCSS('opacity', '1');

        await addButton.focus();
        await expect(removeButton).toHaveCSS('opacity', '0');
        await emulateTouchScreen(page);
        await expect(removeButton).toHaveCSS('opacity', '1');
    });

    test('should save struct list and persist after reload', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const dimField = dp.formItem('Dimensions');

        // Add first dimension
        await dimField.getByRole('button', { name: /Add item/i }).click();
        await dimField.getByRole('button', { name: 'Edit' }).first().click();
        await scopedFormItem(dimField, page, 'Dimension Name').getByRole('textbox').first().fill('Length');
        await scopedFormItem(dimField, page, 'Dimension Value')
            .locator('input[type="number"]')
            .first()
            .fill('50');
        await scopedFormItem(dimField, page, 'Dimension Unit').getByRole('textbox').first().fill('mm');
        await dimField.getByRole('button', { name: 'Done' }).first().click();

        // Add second dimension — first item is now in display mode
        await dimField.getByRole('button', { name: /Add item/i }).click();
        // The newly added struct's Edit button. The first Edit belongs to the
        // first item (display mode), the second to the new item.
        const editButtons = dimField.getByRole('button', { name: 'Edit' });
        await editButtons.nth(1).click();

        // Only the second struct is in edit mode, so form inputs appear once
        await scopedFormItem(dimField, page, 'Dimension Name').getByRole('textbox').first().fill('Depth');
        await scopedFormItem(dimField, page, 'Dimension Value')
            .locator('input[type="number"]')
            .first()
            .fill('10');
        await scopedFormItem(dimField, page, 'Dimension Unit').getByRole('textbox').first().fill('mm');
        await dimField.getByRole('button', { name: 'Done' }).first().click();

        // Save
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        // Reload and verify both structs persisted
        await page.reload();
        await page.locator('[data-slot="tabs-trigger"]', { hasText: 'Struct' }).click();

        const reloadedDim = dp.formItem('Dimensions');
        await expect(reloadedDim.locator('dd').filter({ hasText: 'Length' })).toBeVisible();
        await expect(reloadedDim.locator('dd').filter({ hasText: '50' })).toBeVisible();
        await expect(reloadedDim.locator('dd').filter({ hasText: 'Depth' })).toBeVisible();
        await expect(reloadedDim.locator('dd').filter({ hasText: '10' })).toBeVisible();
    });

    // #4393 — the v2 datetime picker should expose both date and time controls
    test('datetime picker should display date and time controls', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);

        const releaseDateItem = dp.formItem('Release Date');
        const picker = releaseDateItem.locator('[data-slot="date-time-picker"]');
        await expect(picker.locator('input[type="time"]')).toBeVisible();
        await picker.getByRole('button').first().click();

        const popover = page.locator('[data-slot="popover-content"]');
        await expect(popover).toBeVisible();
        await expect(popover.locator('[data-slot="calendar"]')).toBeVisible();
    });

    // #4393 — selecting a date should set the datetime and close the popover
    test('datetime date selection should set a value and close the popover', async ({ page }) => {
        await goToFirstProduct(page);
        const dp = detailPage(page);

        const releaseDateItem = dp.formItem('Release Date');
        const picker = releaseDateItem.locator('[data-slot="date-time-picker"]');
        const triggerButton = picker.getByRole('button').first();
        await expect(triggerButton).toContainText('Pick a date and time');

        await triggerButton.click();
        const popover = page.locator('[data-slot="popover-content"]');
        await expect(popover).toBeVisible();
        await popover.locator('[data-slot="calendar"] button[data-day]:not([disabled])').first().click();

        await expect(popover).not.toBeVisible();
        await expect(triggerButton).not.toContainText('Pick a date and time');
        await expect(picker.locator('input[type="time"]')).toBeEnabled();
    });

    /** The names of the assets T_1 and T_2, which global-setup.ts links to the readonly relations. */
    async function getAssetNames(page: Page): Promise<[string, string]> {
        const client = new VendureAdminClient(page);
        await client.login();
        const { a, b } = await client.gql(
            `query { a: asset(id: "T_1") { name } b: asset(id: "T_2") { name } }`,
        );
        return [a.name, b.name];
    }

    // #4902 — a custom form component registered for a readonly single `relation` custom field
    // receives the related entity id as `value`, and the related entity object as `relatedEntity`.
    // The readonly relations are seeded on the "laptop" product in global-setup.ts, with the assets
    // T_1 and T_2.
    test('readonly relation custom field gives its custom component the id and the related entity', async ({
        page,
    }) => {
        const [asset1] = await getAssetNames(page);
        await goToFirstProduct(page);
        const dp = detailPage(page);

        const badge = page.getByTestId('related-asset-cf');
        await expect(badge).toHaveText(`asset:T_1:${asset1} value:T_1`);

        // Saving an unrelated change still succeeds: the readonly relation must not leak into the
        // update mutation input, which has no such field.
        await dp.formItem('Info URL').getByRole('textbox').fill('https://example.com/readonly-relation');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated product/);

        await expect(badge).toHaveText(`asset:T_1:${asset1} value:T_1`);
    });

    // #4902 — the same for a readonly list relation: the ids as `value`, the objects as `relatedEntity`.
    test('readonly list relation custom field gives its custom component the ids and the related entities', async ({
        page,
    }) => {
        const [asset1, asset2] = await getAssetNames(page);
        await goToFirstProduct(page);
        await expect(page.getByTestId('related-assets-cf')).toHaveText(
            `assets:T_1:${asset1},T_2:${asset2} value:T_1,T_2`,
        );
    });

    // #4902 — the built-in relation input, whether chosen by id or by default, shows the related
    // entity of a readonly relation, disabled. It receives the id: given the object it would look up
    // the id "[object Object]".
    test('readonly relation custom fields rendered by the built-in input show the related entity', async ({
        page,
    }) => {
        const objectLookups: string[] = [];
        page.on('request', request => {
            const body = request.postData();
            if (request.url().includes('/admin-api') && body?.includes('[object Object]')) {
                objectLookups.push(body);
            }
        });
        const client = new VendureAdminClient(page);
        await client.login();
        const { asset } = await client.gql(`query { asset(id: "T_1") { name } }`);

        await goToFirstProduct(page);
        const dp = detailPage(page);
        for (const label of ['Related Asset Built In', 'Related Asset Plain']) {
            const item = dp.formItem(label);
            await expect(item).toContainText(asset.name);
            // A readonly value is never saved, so the input cannot be changed.
            await expect(item.getByRole('combobox', { name: 'Change selection' })).toBeDisabled();
        }
        expect(objectLookups).toEqual([]);
    });
});

test.describe('Price list custom fields', () => {
    test.describe.configure({ mode: 'serial' });

    // A price list has custom fields like the other entities, so its detail page shows and saves them
    test('shows and saves a custom field on the price list page', async ({ page }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const { priceLists } = await client.gql(`query { priceLists { items { id } } }`);
        const priceListId = priceLists.items[0].id;

        await page.goto(`/price-lists/${priceListId}`);
        const dp = detailPage(page);
        const noteInput = dp.formItem('Internal Note').getByRole('textbox');
        await expect(noteInput).toBeVisible({ timeout: 10_000 });
        await noteInput.fill('Checked by finance');
        await saveScreenshot(page, 'price-list-custom-field');
        await Promise.all([
            page.waitForResponse(
                response =>
                    response.url().includes('/admin-api') &&
                    response.request().postData()?.includes('UpdatePriceList') === true &&
                    response.status() === 200,
            ),
            page.getByRole('button', { name: 'Update', exact: true }).click(),
        ]);
        const { priceList } = await client.gql(
            `query ($id: ID!) { priceList(id: $id) { customFields { internalNote } } }`,
            { id: priceListId },
        );
        expect(priceList.customFields.internalNote).toBe('Checked by finance');
        await client.gql(
            `mutation ($input: UpdatePriceListInput!) { updatePriceList(input: $input) { id } }`,
            { input: { id: priceListId, customFields: { internalNote: null } } },
        );
    });
});

// #490 — a Store-scoped custom field shows and saves the value of the active Store
test.describe('Store-scoped custom fields', () => {
    test.describe.configure({ mode: 'serial' });
    const storeCode = `e2e-store-scoped-${Date.now()}`;
    let fixtures: ScopeFixtures;
    let storeId = '';
    let productId = '';
    let twoStoreAdmin = '';

    const setNote = (storeNote: string, salesChannelToken: string) =>
        fixtures.gql(
            `mutation ($input: UpdateProductInput!) { updateProduct(input: $input) { id } }`,
            { input: { id: productId, customFields: { storeNote } } },
            salesChannelToken,
        );

    const readNote = async (salesChannelToken: string) =>
        (
            await fixtures.gql(
                `query ($id: ID!) { product(id: $id) { customFields { storeNote } } }`,
                { id: productId },
                salesChannelToken,
            )
        ).product?.customFields.storeNote;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        // The hint is only shown when there is more than one Store
        storeId = await fixtures.createStore(storeCode);
        // A product of their own: the tests above change the one they share while these tests run
        ({ productId } = await fixtures.createProduct(`E2E Store Scoped ${storeCode}`));
        await fixtures.gql(
            `mutation ($input: SetProductsStoreListingInput!) {
                setProductsStoreListing(input: $input) { storeId }
            }`,
            {
                input: {
                    storeIds: [DEFAULT_STORE_ID, storeId],
                    productIds: [productId],
                    status: 'LISTED',
                },
            },
        );
        await setNote('Note in the other Store', storeCode);
        const roleId = await fixtures.createRole({
            code: `${storeCode}-role`,
            description: 'Catalog of two Stores',
            permissions: ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
        });
        await fixtures.createAdministrator(`${storeCode}-admin`, [
            { roleId, scope: { kind: 'STORE', storeId: DEFAULT_STORE_ID } },
            { roleId, scope: { kind: 'STORE', storeId } },
        ]);
        twoStoreAdmin = `${storeCode}-admin@test.com`;
    });

    test.afterAll(async () => {
        await fixtures.cleanUp();
    });

    test('shows and saves the value of the Store the administrator works in', async ({ browser }) => {
        const { page, close } = await fixtures.signIn(browser, twoStoreAdmin);
        try {
            await page.goto(`/products/${productId}`);
            const dp = detailPage(page);
            const noteItem = dp.formItem('Store Note');
            const noteInput = noteItem.getByRole('textbox');
            await expect(noteItem.getByTestId('store-scoped-hint')).toHaveText(
                'Applies to default-store only. Each Store has its own value.',
            );
            await expect(noteInput).toHaveValue('');

            await noteInput.fill('Note in the default Store');
            const [response] = await Promise.all([
                page.waitForResponse(r => !!r.request().postData()?.includes('mutation UpdateProduct')),
                page.getByRole('button', { name: 'Update', exact: true }).click(),
            ]);
            expect((await response.json()).errors).toBeUndefined();

            expect(await readNote(DEFAULT_STORE_SALES_CHANNEL_TOKEN)).toBe('Note in the default Store');
            expect(await readNote(storeCode)).toBe('Note in the other Store');

            // Switching Store shows that Store's value, without reloading the page
            await page.getByRole('button', { name: /^Working as/ }).click();
            await page.getByRole('menuitem', { name: storeCode }).click();
            await expect(noteInput).toHaveValue('Note in the other Store', { timeout: 10_000 });
            await expect(noteItem.getByTestId('store-scoped-hint')).toHaveText(
                `Applies to ${storeCode} only. Each Store has its own value.`,
            );
        } finally {
            await close();
        }
    });

    test('does not mark ordinary custom fields as Store-scoped', async ({ page }) => {
        await goToFirstProduct(page, `?store=${DEFAULT_STORE_ID}`);
        const dp = detailPage(page);
        await expect(dp.formItem('Store Note').getByTestId('store-scoped-hint')).toBeVisible();
        await expect(dp.formItem('Info URL').getByTestId('store-scoped-hint')).toHaveCount(0);
    });
});

// The server refuses an update of a shared product by the staff of a Store if it holds anything but the
// custom fields of their Store. This product has no value in its list and struct fields.
test('saves the value of the Store of a staff member on a shared product', async ({ browser }) => {
    const name = `e2e-store-staff-${Date.now()}`;
    const fixtures = await ScopeFixtures.open(browser);
    try {
        const { productId } = await fixtures.createProduct(name);
        const username = await fixtures.createAdministratorWithRole(name, ['ReadCatalog', 'UpdateCatalog'], {
            kind: 'STORE',
            storeId: DEFAULT_STORE_ID,
        });
        const { page, close } = await fixtures.signIn(browser, username);
        try {
            await page.goto(`/products/${productId}`);
            await detailPage(page)
                .formItem('Store Note')
                .getByRole('textbox')
                .fill('Note of the staff member');
            const [response] = await Promise.all([
                page.waitForResponse(r => !!r.request().postData()?.includes('mutation UpdateProduct')),
                page.getByRole('button', { name: 'Update', exact: true }).click(),
            ]);
            expect((await response.json()).errors).toBeUndefined();
            expect(response.request().postDataJSON().variables.input).toEqual({
                id: productId,
                customFields: { storeNote: 'Note of the staff member' },
            });
            await expect(page.getByText('Successfully updated product')).toBeVisible();
        } finally {
            await close();
        }
    } finally {
        await fixtures.cleanUp();
    }
});

// OSS-2005 — a Store-scoped custom field has no value in All Stores, where the server refuses any input for it
test.describe('Store-scoped custom fields in All Stores', () => {
    test.describe.configure({ mode: 'serial' });
    const stamp = Date.now();
    const storeCode = `e2e-store-note-${stamp}`;
    const PROMPT = 'Each Store has its own value. Pick a Store to edit it.';
    const NEW_RECORD_HINT = 'Each Store has its own value. You can set it after you save.';
    const TINY_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
    );

    /** A record with a Store-scoped custom field, and the field of its page which the tests change. */
    interface StoreNoteRecord {
        name: string;
        url: (id: string) => string;
        query: string;
        field: string;
        /** Reads the changed field from the record. */
        read: (record: any) => string;
    }
    const ids: Record<string, string> = {};
    const records: StoreNoteRecord[] = [
        {
            name: 'product',
            url: id => `/products/${id}`,
            query: 'product(id: $id) { customFields { storeNote infoUrl } }',
            // Another custom field, so the page sends the `customFields` input
            field: 'Info URL',
            read: product => product.customFields.infoUrl,
        },
        {
            name: 'collection',
            url: id => `/collections/${id}`,
            query: 'collection(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: collection => collection.name,
        },
        {
            name: 'customer',
            url: id => `/customers/${id}`,
            query: 'customer(id: $id) { firstName customFields { storeNote } }',
            field: 'First name',
            read: customer => customer.firstName,
        },
        {
            name: 'stock location',
            url: id => `/stock-locations/${id}`,
            query: 'stockLocation(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: location => location.name,
        },
        {
            name: 'asset',
            url: id => `/assets/${id}`,
            query: 'asset(id: $id) { name customFields { storeNote } }',
            field: 'Display name',
            read: asset => asset.name,
        },
        {
            name: 'facet',
            url: id => `/facets/${id}`,
            query: 'facet(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: facet => facet.name,
        },
        {
            name: 'facet value',
            url: id => `/facets/${ids.facet}/values/${id}`,
            query: 'facetValue(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: value => value.name,
        },
        {
            name: 'option group',
            url: id => `/option-groups/${id}`,
            query: 'productOptionGroup(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: group => group.name,
        },
        {
            name: 'option',
            url: id => `/option-groups/${ids['option group']}/options/${id}`,
            query: 'productOption(id: $id) { name customFields { storeNote } }',
            field: 'Name',
            read: option => option.name,
        },
    ];

    let fixtures: ScopeFixtures;
    let storeId = '';
    let sellerName = '';

    const formItem = (page: Page, label: string) =>
        page.locator('[data-slot="field"]').filter({
            has: page.locator('[data-slot="field-label"]').getByText(label, { exact: true }),
        });
    const noteItem = (page: Page) => formItem(page, 'Store Note');
    const noteInput = (page: Page) => noteItem(page).getByRole('textbox');
    const storeUrl = () => new RegExp(`[?&]store=(%22)?${storeId}(%22)?(&|$)`);

    /** Reads the record in the Store. */
    async function readInStore({ query }: StoreNoteRecord, id: string) {
        const data = await fixtures.gql(`query ($id: ID!) { ${query} }`, { id }, storeCode);
        return Object.values<any>(data)[0];
    }

    async function pickStoreInPrompt(page: Page) {
        await noteItem(page).getByRole('button', { name: PROMPT }).click();
        await page.getByRole('menuitem', { name: storeCode }).click();
    }

    async function save(page: Page, button: 'Create' | 'Update', toast: string | RegExp) {
        await page.getByRole('button', { name: button, exact: true }).click();
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: toast }).first()).toBeVisible();
    }

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode, { globalCatalog: 'ALL_EXCEPT' });
        sellerName = `E2E Store Note Seller ${stamp}`;
        await fixtures.createSeller(sellerName);
        const customFields = { storeNote: 'Note in the Store' };

        const { productId, variantId } = await fixtures.createProduct(`E2E Store Note ${stamp}`);
        await fixtures.gql(
            `mutation ($product: UpdateProductInput!, $variants: [UpdateProductVariantInput!]!) {
                updateProduct(input: $product) { id }
                updateProductVariants(input: $variants) { id }
            }`,
            { product: { id: productId, customFields }, variants: [{ id: variantId, customFields }] },
            storeCode,
        );
        const { createCollection } = await fixtures.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    filters: [],
                    translations: [
                        {
                            languageCode: 'en',
                            name: `E2E Store Note ${stamp}`,
                            slug: `e2e-store-note-${stamp}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        await fixtures.gql(
            `mutation ($input: UpdateCollectionInput!) { updateCollection(input: $input) { id } }`,
            { input: { id: createCollection.id, customFields } },
            storeCode,
        );
        const { createCustomer, createStockLocation } = await fixtures.gql(
            `mutation ($customer: CreateCustomerInput!, $location: CreateStockLocationInput!) {
                createCustomer(input: $customer) { ... on Customer { id } }
                createStockLocation(input: $location) { id }
            }`,
            {
                customer: {
                    firstName: 'Store',
                    lastName: 'Note',
                    emailAddress: `store-note-${stamp}@example.com`,
                    customFields,
                },
                location: { name: `E2E Store Note ${stamp}`, customFields },
            },
            storeCode,
        );
        ids.product = productId;
        ids.variant = variantId;
        ids.collection = createCollection.id;
        ids.customer = createCustomer.id;
        ids['stock location'] = createStockLocation.id;

        await createBaseData(browser);
    });

    /** Creates a global asset, facet and option group, each with a note in the Store. */
    async function createBaseData(browser: Browser) {
        const code = `e2e-store-note-${stamp}`;
        const translations = [{ languageCode: 'en', name: code }];
        const { createFacet, createProductOptionGroup } = await fixtures.gql(
            `mutation ($facet: CreateFacetInput!, $group: CreateProductOptionGroupInput!) {
                createFacet(input: $facet) { id values { id } }
                createProductOptionGroup(input: $group) { id options { id } }
            }`,
            {
                facet: { code, isPrivate: false, translations, values: [{ code, translations }] },
                group: { code, translations, options: [{ code, translations }] },
            },
        );
        ids.facet = createFacet.id;
        ids['facet value'] = createFacet.values[0].id;
        ids['option group'] = createProductOptionGroup.id;
        ids.option = createProductOptionGroup.options[0].id;
        await fixtures.gql(
            `mutation ($product: ID!, $group: ID!) {
                addOptionGroupToProduct(productId: $product, optionGroupId: $group) { id }
            }`,
            { product: ids.product, group: ids['option group'] },
        );

        const page = await browser.newPage();
        await page.goto('/assets');
        await page
            .locator('input[type="file"]')
            .setInputFiles({ name: `${code}.png`, mimeType: 'image/png', buffer: TINY_PNG });
        await expect(page.getByRole('checkbox', { name: `Toggle selection for ${code}.png` })).toBeVisible();
        await page.close();
        const { assets } = await fixtures.gql(
            `query ($name: String!) { assets(options: { filter: { name: { eq: $name } } }) { items { id } } }`,
            { name: `${code}.png` },
        );
        ids.asset = assets.items[0].id;

        const withNote = (name: string) => ({
            id: ids[name],
            customFields: { storeNote: 'Note in the Store' },
        });
        await fixtures.gql(
            `mutation (
                $asset: UpdateAssetInput!
                $facet: UpdateFacetInput!
                $value: UpdateFacetValueInput!
                $group: UpdateProductOptionGroupInput!
                $option: UpdateProductOptionInput!
            ) {
                updateAsset(input: $asset) { id }
                updateFacet(input: $facet) { id }
                updateFacetValue(input: $value) { id }
                updateProductOptionGroup(input: $group) { id }
                updateProductOption(input: $option) { id }
            }`,
            {
                asset: withNote('asset'),
                facet: withNote('facet'),
                value: withNote('facet value'),
                group: withNote('option group'),
                option: withNote('option'),
            },
            storeCode,
        );
    }

    test.afterAll(async () => {
        await fixtures.gql(
            `mutation ($collection: ID!, $customer: ID!, $location: ID!, $asset: ID!, $facet: ID!, $group: ID!) {
                deleteCollection(id: $collection) { result }
                deleteCustomer(id: $customer) { result }
                deleteStockLocation(input: { id: $location }) { result }
                deleteAsset(input: { assetId: $asset, force: true }) { result }
                deleteFacet(id: $facet, force: true) { result }
                deleteProductOptionGroup(id: $group, force: true) { result }
            }`,
            {
                collection: ids.collection,
                customer: ids.customer,
                location: ids['stock location'],
                asset: ids.asset,
                facet: ids.facet,
                group: ids['option group'],
            },
        );
        await fixtures.cleanUp();
    });

    for (const record of records) {
        // Its own session: it works in the Store, which is deleted afterwards
        test(`updates the ${record.name} without the field, then the field in a picked Store`, async ({
            browser,
        }) => {
            const id = ids[record.name];
            const changed = `e2e-changed-${record.name.replace(' ', '-')}-${stamp}`;
            await withOwnSession(browser, async page => {
                await page.goto(record.url(id));
                await expect(noteInput(page)).toBeDisabled();
                await expect(noteItem(page).getByRole('button', { name: PROMPT })).toBeVisible();

                await formItem(page, record.field).getByRole('textbox').fill(changed);
                await save(page, 'Update', 'Successfully updated');
                const updated = await readInStore(record, id);
                expect(record.read(updated)).toBe(changed);
                expect(updated.customFields.storeNote).toBe('Note in the Store');

                await pickStoreInPrompt(page);
                await expect(page).toHaveURL(storeUrl());
                await expect(noteInput(page)).toBeEnabled();
                await expect(noteInput(page)).toHaveValue('Note in the Store');
                await expect(noteItem(page).getByTestId('store-scoped-hint')).toContainText(storeCode);
                await noteInput(page).fill('Edited note');
                await save(page, 'Update', 'Successfully updated');
                // The message of the first save may still show
                await expect
                    .poll(async () => (await readInStore(record, id)).customFields.storeNote)
                    .toBe('Edited note');
            });
        });
    }

    // The variant page has a row per Store, so it needs no picked Store
    test('saves the value of each Store on the variant page, and keeps one that a Store refuses', async ({
        browser,
    }) => {
        const readNote = async (token: string) => {
            const { productVariant } = await fixtures.gql(
                `query ($id: ID!) { productVariant(id: $id) { sku customFields { storeNote } } }`,
                { id: ids.variant },
                token,
            );
            return productVariant.customFields.storeNote;
        };
        await withOwnSession(browser, async page => {
            await page.goto(`/product-variants/${ids.variant}`);
            const block = page.getByTestId('store-custom-fields');
            await expect(block).toBeVisible({ timeout: 15_000 });
            // The field is not among the fields of the variant itself
            await expect(noteItem(page).getByRole('button', { name: PROMPT })).toHaveCount(0);
            // With many Stores, some wait behind "Show all", and each shows its values on request
            const { selling: manyStores } = await fixtures.hasManyStores(ids.variant);
            const showAll = block.locator('..').getByRole('button', { name: /^Show all \d+ Stores$/ });
            if (manyStores) {
                await showAll.click();
            } else {
                await expect(block.getByTestId(/^store-custom-fields-/).first()).toBeVisible();
                await expect(showAll).toHaveCount(0);
            }
            const note = async (code: string) => {
                const row = block.getByTestId(`store-custom-fields-${code}`);
                if (manyStores) {
                    await row.getByRole('button', { name: `Show the values of ${code}` }).click();
                }
                return row.getByRole('textbox');
            };
            const inDefaultStore = await note('default-store');
            const inStore = await note(storeCode);
            await expect(inStore).toHaveValue('Note in the Store');
            await expect(inDefaultStore).toHaveValue('');

            // The Store refuses its value, and the default Store saves its own
            await page.route('**/admin-api**', route => {
                const request = route.request();
                return request.postData()?.includes('mutation UpdateProductVariant') &&
                    request.headers()['vendure-store'] === storeId
                    ? route.fulfill({
                          json: {
                              errors: [
                                  {
                                      message: 'The Store is closed',
                                      extensions: { code: 'USER_INPUT_ERROR' },
                                  },
                              ],
                          },
                      })
                    : route.fallback();
            });
            await inDefaultStore.fill('Note in the default Store');
            await inStore.fill('Edited note');
            await page.getByRole('button', { name: 'Update', exact: true }).click();
            const row = block.getByTestId(`store-custom-fields-${storeCode}`);
            await expect(row).toContainText('Not saved. The Store is closed');
            await expect(inStore).toHaveValue('Edited note');
            await expect
                .poll(() => readNote(DEFAULT_STORE_SALES_CHANNEL_TOKEN))
                .toBe('Note in the default Store');
            expect(await readNote(storeCode)).toBe('Note in the Store');
            await saveScreenshot(page, 'variant-page-store-refuses-value');

            // Another save sends only the value that is not saved yet
            await page.unroute('**/admin-api**');
            const stores: string[] = [];
            page.on('request', request => {
                if (request.postData()?.includes('mutation UpdateProductVariant')) {
                    stores.push(request.headers()['vendure-store']);
                }
            });
            await save(page, 'Update', 'Successfully updated');
            await expect(row).not.toContainText('Not saved');
            expect(await readNote(storeCode)).toBe('Edited note');
            expect(stores).toEqual([storeId]);
        });
    });

    for (const record of records.filter(r => ['collection', 'facet', 'option group'].includes(r.name))) {
        test(`asks before a picked Store drops unsaved changes of the ${record.name}, and goes back to All Stores`, async ({
            browser,
        }) => {
            await withOwnSession(browser, async page => {
                await page.goto(record.url(ids[record.name]));
                const nameInput = formItem(page, 'Name').getByRole('textbox');
                await expect(nameInput).toHaveValue(/.+/);
                const savedName = await nameInput.inputValue();
                await nameInput.fill('Unsaved name');

                await pickStoreInPrompt(page);
                const dialog = page.getByRole('dialog', { name: 'Confirm navigation' });
                await expect(dialog).toBeVisible();
                await dialog.getByRole('button', { name: 'Cancel' }).click();
                await expect(page).not.toHaveURL(storeUrl());
                await expect(nameInput).toHaveValue('Unsaved name');

                await pickStoreInPrompt(page);
                await dialog.getByRole('button', { name: 'Confirm' }).click();
                await expect(page).toHaveURL(storeUrl());
                await expect(page.getByTestId('page-store-label')).toContainText(storeCode);
                await expect(noteInput(page)).toBeEnabled();
                await expect(nameInput).toHaveValue(savedName);

                await page.goBack();
                await expect(page).not.toHaveURL(storeUrl());
                await expect(page.getByTestId('page-store-label')).toHaveCount(0);
                await expect(noteInput(page)).toBeDisabled();
            });
        });
    }

    async function expectPageInStore(page: Page, path: string | RegExp) {
        await expect(page).toHaveURL(url =>
            typeof path === 'string' ? url.pathname.endsWith(path) : path.test(url.pathname),
        );
        await expect(page).toHaveURL(storeUrl());
        await expect(page.getByTestId('page-store-label')).toContainText(storeCode);
    }

    /** The name of a record created above, which the update tests change. */
    async function nameOf(name: string) {
        const record = records.find(r => r.name === name) as StoreNoteRecord;
        return record.read(await readInStore(record, ids[name]));
    }

    /** Creates a record with the page's "Add" link, and expects both its pages to be in the Store. */
    async function addInStore(page: Page, link: string, listPath: string, toast: string) {
        await page.getByRole('main').getByRole('link', { name: link }).click();
        await expectPageInStore(page, `${listPath}/new`);
        // The URL changes first: until the new page shows, the fields are those of the page before
        await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible();
        await formItem(page, 'Name').getByRole('textbox').fill(`E2E New In Store ${stamp}`);
        await save(page, 'Create', toast);
        await expectPageInStore(page, new RegExp(`${listPath}/(?!new)[^/]+$`));
    }

    test('keeps the picked Store between a facet and its values', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            const facetPath = `/facets/${ids.facet}`;
            await page.goto(`${facetPath}?store=${storeId}`);
            await page
                .getByRole('main')
                .getByRole('link', { name: await nameOf('facet value') })
                .click();
            await expectPageInStore(page, `${facetPath}/values/${ids['facet value']}`);

            await page
                .getByRole('navigation', { name: 'breadcrumb' })
                .getByRole('link', { name: await nameOf('facet') })
                .click();
            await expectPageInStore(page, facetPath);
            await addInStore(
                page,
                'Add facet value',
                `${facetPath}/values`,
                'Successfully created facet value',
            );
        });
    });

    test('keeps the picked Store between products, variants, option groups and options', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            const main = page.getByRole('main');
            const groupPath = `/option-groups/${ids['option group']}`;
            const groupName = await nameOf('option group');

            await page.goto(`/product-variants/${ids.variant}?store=${storeId}`);
            await main.getByRole('link', { name: groupName }).click();
            await expectPageInStore(page, groupPath);

            await main.getByRole('link', { name: `E2E Store Note ${stamp}` }).click();
            await expect(page).toHaveURL(url => url.pathname.endsWith(`/products/${ids.product}`));
            await expect(page).toHaveURL(storeUrl());

            await main.getByRole('link', { name: `Edit option group ${groupName}` }).click();
            await expectPageInStore(page, groupPath);
            await main.getByRole('link', { name: await nameOf('option') }).click();
            await expectPageInStore(page, `${groupPath}/options/${ids.option}`);

            await page.goto(`${groupPath}?store=${storeId}`);
            await addInStore(
                page,
                'Add product option',
                `${groupPath}/options`,
                'Successfully created product option',
            );
        });
    });

    test('creates a product and a collection without the field', async ({ page }) => {
        await page.goto('/products/new');
        await formItem(page, 'Product name').getByRole('textbox').fill(`E2E New Store Note ${stamp}`);
        await expect(noteInput(page)).toBeDisabled();
        await expect(noteItem(page)).toContainText(NEW_RECORD_HINT);
        await expect(noteItem(page).getByTestId('pick-a-store-prompt')).toHaveCount(0);
        await save(page, 'Create', 'Successfully created product');
        await expect(page).toHaveURL(/\/products\/(?!new)[^/?]+/);
        fixtures.products.push({ id: idOf(page) });

        // The collection's field starts with its default value, which the page must not send either
        await page.goto('/collections/new');
        await formItem(page, 'Name').getByRole('textbox').fill(`E2E New Store Note ${stamp}`);
        await expect(noteInput(page)).toBeDisabled();
        await expect(noteItem(page)).toContainText(NEW_RECORD_HINT);
        await save(page, 'Create', 'Successfully created collection');
        await expect(page).toHaveURL(/\/collections\/(?!new)[^/?]+/);
        const collectionId = idOf(page);
        const collection = await readInStore(records[1], collectionId);
        expect(collection.customFields.storeNote).toBe('Default note');
        await fixtures.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, {
            id: collectionId,
        });
    });

    test('creates a stock location of a Seller without the field, and one of a Store with it', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            const create = async (name: string) => {
                await formItem(page, 'Name').getByRole('textbox').fill(name);
                await save(page, 'Create', 'Successfully created stock location');
                await expect(page).toHaveURL(/\/stock-locations\/(?!new)[^/?]+/);
                return idOf(page);
            };
            const locationIds: string[] = [];

            await page.goto('/stock-locations/new');
            await chooseOption(page.getByRole('combobox', { name: 'Owner' }), 'A Seller');
            await page.getByRole('combobox', { name: 'Select Sellers' }).click();
            await page.getByRole('option', { name: sellerName, exact: true }).click();
            await expect(noteInput(page)).toBeDisabled();
            await expect(noteItem(page)).toContainText(NEW_RECORD_HINT);
            locationIds.push(await create(`E2E Seller Location ${stamp}`));

            await page.goto('/stock-locations/new');
            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(noteInput(page)).toBeEnabled();
            await noteInput(page).fill('Note of a new location');
            const storeLocationId = await create(`E2E Store Location ${stamp}`);
            locationIds.push(storeLocationId);
            const location = await readInStore(records[3], storeLocationId);
            expect(location.customFields.storeNote).toBe('Note of a new location');

            for (const id of locationIds) {
                await fixtures.gql(
                    `mutation ($id: ID!) { deleteStockLocation(input: { id: $id }) { result } }`,
                    { id },
                );
            }
        });
    });

    test('creates a customer with the field once its Store is picked', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await page.goto('/customers/new');
            await expect(noteInput(page)).toBeDisabled();
            await expect(noteItem(page)).toContainText(NEW_RECORD_HINT);

            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await page.getByLabel('First name').fill('New');
            await page.getByLabel('Last name').fill('Store Note');
            await page.getByLabel('Email address').fill(`new-store-note-${stamp}@example.com`);
            await noteInput(page).fill('Note of a new customer');
            await save(page, 'Create', 'Successfully created customer');
            await expect(page).toHaveURL(/\/customers\/(?!new)[^/?]+/);
            const customerId = idOf(page);
            const customer = await readInStore(records[2], customerId);
            expect(customer.customFields.storeNote).toBe('Note of a new customer');
            await fixtures.gql(`mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`, {
                id: customerId,
            });
        });
    });

    /** The id of the record whose page is open. */
    function idOf(page: Page) {
        return new URL(page.url()).pathname.split('/').pop() as string;
    }
});

// #4741 — when the form is invalid the submit button is disabled, and the page has to say why.
// Uses the `numericCode` field (pattern `^[0-9]*$`). A stored value which fails the pattern is
// simulated by rewriting the ProductDetail response, because the server rejects one on write.
test.describe('Form error summary', () => {
    const summary = (page: Page) => page.getByRole('alert').filter({ hasText: 'This cannot be saved' });

    /** Serves every ProductDetail response with an invalid `numericCode`, passing each through `edit`. */
    async function serveInvalidNumericCode(
        page: Page,
        edit: (product: any, call: number) => void = () => {},
    ) {
        let call = 0;
        await page.route('**/admin-api**', async route => {
            if (!/query ProductDetail\b/.test(route.request().postData() ?? '')) {
                return route.fallback();
            }
            const response = await route.fetch();
            const json = await response.json();
            const product = json.data?.product;
            if (product?.customFields) {
                product.customFields.numericCode = 'not-numeric';
                edit(product, call++);
            }
            await route.fulfill({ response, json });
        });
    }

    test('lists an invalid field on the create page and clears once it is fixed', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Product name', 'Form error summary test');
        await expect(dp.createButton).toBeEnabled({ timeout: 10_000 });
        await expect(summary(page)).toBeHidden();

        await dp.fillInput('Numeric Code', 'abc');
        await expect(dp.createButton).toBeDisabled();
        await expect(summary(page)).toContainText('Numeric Code: Value must match pattern: ^[0-9]*$');

        await dp.fillInput('Numeric Code', '12345');
        await expect(summary(page)).toBeHidden();
        await expect(dp.createButton).toBeEnabled();
    });

    test('lists a loaded value which fails validation before any field is touched', async ({ page }) => {
        await serveInvalidNumericCode(page);
        await goToProduct(page);

        await expect(summary(page)).toContainText('Numeric Code: Value must match pattern: ^[0-9]*$');

        // A valid edit to another field leaves Update disabled, and the reason stays on the page.
        await detailPage(page).fillInput('Product name', 'Laptop edited');
        await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeDisabled();
        await expect(summary(page)).toBeVisible();
    });

    test('lists the invalid value again after the same product is refetched', async ({ page }) => {
        // The refetch returns a different name, so react-hook-form resets the form and clears its
        // errors. The summary has to come back after that reset.
        await serveInvalidNumericCode(page, (product, call) => {
            if (call > 0) {
                product.name = 'Laptop (refetched)';
                for (const translation of product.translations ?? []) {
                    translation.name = 'Laptop (refetched)';
                }
            }
        });
        await goToProduct(page);
        await expect(summary(page)).toBeVisible();

        // Leave and re-enter: the cached product renders first, then the stale query refetches.
        // Suspense queries count as fresh for their first second, so wait that out on the list.
        // The "Products" crumb is a menu of the section's pages
        await page
            .getByRole('navigation', { name: 'breadcrumb' })
            .getByRole('button', { name: /Products/ })
            .click();
        await page.getByRole('menuitemradio', { name: 'Products', exact: true }).click();
        const lp = listPage(page);
        await lp.expectLoaded();
        await lp.search('Laptop');
        await page.waitForTimeout(1_500);
        await lp.clickEntity('Laptop');
        await expect(detailPage(page).formItem('Product name').getByRole('textbox')).toHaveValue(
            'Laptop (refetched)',
            { timeout: 10_000 },
        );
        await expect(summary(page)).toBeVisible();
    });
});

/** Opens the seeded "Laptop" product without waiting for a clean form, which an invalid value prevents. */
async function goToProduct(page: Page) {
    const lp = listPage(page);
    await lp.goto();
    await lp.expectLoaded();
    await lp.search('Laptop');
    await lp.clickEntity('Laptop');
    await expect(page).toHaveURL(/\/products\/[^/]+$/);
    await expect(detailPage(page).formItem('Product name').getByRole('textbox')).toHaveValue('Laptop', {
        timeout: 10_000,
    });
}
