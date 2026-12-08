import { expect, test } from '@playwright/test';

import { BaseListPage } from '../../page-objects/list-page.base.js';
import { ScopeFixtures, setDashboardScope } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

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

            // Select "photo" facet value and wait for the filtered results to load
            const photoItem = popover.getByRole('option', { name: 'photo' });
            await expect(photoItem).toBeVisible();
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
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                popover.getByRole('option', { name: 'electronics' }).click(),
            ]);

            // Close and reopen to access "Clear filters"
            await page.keyboard.press('Escape');

            // Reopen the filter
            await facetFilterButton.click();
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Click "Clear filters"
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                popover.getByRole('option', { name: 'Clear filters' }).click(),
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

            const popover = page.locator('[data-slot="popover-content"]');
            await expect(popover).toBeVisible({ timeout: 5_000 });

            // Type in the search box and wait for search results
            const searchInput = popover.getByPlaceholder('Search facet values...');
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
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                page.getByRole('option', { name: '20' }).click(),
            ]);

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

            // Apply the filter and wait for filtered results
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                dialog.getByRole('button', { name: 'Apply filter' }).click(),
            ]);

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
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                dialog.getByRole('button', { name: 'Apply filter' }).click(),
            ]);

            const filteredCount = await lp.getRows().count();
            expect(filteredCount).toBeLessThan(initialCount);

            // Click "Clear all" to remove the filter
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                page.getByRole('button', { name: 'Clear all' }).click(),
            ]);

            // Row count should return to the initial count
            await lp.expectRowCount(initialCount);
        });

        test('should apply a boolean filter', async ({ page }) => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.expectRowsLoaded();

            const initialCount = await lp.getRows().count();

            // Open the add filter menu and select "enabled" column
            await lp.openAddFilterMenu();
            const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
            await dropdown.getByRole('menuitem', { name: 'Enabled', exact: true }).click();

            // The filter dialog should open with boolean filter controls
            const dialog = page.locator('[role="dialog"]');
            await expect(dialog).toBeVisible();

            // Default: operator "is equal to", value "True"
            // Apply the filter as-is (enabled = true)
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                dialog.getByRole('button', { name: 'Apply filter' }).click(),
            ]);

            // All visible rows should be enabled products
            const filteredCount = await lp.getRows().count();
            expect(filteredCount).toBeGreaterThan(0);
            expect(filteredCount).toBeLessThanOrEqual(initialCount);

            // Clean up: clear the filter
            await Promise.all([
                page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
                page.getByRole('button', { name: 'Clear all' }).click(),
            ]);
        });
    });
});

// v4 Channel redesign: bulk Store listing actions with paged Store picker dialog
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
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadChannel'],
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
                await page.getByRole('button', { name: /Actions/i }).click();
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
                expect(byCode.get('__default_channel__')).toBe('LISTED');
            } finally {
                await close();
            }
        } finally {
            await fixtures.close();
        }
    });
});

// v4 Channel redesign: the Owner column and filter, shown where the server lists every owner's rows
test.describe('owners in the product list', () => {
    test("shows each product's owner in the global scope and filters by owner", async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const stamp = Date.now();
        const storeCode = `e2e-owner-list-${stamp}`;
        const productName = `E2E Store Product ${stamp}`;
        try {
            const storeId = await fixtures.createStore(storeCode);
            await fixtures.createProduct(productName, { channelToken: storeCode });
            // A separate administrator, so the scope picked here is not saved for the superadmin
            const email = await fixtures.createAdministratorWithRole(
                `e2e-owner-list-${stamp}`,
                ['ReadCatalog', 'UpdateCatalog', 'ReadSettings', 'ReadChannel'],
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

                // Switching to another Store while Owner filter is active in the URL strips the stale filter
                const otherStoreId = await fixtures.createStore(`e2e-owner-other-${stamp}`);
                const otherProductName = `E2E Other Store Product ${stamp}`;
                await fixtures.createProduct(otherProductName, {
                    channelToken: `e2e-owner-other-${stamp}`,
                });
                await setDashboardScope(page, { kind: 'STORE', storeId: otherStoreId });
                await lp.expectLoaded();
                await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toHaveCount(0);
                await expect(lp.getRows().filter({ hasText: otherProductName })).toHaveCount(1);

                // In the Store's own scope every row is the Store's or global, so there is no column
                await setDashboardScope(page, { kind: 'STORE', storeId });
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
