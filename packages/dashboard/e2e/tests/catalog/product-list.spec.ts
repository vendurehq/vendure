import { expect, test } from '@playwright/test';

import { BaseListPage } from '../../page-objects/list-page.base.js';
import { openBulkActionsMenu } from '../../utils/bulk-actions.js';
import {
    createPriceFactorFixture,
    selectAssignChannel,
    typePriceFactor,
} from '../../utils/price-factor-fixture.js';

async function openBulkAssignDialog(
    page: import('@playwright/test').Page,
    fixture: { channelCode: string; productName: string },
) {
    const lp = new BaseListPage(page, { path: '/products', title: 'Products', newButtonLabel: 'New Product' });
    await lp.goto();
    await lp.expectLoaded();
    await lp.search(fixture.productName);
    await lp.getRows().filter({ hasText: fixture.productName }).getByRole('checkbox').click();
    await openBulkActionsMenu(page);
    await page.getByRole('menuitem', { name: 'Assign to channel' }).click();
    return selectAssignChannel(page, fixture.channelCode);
}

test.describe('Product List', () => {
    const listPage = (page: import('@playwright/test').Page) =>
        new BaseListPage(page, {
            path: '/products',
            title: 'Products',
            newButtonLabel: 'New Product',
        });

    test('should display the product list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should show products in the table', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        const rows = lp.getRows();
        await expect(rows.first()).toBeVisible();
        expect(await rows.count()).toBeGreaterThan(0);
    });

    test('should navigate to product detail when clicking a product', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // Click the first product button in the table (Base UI Button renders role="button")
        const firstProductLink = lp.getRows().first().getByRole('button').first();
        await firstProductLink.click();

        await expect(page).toHaveURL(/\/products\/.+/);
    });

    test('should display "New Product" button', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        await expect(lp.newButton).toBeVisible();
    });

    // "Rebuild search index" moved from an inline action-bar button into the action bar's overflow (⋮) menu
    test('should rebuild the search index from the action bar overflow menu', async ({ page }) => {
        // The DefaultSearchPlugin (which provides the `reindex` mutation) is not loaded in the
        // e2e backend, so stub the mutation to a success response to exercise the UI wiring.
        await page.route('**/admin-api**', async route => {
            const body = route.request().postData() ?? '';
            if (body.includes('reindex')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ data: { reindex: { id: 'reindex-job-1' } } }),
                });
            } else {
                await route.fallback();
            }
        });

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // Open the action bar overflow (⋮) dropdown
        const actionBarEllipsis = page.getByTestId('action-bar-dropdown-trigger');
        await expect(actionBarEllipsis).toBeVisible({ timeout: 10_000 });
        await actionBarEllipsis.click();

        // The menu should contain the "Rebuild search index" item
        const menu = page.locator('[data-slot="dropdown-menu-content"]');
        await expect(menu).toBeVisible();
        const rebuildItem = menu.getByText('Rebuild search index');
        await expect(rebuildItem).toBeVisible();

        // Trigger it and expect the success toast
        await rebuildItem.click();
        await lp.expectSuccessToast('Search index rebuild started');
    });

    // #4393 — product list should default to sorting by updatedAt descending
    test('should apply descending updatedAt sort by default', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        const url = new URL(page.url());
        const sort = url.searchParams.get('sort');
        expect(sort).toContain('-updatedAt');
    });

    // #4408 — Facet value filter on product list
    test.describe('Facet value filter', () => {
        test('should display facets in browse mode and filter products by facet value', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Launch the "Facet values" filter from the unified Filter menu
            await page.getByTestId('dt-add-filter-trigger').click();
            await page.getByRole('menuitem', { name: 'Facet values' }).click();
            const facetFilterButton = page.getByRole('button', { name: 'Facet values' });
            await expect(facetFilterButton).toBeVisible();

            // The popover should open showing facets in browse mode
            const popover = page.locator('[data-slot="popover-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });
            await expect(popover.getByText('Facets')).toBeVisible();

            // Should show the "category" facet
            const categoryItem = popover.getByRole('option', { name: 'category' });
            await expect(categoryItem).toBeVisible();

            // Click into the "category" facet to see its values
            await categoryItem.click();

            // Should show the back button and facet values
            await expect(popover.getByRole('option', { name: 'Back' })).toBeVisible();

            // Select "photo" facet value
            const photoItem = popover.getByRole('option', { name: 'photo' });
            await expect(photoItem).toBeVisible();
            await photoItem.click();

            // Wait for the filtered results to load
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Close the popover by pressing Escape
            await page.keyboard.press('Escape');

            // Should show exactly the 4 products with the "photo" facet value
            await lp.expectRowCount(4);
            const expectedProducts = ['Camera Lens', 'Instant Camera', 'Slr Camera', 'Tripod'];
            for (const name of expectedProducts) {
                await expect(lp.getRows().filter({ hasText: name })).toHaveCount(1);
            }

            // The filter button should now show the selected facet value label
            await expect(facetFilterButton).toContainText('photo');
        });

        test('should persist facet value names after page reload', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Launch the facet filter from the unified Filter menu and select a value
            await page.getByTestId('dt-add-filter-trigger').click();
            await page.getByRole('menuitem', { name: 'Facet values' }).click();
            const facetFilterButton = page.getByRole('button', { name: 'Facet values' });

            const popover = page.locator('[data-slot="popover-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Drill into "category" facet
            await popover.getByRole('option', { name: 'category' }).click();
            await expect(popover.getByRole('option', { name: 'Back' })).toBeVisible();

            // Select "electronics"
            await popover.getByRole('option', { name: 'electronics' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);
            await page.keyboard.press('Escape');

            // Verify the badge shows the name, not an ID
            await expect(facetFilterButton).toContainText('electronics');

            // Reload the page
            await page.reload();
            await lp.expectLoaded();

            // After reload, the filter button should still show the facet value name
            const reloadedButton = page.getByRole('button', { name: /Facet values/ });
            await expect(reloadedButton).toContainText('electronics');
            // Ensure it does NOT show a numeric ID instead of the name
            await expect(reloadedButton).not.toContainText(/^\d+$/);
        });

        test('should clear facet value filter', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialRowCount = await lp.getRows().count();

            // Launch the facet filter from the unified Filter menu and select a value
            await page.getByTestId('dt-add-filter-trigger').click();
            await page.getByRole('menuitem', { name: 'Facet values' }).click();
            const facetFilterButton = page.getByRole('button', { name: 'Facet values' });

            const popover = page.locator('[data-slot="popover-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });
            await popover.getByRole('option', { name: 'category' }).click();
            await popover.getByRole('option', { name: 'electronics' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Close and reopen to access "Clear filters"
            await page.keyboard.press('Escape');

            // Reopen the filter
            await facetFilterButton.click();
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Click "Clear filters"
            await popover.getByRole('option', { name: 'Clear filters' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // The list should now show all products again
            await expect(lp.getRows()).toHaveCount(initialRowCount);
        });

        test('should search facet values by name', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Launch the facet filter from the unified Filter menu
            await page.getByTestId('dt-add-filter-trigger').click();
            await page.getByRole('menuitem', { name: 'Facet values' }).click();

            const popover = page.locator('[data-slot="popover-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Type in the search box
            const searchInput = popover.getByPlaceholder('Search facet values...');
            await searchInput.fill('electr');

            // Wait for search results
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Should show "electronics" in the search results
            await expect(popover.getByRole('option', { name: 'electronics' })).toBeVisible();
        });
    });

    // #4393 — Reset button should be visible (outside scroll area) in column settings
    test('should show the Reset button in the column settings dropdown', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // The column settings live in the table settings menu (the ⋮ trigger
        // in the data table header).
        const columnSettingsTrigger = page.getByTestId('dt-column-settings-trigger');
        await columnSettingsTrigger.click();

        const dropdownContent = page.locator('[data-slot="dropdown-menu-content"]');
        await expect(dropdownContent).toBeVisible();

        const resetItem = page.getByRole('menuitem', { name: 'Reset' });
        await expect(resetItem).toBeVisible();
    });

    test.describe('Data table features', () => {
        test('should sort by name ascending when clicking column header', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            await lp.clickColumnSort('Name');

            const url = new URL(page.url());
            const sort = url.searchParams.get('sort');
            expect(sort).toContain('name');
        });

        test('should toggle sort direction on repeated click', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // First click → ascending
            await lp.clickColumnSort('Name');
            let sort = new URL(page.url()).searchParams.get('sort');
            expect(sort).toBe('name');

            // Second click → descending
            await lp.clickColumnSort('Name');
            sort = new URL(page.url()).searchParams.get('sort');
            expect(sort).toBe('-name');
        });

        test('should navigate to page 2 via next page button', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Capture page 1 row texts
            const page1Rows = await lp.getRows().allTextContents();
            expect(page1Rows.length).toBeGreaterThan(0);

            // Navigate to page 2
            await lp.clickNextPage();

            // URL should reflect page 2
            const url = new URL(page.url());
            expect(url.searchParams.get('page')).toBe('2');

            // Page 2 rows should be different from page 1
            const page2Rows = await lp.getRows().allTextContents();
            expect(page2Rows.length).toBeGreaterThan(0);
            expect(page2Rows[0]).not.toBe(page1Rows[0]);
        });

        // #6018 — mounting a list page no longer adds a history entry, but a page change by the
        // user still does, so "back" returns to the previous page of the list
        test('should return to page 1 when going back after navigating to page 2', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            const page1Rows = await lp.getRows().allTextContents();

            await lp.clickNextPage();
            await expect(page).toHaveURL(/[?&]page=2(&|$)/);

            await page.goBack();
            await expect(page).toHaveURL(/[?&]page=1(&|$)/);
            await expect(lp.getRows().first()).toHaveText(page1Rows[0]);
        });

        test('should change rows per page', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialCount = await lp.getRows().count();
            expect(initialCount).toBeLessThanOrEqual(10);

            // Open the page size select and choose 20
            await lp.getPageSizeSelect().click();
            await page.getByRole('option', { name: '20' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Should now show more rows (seed data has 20+ products)
            const newCount = await lp.getRows().count();
            expect(newCount).toBeGreaterThan(initialCount);
        });

        test('should hide a column via column settings', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Verify the "Slug" column header is visible
            await expect(lp.dataTable.locator('thead th').filter({ hasText: 'Slug' })).toBeVisible();

            // Open column settings and uncheck the "slug" column
            await lp.openColumnSettings();
            const dropdownContent = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(dropdownContent).toBeVisible();

            const slugCheckbox = page.getByRole('menuitemcheckbox', { name: /slug/i });
            await slugCheckbox.click();

            // Close the dropdown
            await page.keyboard.press('Escape');

            // The "Slug" column should no longer be visible
            await expect(lp.dataTable.locator('thead th').filter({ hasText: 'Slug' })).toBeHidden();

            // Reset column settings to restore
            await lp.openColumnSettings();
            await page.getByRole('menuitem', { name: 'Reset' }).click();
        });

        test('should add and apply a string filter', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialCount = await lp.getRows().count();

            // Open the add filter menu
            await lp.openAddFilterMenu();
            const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
            await expect(dropdown).toBeVisible();

            // Select "name" column to filter
            await dropdown.getByRole('menuitem', { name: /name/i }).click();

            // The filter dialog should open
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible();

            // Default operator is "contains" — fill in a filter value
            await dialog.getByPlaceholder('Enter filter value...').fill('Camera');

            // Apply the filter
            await dialog.getByRole('button', { name: 'Apply filter' }).click();

            // Wait for filtered results
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Should show fewer rows than before
            const filteredCount = await lp.getRows().count();
            expect(filteredCount).toBeLessThan(initialCount);
            expect(filteredCount).toBeGreaterThan(0);

            // A filter badge should appear in the toolbar
            await expect(
                page
                    .locator('div')
                    .filter({ hasText: /name.*contains/i })
                    .first(),
            ).toBeVisible();
        });

        // #5272 — verifies that product search and column filters combine with AND semantics
        test('should keep column filters applied when a search term is entered', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            const initialCount = await lp.getRows().count();

            // Filter down to the 3 products with "Camera" in the name
            await lp.openAddFilterMenu();
            const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
            await dropdown.getByRole('menuitem', { name: /name/i }).click();

            const dialog = page.locator('[role="dialog"]');
            await dialog.getByPlaceholder('Enter filter value...').fill('Camera');
            const filterResponse = page.waitForResponse(
                resp => resp.url().includes('/admin-api') && resp.status() === 200,
            );
            await dialog.getByRole('button', { name: 'Apply filter' }).click();
            await filterResponse;
            await lp.expectRowCount(3);

            // Searching within that filter must AND the two, not OR them
            await lp.search('Lens');
            await lp.expectRowCount(1);
            await expect(lp.getRows().filter({ hasText: 'Camera Lens' })).toHaveCount(1);
            await expect(lp.getRows().filter({ hasText: 'Instant Camera' })).toHaveCount(0);

            // Clearing the search must restore the filtered set
            await lp.clearSearch();
            await lp.expectRowCount(3);

            // Clearing the filter must restore the initial set
            const clearResponse = page.waitForResponse(
                resp => resp.url().includes('/admin-api') && resp.status() === 200,
            );
            await page.getByRole('button', { name: 'Clear all' }).click();
            await clearResponse;
            await lp.expectRowCount(initialCount);
        });

        test('should clear an applied filter via the clear all button', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialCount = await lp.getRows().count();

            // Apply a filter first
            await lp.openAddFilterMenu();
            const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
            await dropdown.getByRole('menuitem', { name: /name/i }).click();

            const dialog = page.locator('[role="dialog"]');
            await dialog.getByPlaceholder('Enter filter value...').fill('Camera');
            await dialog.getByRole('button', { name: 'Apply filter' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            const filteredCount = await lp.getRows().count();
            expect(filteredCount).toBeLessThan(initialCount);

            // Click "Clear all" to remove the filter
            await page.getByRole('button', { name: 'Clear all' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // Row count should return to the initial count
            await lp.expectRowCount(initialCount);
        });

        // Reopening an applied in/notIn filter crashed the ID filter ("split is not a function"),
        // and applying a reopened string filter again sent an empty list
        for (const { label, column, operator, placeholder, values, reopenedValue, badge, appliedBadge } of [
            {
                label: 'ID not in',
                column: /^id$/i,
                operator: 'is not in',
                placeholder: 'Enter comma-separated IDs...',
                values: '1, 2',
                reopenedValue: /^1,\s*2$/,
                badge: /^ID not in/,
                appliedBadge: 'ID not in [ 1 2 ]',
            },
            {
                label: 'name in',
                column: /^name$/i,
                operator: 'is in',
                placeholder: 'Enter comma-separated values...',
                values: 'Laptop, Tablet',
                reopenedValue: /^Laptop,\s*Tablet$/,
                badge: /^Name in/,
                appliedBadge: 'Name in [ Laptop Tablet ]',
            },
        ]) {
            test(`should keep the values of an applied ${label} filter when it is reopened`, async ({
                page,
            }) => {
                const lp = listPage(page);
                await lp.goto();
                await lp.expectLoaded();
                await lp.expectRowsLoaded();

                await lp.openAddFilterMenu();
                const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
                await dropdown.getByRole('menuitem', { name: column }).click();

                const dialog = page.locator('[role="dialog"]');
                await dialog.getByRole('combobox').click();
                await page.getByRole('option', { name: operator, exact: true }).click();
                await dialog.getByPlaceholder(placeholder).fill(values);
                const filterResponse = page.waitForResponse(
                    resp => resp.url().includes('/admin-api') && resp.status() === 200,
                );
                await dialog.getByRole('button', { name: 'Apply filter' }).click();
                await filterResponse;

                // Reopen the filter from its badge
                await page.getByRole('button', { name: badge }).click();
                await expect(dialog).toBeVisible();
                await expect(dialog.getByPlaceholder(placeholder)).toHaveValue(reopenedValue);

                // Applying it again must keep the values
                const reapplyResponse = page.waitForResponse(
                    resp => resp.url().includes('/admin-api') && resp.status() === 200,
                );
                await dialog.getByRole('button', { name: 'Apply filter' }).click();
                await reapplyResponse;
                await expect(page.getByRole('button', { name: appliedBadge, exact: true })).toBeVisible();
            });
        }

        test('should apply a boolean filter', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialCount = await lp.getRows().count();

            // Open the add filter menu and select "enabled" column
            await lp.openAddFilterMenu();
            const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
            await dropdown.getByRole('menuitem', { name: /enabled/i }).click();

            // The filter dialog should open with boolean filter controls
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible();

            // Default: operator "is equal to", value "True"
            // Apply the filter as-is (enabled = true)
            await dialog.getByRole('button', { name: 'Apply filter' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);

            // All visible rows should be enabled products
            const filteredCount = await lp.getRows().count();
            expect(filteredCount).toBeGreaterThan(0);
            expect(filteredCount).toBeLessThanOrEqual(initialCount);

            // Clean up: clear the filter
            await page.getByRole('button', { name: 'Clear all' }).click();
            await page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200);
        });
    });

    // #5950 — the price conversion factor must accept values typed after clearing the field
    test('should assign products to a channel with a typed price conversion factor', async ({ page }) => {
        const fixture = await createPriceFactorFixture(page, 'list');
        try {
            const dialog = await openBulkAssignDialog(page, fixture);
            const factor = dialog.getByRole('spinbutton');
            await expect(factor).toHaveValue('1');
            await factor.clear();
            await expect(factor).toHaveValue('');
            await factor.pressSequentially('0.5');
            await expect(factor).toHaveValue('0.5');

            await dialog.getByRole('button', { name: 'Assign' }).click();
            await listPage(page).expectSuccessToast();
            expect(await fixture.priceInChannel()).toBe(500);
        } finally {
            await fixture.cleanup();
        }
    });

    // #5950 — an invalid price conversion factor must block Assign instead of sending a factor of 1
    test('should block Assign while the price conversion factor is invalid', async ({ page }) => {
        const fixture = await createPriceFactorFixture(page, 'list-invalid');
        try {
            const dialog = await openBulkAssignDialog(page, fixture);
            const assign = dialog.getByRole('button', { name: 'Assign' });

            // Negative, and unparseable (reported by the browser as an empty value)
            for (const text of ['-1', '1e']) {
                const factor = await typePriceFactor(dialog, text);
                await expect(factor).toHaveAttribute('aria-invalid', 'true');
                await expect(assign).toBeDisabled();
            }

            // An empty field falls back to the default of 1
            const factor = dialog.getByRole('spinbutton');
            await factor.clear();
            await expect(factor).toHaveAttribute('aria-invalid', 'false');
            await expect(assign).toBeEnabled();

            // A factor of 0 is honoured, as in the Admin API
            await typePriceFactor(dialog, '0');
            await expect(assign).toBeEnabled();
            await assign.click();
            await listPage(page).expectSuccessToast();
            expect(await fixture.priceInChannel()).toBe(0);
        } finally {
            await fixture.cleanup();
        }
    });
});
