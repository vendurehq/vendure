import { type Browser, expect, type Page, type Request, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { withOwnSession } from '../../utils/own-session.js';
import { expectNoOverlap, serveSettingsStore } from '../../utils/saved-views.js';
import { ScopeFixtures, setDashboardScope, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import {
    addStoreFilter,
    changeStoreFilter,
    expectNoStoreFilter,
    removeStoreFilter,
    storeFilterChip,
} from '../../utils/store-filter.js';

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

        // Click the first product's row link
        const firstProductLink = lp.getRows().first().locator('[data-slot="data-table-row-link"]').first();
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
        // Stub the `reindex` mutation to exercise the UI wiring without triggering a full
        // background reindex job during the test.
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
            // The filter has no chip until it has a value: its popup opens from the Filter menu.
            const facetFilterButton = page.locator('[data-slot="chip-edit"]', { hasText: 'Facet values' });

            // The popover should open showing facets in browse mode
            const popover = page.locator('[data-slot="combobox-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });
            await expect(popover.getByText('Facets')).toBeVisible();

            // Should show the "category" facet
            const categoryItem = popover.getByRole('option', { name: 'category' });
            await expect(categoryItem).toBeVisible();

            // Click into the "category" facet to see its values
            await categoryItem.click();

            // Should show the back button and facet values
            await expect(popover.getByRole('option', { name: 'Back' })).toBeVisible();

            // Select "photo" facet value and wait for the filtered results to load
            const photoItem = popover.getByRole('option', { name: 'photo' });
            await expect(photoItem).toBeVisible();
            // Wait for the filtered results to load
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                photoItem.click(),
            ]);

            // Close the popover by pressing Escape
            await page.keyboard.press('Escape');

            // Should show exactly the 4 products with the "photo" facet value
            await lp.expectRowCount(4);
            const expectedProducts = ['Camera Lens', 'Instant Camera', 'Slr Camera', 'Tripod'];
            for (const name of expectedProducts) {
                await expect(lp.getRows().filter({ hasText: name })).toHaveCount(1);
            }

            // The filter's chip should now show the selected facet value label
            await expect(facetFilterButton).toContainText('photo');
        });

        test('should persist facet value names after page reload', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();

            // Launch the facet filter from the unified Filter menu and select a value
            await page.getByTestId('dt-add-filter-trigger').click();
            await page.getByRole('menuitem', { name: 'Facet values' }).click();
            const facetFilterButton = page.locator('[data-slot="chip-edit"]', { hasText: 'Facet values' });

            const popover = page.locator('[data-slot="combobox-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Drill into "category" facet
            await popover.getByRole('option', { name: 'category' }).click();
            await expect(popover.getByRole('option', { name: 'Back' })).toBeVisible();

            // Select "electronics"
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                popover.getByRole('option', { name: 'electronics' }).click(),
            ]);
            await page.keyboard.press('Escape');

            // Verify the badge shows the name, not an ID
            await expect(facetFilterButton).toContainText('electronics');

            // Reload the page
            await page.reload();
            await lp.expectLoaded();

            // After reload, the filter button should still show the facet value name
            const reloadedButton = page.locator('[data-slot="chip-edit"]', { hasText: 'Facet values' });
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
            const facetFilterButton = page.locator('[data-slot="chip-edit"]', { hasText: 'Facet values' });

            const popover = page.locator('[data-slot="combobox-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });
            await popover.getByRole('option', { name: 'category' }).click();
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                popover.getByRole('option', { name: 'electronics' }).click(),
            ]);

            // Close and reopen to access "Clear filters"
            await page.keyboard.press('Escape');

            // Reopen the filter from its chip
            await facetFilterButton.click();
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Click "Clear filters"
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                popover.getByRole('button', { name: 'Clear filters' }).click(),
            ]);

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

            const popover = page.locator('[data-slot="combobox-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Type in the search box and wait for search results
            const searchInput = popover.getByPlaceholder('Search facet values...');
            // Wait for search results
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                searchInput.fill('electr'),
            ]);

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
            // The table picks the first direction from the value in the first row, and with no
            // row yet it starts descending. Click once the products are listed.
            await expect(lp.dataTable.locator('[data-slot="data-table-row-link"]').first()).toBeVisible();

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

            // Should now show more rows (seed data has 20+ products). The table keeps the old rows
            // until the new ones load, and the page size is saved by a request of its own, so wait for
            // the rows and not for a response.
            await expect.poll(() => lp.getRows().count()).toBeGreaterThan(initialCount);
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

            // Apply the filter and wait for filtered results
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                dialog.getByRole('button', { name: 'Apply filter' }).click(),
            ]);

            // Should show fewer rows than before. The response can land before the table
            // renders the new rows, so poll the count.
            await expect.poll(() => lp.getRows().count()).toBeLessThan(initialCount);
            expect(await lp.getRows().count()).toBeGreaterThan(0);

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
            await page.getByRole('button', { name: 'Clear filters' }).click();
            await clearResponse;
            await lp.expectRowCount(initialCount);
        });

        // OSS-1955. At 768px with the sidebar open, the views and the search need two lines.
        test('should keep the unsaved view actions clear of the search input at 768px', async ({ page }) => {
            await page.setViewportSize({ width: 768, height: 900 });
            await serveSettingsStore(page);
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'expanded');

            await lp.search('Camera');
            const views = page.getByTestId('dt-views-tabs');
            const save = views.getByRole('button', { name: 'Save', exact: true });
            const viewOptions = views.getByRole('button', { name: 'View options' });
            await expect(save).toBeVisible();

            for (const control of [views.getByText('Unsaved view'), save, viewOptions]) {
                await expectNoOverlap(control, lp.searchInput);
            }

            // The tab order follows the toolbar: Save, View options, Search.
            await expect(lp.searchInput).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(viewOptions).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(save).toBeFocused();

            // "View options" has a larger click area, which must not cover the edge of "Save".
            const hitTarget = await save.evaluate(button => {
                const { right, top, height } = button.getBoundingClientRect();
                const target = document.elementFromPoint(right - 1, top + height / 2);
                return target?.getAttribute('aria-label') ?? target?.textContent;
            });
            expect(hitTarget).toBe('Save');

            await save.click();
            await expect(page.getByRole('dialog').getByLabel('View Name')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(lp.searchInput).toHaveValue('Camera');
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
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                dialog.getByRole('button', { name: 'Apply filter' }).click(),
            ]);

            await expect.poll(() => lp.getRows().count()).toBeLessThan(initialCount);

            // Click "Clear filters" to remove the filter
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                page.getByRole('button', { name: 'Clear filters' }).click(),
            ]);

            // Row count should return to the initial count
            await lp.expectRowCount(initialCount);
        });

        // An applied in/notIn filter keeps its values when it is reopened and applied again
        for (const { label, column, operator, placeholder, values, reopenedValue, badge, appliedBadge } of [
            {
                label: 'ID not in',
                column: /^id$/i,
                operator: 'is not in',
                placeholder: 'Enter comma-separated IDs...',
                values: '1, 2',
                reopenedValue: /^1,\s*2$/,
                badge: /^ID not in/,
                appliedBadge: 'ID not in 1, 2',
            },
            {
                label: 'name in',
                column: /^name$/i,
                operator: 'is in',
                placeholder: 'Enter comma-separated values...',
                values: 'Laptop, Tablet',
                reopenedValue: /^Laptop,\s*Tablet$/,
                badge: /^Name in/,
                appliedBadge: 'Name in Laptop, Tablet',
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
                await expect(page.getByRole('button', { name: appliedBadge, exact: true })).toBeVisible();

                // Reopen the filter from its badge. A closing overlay takes no clicks, so wait for
                // the first dialog to leave: `dialog` must match the new one only.
                await expect(dialog).toBeHidden();
                await page.getByRole('button', { name: badge }).click();
                await expect(dialog).toBeVisible();
                await expect(dialog.getByPlaceholder(placeholder)).toHaveValue(reopenedValue);

                // Applying it again must keep the values
                await dialog.getByRole('button', { name: 'Apply filter' }).click();
                await expect(dialog).toBeHidden();
                await expect(page.getByRole('button', { name: appliedBadge, exact: true })).toBeVisible();
            });
        }
    });
});

// v4 Stores redesign: bulk Store listing actions with paged Store picker dialog
test.describe('bulk Store actions in the product list', () => {
    test('pauses a product in the second Store without pausing it in the default Store', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-bulk-pause-${stamp}`;
        const productName = `E2E Bulk Pause Product ${stamp}`;
        try {
            const secondStoreId = await fixtures.createStore(storeCode);
            const { productId } = await fixtures.createProduct(productName);
            await fixtures.gql(
                `mutation ($input: SetProductsStoreListingInput!) {
                    setProductsStoreListing(input: $input) { storeId status }
                }`,
                { input: { productIds: [productId], storeIds: [secondStoreId], status: 'LISTED' } },
            );

            const email = await fixtures.createAdministratorWithRole(
                `e2e-bulk-pause-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                const lp = new BaseListPage(page, {
                    path: '/products',
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                await lp.getRows().filter({ hasText: productName }).first().getByRole('checkbox').click();
                await page
                    .getByRole('toolbar', { name: 'Bulk actions' })
                    .getByRole('button', { name: 'Actions', exact: true })
                    .click();
                await page.getByRole('menuitem', { name: 'Pause in Store…' }).click();

                const dialog = page.getByTestId('store-picker-dialog');
                await expect(dialog).toBeVisible();
                const secondStoreOption = dialog.getByTestId(`store-picker-option-${storeCode}`);
                await expect(secondStoreOption).toBeVisible();
                await secondStoreOption.click();
                await saveScreenshot(page, 'b2-list-in-store-dialog');

                await dialog.getByTestId('store-picker-confirm').click();
                await expect(dialog).toBeHidden();
                await lp.expectSuccessToast();

                const { productStoreListings } = await fixtures.gql(
                    `query ($productId: ID!) {
                        productStoreListings(productId: $productId) {
                            items { storeCode status }
                        }
                    }`,
                    { productId },
                );
                const byCode = new Map(
                    productStoreListings.items.map((i: { storeCode: string; status: string }) => [
                        i.storeCode,
                        i.status,
                    ]),
                );
                expect(byCode.get(storeCode)).toBe('PAUSED');
                expect(byCode.get('default-store')).toBe('LISTED');
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// v4 Stores redesign: the Owner column and filter, shown where the server lists every owner's rows
test.describe('owners in the product list', () => {
    test("shows each product's owner in the global scope and filters by owner", async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-owner-list-${stamp}`;
        const productName = `E2E Store Product ${stamp}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            await fixtures.createProduct(productName, { salesChannelToken: storeCode });
            // A separate administrator, so the scope picked here is not saved for the superadmin
            const email = await fixtures.createAdministratorWithRole(
                `e2e-owner-list-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                const lp = new BaseListPage(page, {
                    path: '/products',
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await setDashboardScope(page, { kind: 'GLOBAL' });
                await lp.expectLoaded();
                await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toBeVisible();
                await saveScreenshot(page, 'b2a-product-list-all-stores');

                await lp.openAddFilterMenu();
                await page.getByRole('menuitem', { name: 'Owner', exact: true }).click();
                const filteredRequest = page.waitForRequest(req => {
                    const body = (req.postData() ?? '').replace(/\s/g, '');
                    return (
                        req.url().includes('/admin-api') &&
                        body.includes(`"ownerStoreId":{"eq":"${storeId}"}`)
                    );
                });
                await page.getByRole('option', { name: storeCode }).click();
                await filteredRequest;
                await page.keyboard.press('Escape');
                await expect(lp.getRows()).toHaveCount(1);
                await expect(lp.getRows().first()).toContainText(productName);
                await expect(lp.getRows().first()).toContainText(storeCode);
                await saveScreenshot(page, 'b2a-owner-filter');

                // A Store filter strips the Owner filter, which does not exist in a Store
                const otherStoreCode = `e2e-owner-other-${stamp}`;
                const otherStoreId = await fixtures.createStore(otherStoreCode);
                const otherProductName = `E2E Other Store Product ${stamp}`;
                await fixtures.createProduct(otherProductName, { salesChannelToken: otherStoreCode });
                await addStoreFilter(page, otherStoreCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${otherStoreId}\\b`));
                await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toHaveCount(0);
                await expect(lp.getRows().filter({ hasText: otherProductName })).toHaveCount(1);

                // In a Store every row is the Store's or global, so there is no column
                await page.goto(`/products?store=${storeId}`);
                await lp.expectLoaded();
                await lp.search(productName);
                await expect(lp.getRows().filter({ hasText: productName })).toHaveCount(1);
                await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toHaveCount(0);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-2003 — the selected products open in the price editor
test.describe('Edit prices from the product list', () => {
    const productList = (page: import('@playwright/test').Page) =>
        new BaseListPage(page, { path: '/products', title: 'Products', newButtonLabel: 'New Product' });

    test('opens the price editor on the products selected across pages', async ({ page }) => {
        const lp = productList(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.expectRowsLoaded();
        await lp.selectRows('all');
        await lp.clickNextPage();
        await lp.expectRowsLoaded();
        await lp.selectRows('all');

        const bulk = page.getByRole('toolbar', { name: 'Bulk actions' });
        const selected = Number((await bulk.getByText(/\d+ selected/).textContent())?.match(/\d+/)?.[0]);
        expect(selected).toBeGreaterThan(10);
        await bulk.getByRole('button', { name: 'Actions', exact: true }).click();
        await saveScreenshot(page, 'oss-2003-edit-prices-bulk-action');
        await page.getByRole('menuitem', { name: 'Edit prices' }).click();

        await expect(page).toHaveURL(/\/price-lists\/edit-prices\?/);
        const source = new URL(page.url()).searchParams.get('source') ?? '';
        expect(source).toMatch(/^products:/);
        // Every selected product, from both pages
        expect(source.slice('products:'.length).split(',')).toHaveLength(selected);
        await expect(page.getByTestId('price-editor')).toBeVisible();
        await expect(page.getByRole('rowheader').first()).toBeVisible();
    });

    test('is not offered to a role that cannot change prices', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-no-price-edit-${stamp}`,
                ['ReadCatalog', 'UpdateProduct', 'ReadSettings', 'ReadStore'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                const lp = productList(page);
                await lp.goto();
                await lp.expectLoaded();
                await lp.expectRowsLoaded();
                await lp.selectRows([0]);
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

// OSS-2005 — the Store filter sets the Store whose products the list shows
test.describe('the Store which sells the products of the list', () => {
    test('lists the products of the Store in the filter, while the Dashboard stays on All Stores', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const defaultStoreId = await fixtures.defaultStoreId();
            const productName = `Sold In Lamp ${suffix}`;
            await fixtures.createProduct(productName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: `/products?store=${defaultStoreId}`,
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                const rows = lp.getRows().filter({ hasText: productName });
                // The default Store does not sell the product of the other Store
                await expect(rows).toHaveCount(0);

                await expect(storeFilterChip(page)).toContainText('default-store');
                const listRequest = page.waitForRequest(
                    request =>
                        request.url().includes('/admin-api') &&
                        (request.postData() ?? '').includes('products(') &&
                        request.headers()['vendure-store'] === storeId,
                );
                await changeStoreFilter(page, storeCode);
                await listRequest;
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(rows).toHaveCount(1, { timeout: 15_000 });
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-8-products-sold-in-store');

                // Without the filter the list has every product, with the Stores that sell it
                await removeStoreFilter(page);
                await expect(page).not.toHaveURL(/[?&]store=/);
                await expect(rows).toContainText(storeCode, { timeout: 15_000 });
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — a product of the Store picked opens in that Store, and the page saves it there
    test('opens a product of the Store picked in that Store and saves it there', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-open-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Sold In Kettle ${suffix}`;
            const { productId } = await fixtures.createProduct(productName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: `/products?store=${storeId}`,
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                await lp.getRows().locator(`a[href*="/products/${productId}"]`).click();

                await expect(page).toHaveURL(
                    new RegExp(`/products/${productId}\\?(.*&)?store=${storeId}\\b`),
                );
                const enabledSwitch = page.getByTestId('product-enabled-switch').getByRole('switch');
                await expect(enabledSwitch).toBeChecked({ timeout: 15_000 });
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);

                await enabledSwitch.click();
                const [response] = await Promise.all([
                    page.waitForResponse(
                        response =>
                            response.url().includes('/admin-api') &&
                            (response.request().postData() ?? '').includes('UpdateProduct'),
                    ),
                    page.getByRole('button', { name: 'Update' }).click(),
                ]);
                // The page saves in the Store of its link
                expect(response.request().headers()['vendure-store']).toBe(storeId);
                expect((await response.json()).errors).toBeUndefined();
                await expect(enabledSwitch).not.toBeChecked();
                await saveScreenshot(page, 'oss-2005-8-product-page-in-store');
            });

            const { product } = await fixtures.gql(
                `query ($id: ID!) { product(id: $id) { enabled } }`,
                { id: productId },
                storeCode,
            );
            expect(product.enabled).toBe(false);
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — the link to a new product keeps the Store of the filter, so the product is created in
    // that Store and opens there
    test('creates a product in the Store of the filter', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-new-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Sold In Teapot ${suffix}`;

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: '/products',
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await addStoreFilter(page, storeCode);
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));

                const newProductUrl = new RegExp(`/products/new\\?(.*&)?store=${storeId}\\b`);
                await expect(lp.newButton).toHaveAttribute('href', newProductUrl);
                await lp.newButton.click();
                await expect(page).toHaveURL(newProductUrl);
                const dp = new BaseDetailPage(page, {
                    newPath: '/products/new',
                    pathPrefix: '/products/',
                    newTitle: 'New product',
                });
                await dp.expectNewPageLoaded();
                await expect(page.getByTestId('page-store-label')).toContainText(storeCode);
                await dp.fillFields([{ label: 'Product name', value: productName }]);
                await expect(dp.formItem('Slug').getByRole('textbox')).not.toHaveValue('');
                const [response] = await Promise.all([
                    page.waitForResponse(
                        response =>
                            response.url().includes('/admin-api') &&
                            (response.request().postData() ?? '').includes('CreateProduct'),
                    ),
                    dp.clickCreate(),
                ]);
                expect(response.request().headers()['vendure-store']).toBe(storeId);
                const { data } = await response.json();
                const productId = data.createProduct.id as string;
                fixtures.products.push({ id: productId, salesChannelToken: storeCode });

                // The default Store can't read the product: the page reads it in its own Store
                await expect(page).toHaveURL(
                    new RegExp(`/products/${productId}\\?(.*&)?store=${storeId}\\b`),
                );
                await expect(page.getByRole('heading', { name: productName })).toBeVisible();
                await expect(page.getByTestId('page-store-label')).toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-9b-product-created-in-store');
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — the links of the product page stay in its Store, and "Manage variants" saves there
    test('manages the variants of a product in the Store of its page', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-manage-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Sold In Carafe ${suffix}`;
            const { productId } = await fixtures.createProduct(productName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await page.goto(`/products/${productId}?store=${storeId}`);
                const label = page.getByTestId('page-store-label');
                await expect(label).toContainText(storeCode, { timeout: 15_000 });
                await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
                await saveScreenshot(page, 'oss-2005-9-product-page-store-label');
                await expect(page.getByRole('link', { name: 'Edit prices' })).toHaveAttribute(
                    'href',
                    new RegExp(`[?&]store=${storeId}\\b`),
                );

                await page.getByRole('link', { name: 'Manage variants' }).click();
                await expect(page).toHaveURL(
                    new RegExp(`/products/${productId}/variants\\?(.*&)?store=${storeId}\\b`),
                );
                await expect(label).toContainText(storeCode);
                const deleteButton = page.getByTestId('variant-delete-btn');
                await expect(deleteButton).toHaveCount(1, { timeout: 15_000 });
                await saveScreenshot(page, 'oss-2005-9-manage-variants-store-label');

                await deleteButton.click();
                const [response] = await Promise.all([
                    page.waitForResponse(
                        response =>
                            response.url().includes('/admin-api') &&
                            (response.request().postData() ?? '').includes('DeleteProductVariant'),
                    ),
                    page.getByRole('button', { name: 'Delete variant' }).click(),
                ]);
                expect(response.request().headers()['vendure-store']).toBe(storeId);
                expect((await response.json()).errors).toBeUndefined();
                await expect(deleteButton).toHaveCount(0);

                // The breadcrumb leads back to the product in the same Store
                await page
                    .getByRole('navigation', { name: 'breadcrumb' })
                    .getByRole('link', { name: productName })
                    .click();
                await expect(page).toHaveURL(
                    new RegExp(`/products/${productId}\\?(.*&)?store=${storeId}\\b`),
                );
            });

            const { product } = await fixtures.gql(
                `query ($id: ID!) { product(id: $id) { variantList { totalItems } } }`,
                { id: productId },
                storeCode,
            );
            expect(product.variantList.totalItems).toBe(0);
        } finally {
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — a bulk action reads and saves the rows in the Store which the list shows
    test('edits the facet values of a product in the Store picked', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        let facetId: string | undefined;
        const suffix = Date.now();
        const storeCode = `sold-in-facets-${suffix}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Sold In Pitcher ${suffix}`;
            const { productId } = await fixtures.createProduct(productName, { salesChannelToken: storeCode });
            const { createFacet } = await fixtures.gql(
                `mutation ($input: CreateFacetInput!) { createFacet(input: $input) { id values { id } } }`,
                {
                    input: {
                        code: `sold-in-${suffix}`,
                        isPrivate: false,
                        translations: [{ languageCode: 'en', name: `Glaze ${suffix}` }],
                        values: [
                            {
                                code: `sold-in-matt-${suffix}`,
                                translations: [{ languageCode: 'en', name: `Matt ${suffix}` }],
                            },
                        ],
                    },
                },
                storeCode,
            );
            facetId = createFacet.id;
            await fixtures.gql(
                `mutation ($input: UpdateProductInput!) { updateProduct(input: $input) { id } }`,
                { input: { id: productId, facetValueIds: [createFacet.values[0].id] } },
                storeCode,
            );

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: `/products?store=${storeId}`,
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                await lp.getRows().filter({ hasText: productName }).getByRole('checkbox').click();
                await page
                    .getByRole('toolbar', { name: 'Bulk actions' })
                    .getByRole('button', { name: 'Actions', exact: true })
                    .click();
                await page.getByRole('menuitem', { name: 'Edit facet values' }).click();

                const dialog = page.getByRole('dialog', { name: 'Edit facet values' });
                await expect(dialog.getByRole('cell', { name: productName })).toBeVisible({
                    timeout: 15_000,
                });
                await dialog
                    .getByRole('button', { name: `Remove Matt ${suffix} from Glaze ${suffix}` })
                    .click();
                const [response] = await Promise.all([
                    page.waitForResponse(
                        response =>
                            response.url().includes('/admin-api') &&
                            (response.request().postData() ?? '').includes('UpdateProducts'),
                    ),
                    dialog.getByRole('button', { name: 'Update' }).click(),
                ]);
                expect(response.request().headers()['vendure-store']).toBe(storeId);
                expect((await response.json()).errors).toBeUndefined();
                await expect(dialog).toBeHidden();
            });

            const { product } = await fixtures.gql(
                `query ($id: ID!) { product(id: $id) { facetValues { id } } }`,
                { id: productId },
                storeCode,
            );
            expect(product.facetValues).toEqual([]);
        } finally {
            if (facetId) {
                await fixtures.gql(
                    `mutation ($id: ID!) { deleteFacet(id: $id, force: true) { result } }`,
                    { id: facetId },
                    storeCode,
                );
            }
            await fixtures.cleanUp();
        }
    });

    // OSS-2005 — "Edit prices" opens the price editor in the Store whose products the list shows
    test('opens the price editor in the Store picked', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const storeCode = `sold-in-prices-${suffix}`;
            const storeId = await fixtures.createStore(storeCode);
            const productName = `Sold In Teapot ${suffix}`;
            await fixtures.createProduct(productName, { salesChannelToken: storeCode });

            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const lp = new BaseListPage(page, {
                    path: `/products?store=${storeId}`,
                    title: 'Products',
                    newButtonLabel: 'New Product',
                });
                await lp.goto();
                await lp.expectLoaded();
                await lp.search(productName);
                await lp.getRows().filter({ hasText: productName }).getByRole('checkbox').click();
                await page
                    .getByRole('toolbar', { name: 'Bulk actions' })
                    .getByRole('button', { name: 'Actions', exact: true })
                    .click();
                await page.getByRole('menuitem', { name: 'Edit prices' }).click();

                await expect(page).toHaveURL(/\/price-lists\/edit-prices\?/);
                expect(new URL(page.url()).searchParams.get('store')).toBe(storeId);
                await expect(page.getByTestId('price-editor')).toBeVisible();
                await expect(
                    page.getByRole('rowheader').filter({ hasText: productName }).first(),
                ).toBeVisible({
                    timeout: 15_000,
                });
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('offers no Store filter to a Seller', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = Date.now();
            const sellerId = await fixtures.createSeller(`Sold In Seller ${suffix}`);
            const email = await fixtures.createAdministratorWithRole(
                `sold-in-seller-${suffix}`,
                ['ReadCatalog', 'ReadProduct'],
                { kind: 'SELLER', sellerId },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/products');
                await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible({
                    timeout: 15_000,
                });
                await expectNoStoreFilter(page);
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// The list keeps its state when the user opens a product and goes back
test.describe('Back from a product to the list', () => {
    const PRODUCT_COUNT = 14;
    const rowLinks = (page: Page) => page.locator('[data-slot="data-table-row-link"]');
    const rowLink = (page: Page, name: string) => rowLinks(page).filter({ hasText: name });
    const scrollTop = (page: Page) => page.locator('main').evaluate(el => el.scrollTop);
    const isProductList = (request: Request) => /query ProductList\b/.test(request.postData() ?? '');

    /** Creates products whose names sort in the order of their numbers, and opens a page of its own. */
    async function withProducts(
        browser: Browser,
        run: (context: {
            page: Page;
            fixtures: ScopeFixtures;
            prefix: string;
            name: (n: number) => string;
        }) => Promise<void>,
    ) {
        const fixtures = await ScopeFixtures.open(browser);
        const prefix = `Back ${Date.now().toString(36)}`;
        const name = (n: number) => `${prefix} ${String(n).padStart(2, '0')}`;
        try {
            for (let n = 1; n <= PRODUCT_COUNT; n++) {
                await fixtures.createProduct(name(n));
            }
            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                await run({ page, fixtures, prefix, name });
            });
        } finally {
            await fixtures.cleanUp();
        }
    }

    const listUrl = (prefix: string, search: Record<string, string> = {}) => {
        const filters = JSON.stringify([{ id: 'name', value: { contains: prefix } }]);
        return `/products?${new URLSearchParams({ perPage: '10', sort: 'name', filters, ...search })}`;
    };

    async function openProduct(page: Page, name: string) {
        await rowLink(page, name).click();
        await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    }

    /** Holds the product list requests, or those that match, until the returned function is called. */
    async function holdProductList(page: Page, matches: (request: Request) => boolean = () => true) {
        let release = () => {};
        const released = new Promise<void>(resolve => (release = resolve));
        await page.route('**/admin-api**', async route => {
            if (isProductList(route.request()) && matches(route.request())) await released;
            await route.fallback();
        });
        return release;
    }

    async function refresh(page: Page) {
        await page.getByTestId('dt-column-settings-trigger').click();
        await page.getByTestId('dt-refresh-button').click();
    }

    /** Reports whether any frame showed `label` in `selector` together with a row of the list. */
    async function watchRowsUnder(page: Page, selector: string, label: string) {
        const watch = await page.evaluateHandle(
            ([target, text]) => {
                const state = { switched: false, rows: false };
                const check = () => {
                    if (document.querySelector(target)?.textContent?.includes(text)) {
                        state.switched = true;
                        state.rows ||= !!document.querySelector('[data-slot="data-table-row-link"]');
                    }
                };
                new MutationObserver(check).observe(document.body, {
                    subtree: true,
                    childList: true,
                    characterData: true,
                });
                return state;
            },
            [selector, label],
        );
        return () => watch.jsonValue();
    }

    test('restores search, sort, page, scroll and row focus from the cache', async ({ browser }) => {
        await withProducts(browser, async ({ page, prefix, name }) => {
            await page.setViewportSize({ width: 1280, height: 420 });
            await page.goto('/products?perPage=10&sort=name');
            const search = page.getByRole('textbox', { name: 'Search products...' });
            await search.fill(prefix);
            await expect(page).toHaveURL(url => url.searchParams.get('search') === prefix);
            await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);
            await page.getByRole('button', { name: 'Go to next page' }).click();
            await expect(rowLinks(page)).toHaveText([name(11), name(12), name(13), name(14)]);

            await rowLink(page, name(14)).scrollIntoViewIfNeeded();
            // The router saves the scroll position at most every 100 ms
            await page.waitForTimeout(300);
            const before = { url: page.url(), scroll: await scrollTop(page) };
            expect(before.scroll).toBeGreaterThan(0);
            await openProduct(page, name(14));

            const release = await holdProductList(page);
            await page.goBack();
            await expect(rowLink(page, name(14))).toBeFocused();
            await expect(rowLinks(page)).toHaveText([name(11), name(12), name(13), name(14)]);
            await expect(page.locator('main [data-slot="skeleton"], main [data-skeleton]')).toHaveCount(0);
            await expect(search).toHaveValue(prefix);
            expect(page.url()).toBe(before.url);
            expect(await scrollTop(page)).toBe(before.scroll);

            const refreshed = page.waitForResponse(response => isProductList(response.request()));
            release();
            await refreshed;
            await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);
            await expect(rowLink(page, name(14))).toBeFocused();
            expect(await scrollTop(page)).toBe(before.scroll);
        });
    });

    test('keeps the Store filter', async ({ browser }) => {
        await withProducts(browser, async ({ page, fixtures, prefix, name }) => {
            // With one Store there is no Store filter
            await fixtures.createStore(`${prefix.replace(' ', '-').toLowerCase()}-store`);
            await page.goto(listUrl(prefix));
            await addStoreFilter(page, 'default-store');
            const url = page.url();
            expect(new URL(url).searchParams.get('store')).toBeTruthy();
            await openProduct(page, name(3));

            await page.goBack();
            await expect(page).toHaveURL(url);
            await expect(storeFilterChip(page)).toContainText('default-store');
            await expect(rowLink(page, name(3))).toBeFocused();
        });
    });

    test('does not take the focus that the user moved, and gives none to a new visit', async ({
        browser,
    }) => {
        await withProducts(browser, async ({ page, prefix, name }) => {
            await page.goto(listUrl(prefix));
            await openProduct(page, name(3));
            const release = await holdProductList(page);
            await page.goBack();
            await expect(rowLink(page, name(3))).toBeFocused();
            const search = page.getByRole('textbox', { name: 'Search products...' });
            await search.focus();
            release();
            await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);
            await expect(search).toBeFocused();

            await openProduct(page, name(3));
            await page.locator('[data-slot="sidebar"] a[href$="/products"]').first().click();
            await expect(rowLinks(page).first()).toBeVisible();
            await expect(page.locator('tbody [data-slot="data-table-row-link"]:focus')).toHaveCount(0);
        });
    });

    test('shows a saved edit, and offers a retry when the refresh fails', async ({ browser }) => {
        await withProducts(browser, async ({ page, prefix, name }) => {
            await page.goto(listUrl(prefix));
            await openProduct(page, name(2));
            const edited = `${name(2)} edited`;
            await page.getByRole('textbox', { name: 'Product name' }).fill(edited);
            await page.getByRole('button', { name: 'Update' }).click();
            await expect(page.getByRole('heading', { level: 1, name: edited, exact: true })).toBeVisible();

            let failing = true;
            await page.route('**/admin-api**', route =>
                failing && isProductList(route.request())
                    ? route.fulfill({ json: { data: null, errors: [{ message: 'Refused by the test' }] } })
                    : route.fallback(),
            );
            await page.goBack();
            const warning = page.getByText("We couldn't refresh this list. Showing the previous results.");
            await expect(warning).toBeVisible();
            await expect(rowLinks(page)).toHaveCount(10);
            await expect(rowLink(page, name(2))).toBeFocused();

            failing = false;
            await page.getByRole('button', { name: 'Retry' }).click();
            await expect(warning).toBeHidden();
            await expect(rowLink(page, edited)).toBeVisible();
        });
    });

    test('focuses the row that took the place of a product that left the list', async ({ browser }) => {
        await withProducts(browser, async ({ page, prefix, name }) => {
            await page.goto(listUrl(prefix));
            await openProduct(page, name(4));
            await page.getByRole('textbox', { name: 'Product name' }).fill(`Moved ${Date.now()}`);
            await page.getByRole('button', { name: 'Update' }).click();
            await expect(page.getByRole('heading', { level: 1, name: /^Moved/ })).toBeVisible();

            await page.goBack();
            await expect(rowLink(page, name(4))).toHaveCount(0);
            await expect(rowLinks(page).nth(3)).toHaveText(name(5));
            await expect(rowLinks(page).nth(3)).toBeFocused();
        });
    });

    test('shows no rows of the Store or the language that was active before', async ({ browser }) => {
        await withProducts(browser, async ({ page, fixtures, prefix, name }) => {
            const { globalSettings } = await fixtures.gql(`query { globalSettings { availableLanguages } }`);
            const languages: string[] = globalSettings.availableLanguages;
            const setLanguages = (availableLanguages: string[]) =>
                fixtures.gql(
                    `mutation ($input: UpdateGlobalSettingsInput!) {
                        updateGlobalSettings(input: $input) { __typename }
                    }`,
                    { input: { availableLanguages } },
                );
            const storeCode = `${prefix.toLowerCase().replace(' ', '-')}-store`;
            await fixtures.createStore(storeCode);
            await setLanguages([...new Set([...languages, 'de', 'fr'])]);

            const language = page.getByTestId('content-language-menu');
            const switchLanguage = async (code: string, label: string) => {
                await language.click();
                await page.getByRole('menuitem', { name: new RegExp(`^${code}`) }).click();
                await expect(language).toContainText(label);
            };
            const switcher = page.getByTestId('scope-switcher');
            const switchToStore = async () => {
                await switcher.getByRole('button').first().click();
                await page.getByRole('textbox', { name: 'Search Stores and Sellers' }).fill(storeCode);
                await page.getByRole('menuitem', { name: storeCode }).first().click();
                await expect(switcher).toContainText(storeCode);
            };
            const skeletons = page.locator('tbody [data-slot="skeleton"]');
            const languageOf = (request: Request) => new URL(request.url()).searchParams.get('languageCode');
            const storeOf = (request: Request) => request.headers()['vendure-store'];

            try {
                // On Back, after a switch on the product page
                await page.goto(listUrl(prefix));
                await openProduct(page, name(1));
                await switchLanguage('DE', 'German');
                let release = await holdProductList(page);
                await page.goBack();
                await expect(skeletons.first()).toBeVisible();
                await expect(rowLinks(page)).toHaveCount(0);
                const reply = page.waitForResponse(response => isProductList(response.request()));
                release();
                expect(languageOf((await reply).request())).toBe('de');
                await expect(rowLink(page, name(1))).toBeVisible();

                // While the list is open
                release = await holdProductList(page, request => languageOf(request) === 'fr');
                const inFrench = await watchRowsUnder(
                    page,
                    '[data-testid="content-language-menu"]',
                    'French',
                );
                await switchLanguage('FR', 'French');
                await expect(skeletons.first()).toBeVisible();
                expect(await inFrench()).toEqual({ switched: true, rows: false });
                release();
                await expect(rowLink(page, name(1))).toBeVisible();

                // A late reply for All Stores comes after the switch to the Store, which has no products
                release = await holdProductList(page, request => !storeOf(request));
                const late = page.waitForResponse(
                    response => isProductList(response.request()) && !storeOf(response.request()),
                );
                await refresh(page);
                const inStore = await watchRowsUnder(page, '[data-testid="scope-switcher"]', storeCode);
                await switchToStore();
                await expect(skeletons).toHaveCount(0);
                await expect(rowLinks(page)).toHaveCount(0);
                release();
                await (await late).finished();
                // The page handles the late reply before the reply of a request that it sends now
                const refreshed = page.waitForResponse(
                    response => isProductList(response.request()) && !!storeOf(response.request()),
                );
                await refresh(page);
                await (await refreshed).finished();
                await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);
                await expect(rowLinks(page)).toHaveCount(0);
                expect(await inStore()).toEqual({ switched: true, rows: false });
            } finally {
                await setLanguages(languages);
            }
        });
    });

    test('asks for the rows of its own Store and language after another tab picked others', async ({
        browser,
    }) => {
        await withProducts(browser, async ({ page, prefix, name }) => {
            await page.goto(listUrl(prefix));
            await expect(rowLink(page, name(1))).toBeVisible();
            // Another tab writes both to the localStorage that the tabs share
            await page.evaluate(() => {
                const settings = JSON.parse(localStorage.getItem('vendure-user-settings') ?? '{}');
                localStorage.setItem(
                    'vendure-user-settings',
                    JSON.stringify({ ...settings, contentLanguage: 'de' }),
                );
                localStorage.setItem(
                    'vendure-active-scope',
                    JSON.stringify({ kind: 'STORE', storeId: '999' }),
                );
            });
            const reply = page.waitForResponse(response => isProductList(response.request()));
            await refresh(page);
            const request = (await reply).request();
            expect(new URL(request.url()).searchParams.get('languageCode')).toBe('en');
            const headers = Object.keys(request.headers());
            expect(headers).not.toContain('vendure-store');
            expect(headers.filter(header => header.startsWith('x-vendure-dashboard'))).toEqual([]);
            await expect(rowLinks(page)).toHaveCount(10);
        });
    });

    test('shows no rows of all Stores after a Store is picked on the product page', async ({ browser }) => {
        await withProducts(browser, async ({ page, fixtures, prefix, name }) => {
            const storeCode = `${prefix.toLowerCase().replace(' ', '-')}-store`;
            await fixtures.createStore(storeCode);
            await page.goto(listUrl(prefix));
            await expect(rowLinks(page)).toHaveCount(10);
            const allStoresUrl = page.url();
            await openProduct(page, name(1));

            const busy = page.locator('tbody[aria-busy="true"]');
            const expectNoRowsWhileHeld = async (open: () => Promise<unknown>, url: string | RegExp) => {
                const release = await holdProductList(page);
                await open();
                await expect(page).toHaveURL(url);
                await expect(busy).toHaveCount(1);
                await expect(rowLinks(page)).toHaveCount(0);
                release();
                await expect(busy).toHaveCount(0);
                await expect(rowLinks(page)).toHaveCount(0);
            };

            // The switch leaves the product page and opens the list
            await expectNoRowsWhileHeld(async () => {
                const switcher = page.getByTestId('scope-switcher');
                await switcher.getByRole('button').first().click();
                await page.getByRole('textbox', { name: 'Search Stores and Sellers' }).fill(storeCode);
                await page.getByRole('menuitem', { name: storeCode }).first().click();
                await expect(switcher).toContainText(storeCode);
            }, /\/products\?/);
            // Back past the product, to the list whose rows of all Stores are in the cache
            await expectNoRowsWhileHeld(() => page.evaluate(() => history.go(-2)), allStoresUrl);
        });
    });
});
