import { expect, test } from '@playwright/test';

// Regression: https://github.com/vendurehq/vendure/issues/4437
//
// When the sidebar is collapsed, nav items with sub-items (e.g. Catalog)
// were not accessible. The fix shows a HoverCard popover on hover so
// sub-items can still be reached.

test.describe('Issue #4437: Collapsed sidebar nav items with sub-items', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        // Wait for dashboard to fully load
        await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({ timeout: 15_000 });
    });

    test('should show hover card with sub-items when hovering collapsed nav section', async ({ page }) => {
        const sidebar = page.locator('[data-slot="sidebar"]');

        // Collapse the sidebar by clicking the trigger button
        await page.locator('[data-sidebar="trigger"]').first().click();
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        // Hover over the Products nav section (sub-items: Products, Facets, Collections).
        // The section links to its first page, so it is a link.
        const productsButton = sidebar.getByRole('link', { name: 'Products', exact: true });
        await productsButton.hover();

        // The hover card popover should appear with the section title and sub-item links
        const hoverCardContent = page.locator('[data-slot="hover-card-content"]');
        await expect(hoverCardContent).toBeVisible({ timeout: 5_000 });

        // Verify the hover card contains the section title
        await expect(hoverCardContent.getByTestId('sidebar-hover-title')).toHaveText('Products');

        // Verify sub-item links are present. The section itself links to Products,
        // so the hover card leaves that page out.
        await expect(hoverCardContent.getByRole('link', { name: 'Product Variants' })).toBeVisible();
        await expect(hoverCardContent.getByRole('link', { name: 'Facets' })).toBeVisible();
        await expect(hoverCardContent.getByRole('link', { name: 'Collections' })).toBeVisible();
    });

    test('should navigate to sub-item when clicking link in collapsed sidebar hover card', async ({
        page,
    }) => {
        const sidebar = page.locator('[data-slot="sidebar"]');

        // Collapse the sidebar
        await page.locator('[data-sidebar="trigger"]').first().click();
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        // Hover over the Products section to open the hover card
        const productsButton = sidebar.getByRole('link', { name: 'Products', exact: true });
        await productsButton.hover();

        const hoverCardContent = page.locator('[data-slot="hover-card-content"]');
        await expect(hoverCardContent).toBeVisible({ timeout: 5_000 });

        // Click the "Facets" link in the hover card
        await hoverCardContent.getByRole('link', { name: 'Facets' }).click();

        // Verify navigation occurred
        await expect(page).toHaveURL(/\/facets/, { timeout: 5_000 });
    });
});
