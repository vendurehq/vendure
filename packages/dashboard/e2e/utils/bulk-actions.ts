import { type Page } from '@playwright/test';

/**
 * Opens the bulk actions menu of a list page. Every row's actions button is also named
 * "Actions", so the lookup is scoped to the bulk actions bar.
 */
export async function openBulkActionsMenu(page: Page) {
    await page
        .locator('[data-slot="data-table-bulk-actions"]')
        .getByRole('button', { name: 'Actions', exact: true })
        .click();
}
