import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { expectPopupClosed } from '../../utils/base-ui-popups.js';
import { startInAllStores } from '../../utils/scope-fixtures.js';

// API keys have a role assignment builder and a one-time secret dialog on create,
// so they don't fit the standard CRUD factory.

test.describe('API keys', () => {
    test.describe.configure({ mode: 'serial' });

    const API_KEY_NAME = 'e2e-test-api-key';

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/api-keys',
            title: 'API Keys',
            newButtonLabel: 'New API Key',
        });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/api-keys/new',
            pathPrefix: '/api-keys/',
            newTitle: 'New API Key',
        });

    test('should display the API keys list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    // API keys are granted roles per scope via roleAssignments
    test('should create an API key with a role for all Stores', async ({ page }) => {
        await startInAllStores(page);
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', API_KEY_NAME);

        // The add row is open on a new API key, and a shared role starts on All Stores for a
        // global admin, whatever the sidebar's scope.
        // The SuperAdmin role cannot be granted to an API key, so it is not offered.
        const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
        await roleCombobox.click();
        await expect(page.getByRole('option', { name: 'RoleEditor', exact: true })).toBeVisible();
        await expect(page.getByRole('option', { name: 'SuperAdmin', exact: true })).toHaveCount(0);
        // Picking an option closes this single-select popup
        await page.getByRole('option', { name: 'RoleEditor', exact: true }).click();
        await expectPopupClosed(roleCombobox);
        await page.getByRole('button', { name: 'Assign role', exact: true }).click();
        await expect(page.getByTestId('role-assignment-row').filter({ hasText: 'RoleEditor' })).toContainText(
            'All Stores',
        );

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created API key/);

        // The key is never shown: it can be copied or downloaded once, and the dialog
        // warns before it closes without either
        const dialog = page.getByRole('dialog', { name: 'Your API key' });
        await expect(dialog).toBeVisible();
        await Promise.all([
            page.waitForEvent('download'),
            dialog.getByRole('button', { name: 'Download as .env file' }).click(),
        ]);
        await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(dialog).toBeHidden();
    });

    // The saved role assignment is listed in the role assignments table
    test('should show the assigned role when reopening the API key', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity(API_KEY_NAME);
        await expect(page).toHaveURL(/\/api-keys\/[^/]+$/);

        await expect(page.getByRole('row').filter({ hasText: 'RoleEditor' })).toBeVisible();
    });

    test('should show and save a translated custom field', async ({ page }) => {
        const openApiKey = async () => {
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.clickEntity(API_KEY_NAME);
            await expect(page).toHaveURL(/\/api-keys\/[^/]+$/);
        };
        const dp = detailPage(page);
        const usageNote = dp.formItem('Usage Note').getByRole('textbox');

        await openApiKey();
        await usageNote.fill('Used by the warehouse');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated API key/);

        await openApiKey();
        await expect(usageNote).toHaveValue('Used by the warehouse');
    });
});
