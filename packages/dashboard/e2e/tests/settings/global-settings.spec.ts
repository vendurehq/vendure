import { expect, test } from '@playwright/test';

import { LoginPage } from '../../page-objects/login-page.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// Global Settings is a single detail page (not a list) with:
// - Available languages (LanguageSelector)

test.describe('Global Settings', () => {
    test('should display the global settings page', async ({ page }) => {
        await page.goto('/global-settings');
        await expect(page.getByTestId('page-heading')).toBeVisible({
            timeout: 10_000,
        });
    });

    test('should show the settings form fields', async ({ page }) => {
        await page.goto('/global-settings');
        await expect(page.getByTestId('page-heading')).toBeVisible({
            timeout: 10_000,
        });
        await expect(page.getByText('Available languages')).toBeVisible();
        // #2908 — the inventory tracking default moved to the Channel (see channels.spec.ts)
        await expect(page.getByText('Track inventory by default')).toHaveCount(0);
        // OSS-1299 — so did the out-of-stock threshold
        await expect(page.getByText(/out of stock threshold/i)).toHaveCount(0);
    });

    test('should have an Update button', async ({ page }) => {
        await page.goto('/global-settings');
        await expect(page.getByTestId('page-heading')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByRole('button', { name: 'Update' })).toBeVisible();
    });
});

// UpdateGlobalSettings only applies to a global role assignment, so updateGlobalSettings refuses an
// administrator whose UpdateSettings is assigned in a Store. The page must not offer the update.
test.describe('Global Settings for a Store administrator', () => {
    test('does not show the Update button', async ({ page, browser }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const { stores } = await client.gql(
            `query { stores(options: { sort: { id: ASC }, take: 1 }) { items { id } } }`,
        );
        const defaultStoreId = stores.items[0].id as string;
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        const emailAddress = `store-settings-${suffix}@test.com`;
        const password = 'test-password';
        const { createRole } = await client.gql(
            `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
            {
                input: {
                    code: `store-settings-${suffix}`,
                    description: 'Store settings administrator',
                    permissions: ['ReadSettings', 'UpdateSettings'],
                },
            },
        );
        const { createAdministrator } = await client.gql(
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: 'Store',
                    lastName: 'Settings',
                    emailAddress,
                    password,
                    roleAssignments: [
                        { roleId: createRole.id, scope: { kind: 'STORE', storeId: defaultStoreId } },
                    ],
                },
            },
        );
        const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        try {
            const storePage = await context.newPage();
            const loginPage = new LoginPage(storePage);
            await loginPage.goto();
            await loginPage.login(emailAddress, password);
            await expect(storePage).not.toHaveURL(/\/login/, { timeout: 15_000 });

            await storePage.goto('/global-settings');
            await expect(storePage.getByTestId('page-heading')).toBeVisible({ timeout: 10_000 });
            await expect(storePage.getByText('Available languages')).toBeVisible();
            await expect(storePage.getByRole('button', { name: 'Update' })).toHaveCount(0);
        } finally {
            await context.close();
            await client.gql(`mutation ($ids: [ID!]!) { deleteAdministrators(ids: $ids) { result } }`, {
                ids: [createAdministrator.id],
            });
            await client.gql(`mutation ($ids: [ID!]!) { deleteRoles(ids: $ids) { result } }`, {
                ids: [createRole.id],
            });
        }
    });
});
