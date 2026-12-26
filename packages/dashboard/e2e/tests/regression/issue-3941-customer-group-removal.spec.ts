import { type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';

// Regression: https://github.com/vendurehq/vendure/issues/3941
// Fix PR: https://github.com/vendurehq/vendure/pull/4346
//
// The customer group detail page had no bulk action to remove customers from a group.
// Selecting customers and clicking "With selected" showed an empty action popup.

test.describe('Issue #3941: Customer group member removal', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/customer-groups',
            title: 'Customer Groups',
            newButtonLabel: 'New Customer Group',
        });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            // In All Stores, a new group needs a Store when there are several customer pools
            newPath: `/customer-groups/new?store=${DEFAULT_STORE_ID}`,
            pathPrefix: '/customer-groups/',
            newTitle: 'New customer group',
        });

    let groupCreated = false;

    test('should create a customer group and add a member', async ({ page }) => {
        // Create a group
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await dp.fillInput('Name', 'E2E Removal Test Group');
        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created customer group/);
        await dp.expectNavigatedToExisting();
        groupCreated = true;

        // Add a customer to the group
        await page.getByRole('combobox', { name: /Add customer/i }).click();
        await page
            .locator('[data-slot="combobox-content"]')
            .getByPlaceholder('Search customers...')
            .fill('e');
        await expect(page.getByRole('option').first()).toBeVisible({ timeout: 5_000 });
        // Wait from before the click: the add mutation can answer before the click returns
        await Promise.all([
            page.waitForResponse(resp => resp.url().includes('/admin-api') && resp.status() === 200),
            page.getByRole('option').first().click(),
        ]);

        // Verify customer appears in the members table
        const membersTable = page.getByRole('table').last();
        await expect(membersTable.getByRole('row')).toHaveCount(2, { timeout: 5_000 }); // header + 1 member
    });

    test('should remove a selected member via the "Remove from group" bulk action', async ({ page }) => {
        test.skip(!groupCreated, 'Group was not created in previous test');

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('E2E Removal Test Group');
        await expect(page).toHaveURL(/\/customer-groups\/[^/]+$/);

        const membersTable = page.getByRole('table').last();
        await expect(membersTable.getByRole('row')).toHaveCount(2, { timeout: 10_000 }); // header + 1 member

        const memberRow = membersTable.getByRole('row').nth(1);
        // The name cell of a customer without a name shows the email address too
        const memberEmail = await memberRow
            .locator('[data-column-id="emailAddress"]')
            .filter({ hasText: '@' })
            .innerText();

        await memberRow.getByRole('checkbox').click();

        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await page.locator('[role="menu"]').getByText('Remove from group', { exact: true }).click();
        await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Remove from group' }).click();

        // Singular form — asserts the message is pluralised, not "Removed 1 customers".
        await expect(page.getByText('Removed 1 customer from group')).toBeVisible({ timeout: 5_000 });
        await expect(membersTable).not.toContainText(memberEmail, { timeout: 5_000 });
    });

    test('should clean up the test customer group', async ({ page }) => {
        test.skip(!groupCreated, 'Group was not created');

        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        const row = lp.getRows().filter({ hasText: 'E2E Removal Test Group' });
        await row.getByRole('checkbox').click();
        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await page.locator('[role="menu"]').getByText('Delete', { exact: true }).click();
        await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Delete' }).click();
        await lp.expectSuccessToast();
    });
});
