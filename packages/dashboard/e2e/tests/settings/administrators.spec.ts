import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { expectPopupClosed, expectPopupOpen } from '../../utils/base-ui-popups.js';
import { openBulkActionsMenu } from '../../utils/bulk-actions.js';
import { ScopeFixtures, startInDefaultStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// Administrators have a password field and a role assignment builder
// that don't fit the standard CRUD factory, so we use custom tests.

test.describe('Administrators', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/administrators',
            title: 'Administrators',
            newButtonLabel: 'New Administrator',
        });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/administrators/new',
            pathPrefix: '/administrators/',
            newTitle: 'New administrator',
        });

    test('should display the administrators list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should show the superadmin', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'Super Admin' }).first()).toBeVisible();
    });

    test('should navigate to administrator detail', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('Super Admin');
        await expect(page).toHaveURL(/\/administrators\/[^/]+$/);
    });

    test('should create a new administrator', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('First name', 'Test');
        await dp.fillInput('Last name', 'Admin');
        await dp.fillInput('Email Address or identifier', 'test-admin@example.com');
        await page.getByText('Set a password now').click();
        await dp.fillPassword('Password', 'test123456');
        await page.locator('#confirm-password').fill('test123456');

        // The add row is open on a new administrator. Picking the SuperAdmin role picks its only
        // scope, all Stores. The role picker is a single select, which closes itself on selection
        const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
        await roleCombobox.click();
        await page.getByRole('option', { name: 'SuperAdmin', exact: true }).click();
        await expectPopupClosed(roleCombobox);
        await expect(page.getByRole('combobox', { name: 'Scope' })).toHaveValue('GLOBAL');
        await page.getByRole('button', { name: 'Assign role', exact: true }).click();
        await expect(page.getByTestId('role-assignment-row').filter({ hasText: 'SuperAdmin' })).toContainText(
            'All Stores',
        );

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created administrator/);
        await dp.expectNavigatedToExisting();
    });

    test('should find the created administrator in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'Test Admin' }).first()).toBeVisible();
    });

    test('should navigate to administrator detail page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('Test Admin');
        await expect(page).toHaveURL(/\/administrators\/[^/]+$/);
    });

    test('should update the administrator', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('Test Admin');
        await expect(page).toHaveURL(/\/administrators\/[^/]+$/);

        const dp = detailPage(page);
        await dp.fillInput('First name', 'Updated');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated administrator/);
    });

    test('should show updated name in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'Updated Admin' }).first()).toBeVisible();
    });

    // OSS-1878 — an administrator can be disabled from the detail page, and the list shows it
    test('should disable the administrator and show it in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'Updated Admin' }).first()).toContainText('Active');
        await lp.clickEntity('Updated Admin');
        await expect(page).toHaveURL(/\/administrators\/[^/]+$/);

        const dp = detailPage(page);
        await expect(dp.formItem('Enabled').getByRole('switch')).toBeChecked();
        await dp.toggleSwitch('Enabled', false);
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated administrator/);

        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'Updated Admin' }).first()).toContainText('Disabled');
    });

    // OSS-1878 — the enabled toggle is disabled on your own account
    test('should not offer to disable your own account', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('Super Admin');
        await expect(page).toHaveURL(/\/administrators\/[^/]+$/);

        const enabledSwitch = detailPage(page).formItem('Enabled').getByRole('switch');
        await expect(enabledSwitch).toBeChecked();
        await expect(enabledSwitch).toBeDisabled();
        await expect(page.getByText('You cannot disable your own account')).toBeVisible();
    });

    test('should bulk-delete administrators', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // Select the test admin row (not the first row which is the superadmin)
        const testAdminRow = lp.getRows().filter({ hasText: 'Updated Admin' });
        await testAdminRow.getByRole('checkbox').click();
        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await page.locator('[role="menu"]').getByText('Delete', { exact: true }).click();
        await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Delete' }).click();
        await lp.expectSuccessToast();

        // Verify the admin is gone
        await expect(lp.getRows().filter({ hasText: 'Updated Admin' })).toHaveCount(0);
    });

    // #6287 — invite administrators by email instead of setting their password
    test.describe('Invites', () => {
        const inviteeEmail = 'invited-admin@example.com';

        async function inviteAdministrator(page: Page, emailAddress: string, lastName: string) {
            const dp = detailPage(page);
            await dp.gotoNew();
            await dp.expectNewPageLoaded();
            await dp.fillInput('First name', 'Ana');
            await dp.fillInput('Last name', lastName);
            await dp.fillInput('Email Address or identifier', emailAddress);
            const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
            await roleCombobox.click();
            await page.getByRole('option', { name: 'SuperAdmin', exact: true }).click();
            await expectPopupClosed(roleCombobox);
            await page.getByRole('button', { name: 'Assign role', exact: true }).click();

            await page.getByText('Email them an invite link').click();
            await expect(page.locator('input[type="password"]')).toHaveCount(0);

            await page.getByRole('button', { name: 'Send invite' }).click();
            await dp.expectSuccessToast(`Invite sent to ${emailAddress}`);
            await expect(page).toHaveURL(/\/administrators(\?|$)/);
        }

        /**
         * Invites an administrator through the Admin API, so that a test does not depend on an
         * invitee which another test created.
         */
        async function inviteAdministratorThroughApi(page: Page, emailAddress: string, lastName: string) {
            const client = new VendureAdminClient(page);
            await client.login();
            const { roles } = await client.gql(
                `query { roles(options: { filter: { code: { eq: "__super_admin_role__" } } }) { items { id } } }`,
            );
            await client.gql(
                `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
                { input: { firstName: 'Ana', lastName, emailAddress, roleIds: [roles.items[0].id] } },
            );
            return client;
        }

        test('creating an administrator with the invite option sends an invite', async ({ page }) => {
            await inviteAdministrator(page, inviteeEmail, 'Novak');

            const lp = listPage(page);
            const row = lp.getRows().filter({ hasText: 'Ana Novak' }).first();
            await expect(row.getByText(/Invited/)).toBeVisible();
            await expect(row.getByRole('button', { name: 'Resend', exact: true })).toBeVisible();
            await expect(row.getByRole('button', { name: 'Revoke', exact: true })).toBeVisible();
            await expect(lp.getRows().filter({ hasText: 'Super Admin' }).getByText('Active')).toBeVisible();
        });

        test('an invited administrator shows the invite card and no password field', async ({ page }) => {
            const cardInviteeEmail = 'card-admin@example.com';
            await inviteAdministratorThroughApi(page, cardInviteeEmail, 'Card');
            const lp = listPage(page);
            await lp.goto();
            await lp.expectLoaded();
            await lp.clickEntity('Ana Card');

            await expect(page.getByText("hasn't accepted the invite yet")).toBeVisible();
            await expect(page.locator('input[type="password"]')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Resend invite' })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Revoke invite' })).toBeVisible();

            await page.getByRole('button', { name: 'Resend invite' }).click();
            await detailPage(page).expectSuccessToast(`Invite sent to ${cardInviteeEmail}`);
        });

        test('revoking an invite deletes the administrator', async ({ page }) => {
            await inviteAdministrator(page, 'revoked-admin@example.com', 'Revoked');

            const lp = listPage(page);
            const row = lp.getRows().filter({ hasText: 'Ana Revoked' }).first();
            await row.getByRole('button', { name: 'Revoke', exact: true }).click();
            await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Revoke invite' }).click();
            await lp.expectSuccessToast('Invite revoked');
            await expect(lp.getRows().filter({ hasText: 'Ana Revoked' })).toHaveCount(0);
        });

        test.describe('accepting', () => {
            test.use({ storageState: { cookies: [], origins: [] } });

            test('the invitee sets a password through the invite link and is signed in', async ({ page }) => {
                const acceptingInviteeEmail = 'accepting-admin@example.com';
                const client = await inviteAdministratorThroughApi(page, acceptingInviteeEmail, 'Accepting');
                // The mailbox plugin stores the token when the event arrives, after the mutation returns
                let token = '';
                await expect
                    .poll(async () => {
                        const data = await client.gql(
                            `query ($emailAddress: String!) { e2eAdministratorInviteToken(emailAddress: $emailAddress) }`,
                            { emailAddress: acceptingInviteeEmail },
                        );
                        token = data.e2eAdministratorInviteToken ?? '';
                        return token;
                    })
                    .not.toBe('');

                await page.goto(`/accept-invite?token=${encodeURIComponent(token)}`);
                await expect(page.getByText('Set up your account')).toBeVisible();
                await expect(page.getByLabel('Email address')).toHaveValue(acceptingInviteeEmail);

                await page.getByLabel('Password', { exact: true }).fill('invitee-password-1');
                await page.getByLabel('Confirm password').fill('invitee-password-1');
                // Accepting uses the token up, so signing in afterwards must not show the invalid link page
                await page.evaluate(() => {
                    const observer = new MutationObserver(() => {
                        if (document.body.innerText.includes('This invite link is invalid or has expired')) {
                            document.body.dataset.invalidInviteShown = 'true';
                        }
                    });
                    observer.observe(document.body, { subtree: true, childList: true });
                });
                await page.getByRole('button', { name: 'Set password and sign in' }).click();
                await expect(page).not.toHaveURL(/accept-invite/, { timeout: 10_000 });
                await expect(page).not.toHaveURL(/login/);
                expect(await page.evaluate(() => document.body.dataset.invalidInviteShown)).toBeUndefined();

                // The link works only once
                await page.context().clearCookies();
                await page.evaluate(() => localStorage.clear());
                await page.goto(`/accept-invite?token=${encodeURIComponent(token)}`);
                await expect(page.getByText('This invite link is invalid or has expired')).toBeVisible();
            });

            test('an invalid invite link shows the invalid link page', async ({ page }) => {
                await page.goto('/accept-invite?token=invalid-token');
                await expect(page.getByText('This invite link is invalid or has expired')).toBeVisible();
                await expect(page.getByRole('link', { name: 'Back to sign in' })).toBeVisible();
                await expect(page.getByRole('button', { name: /request a new/i })).toHaveCount(0);
            });

            test('the accept page without a token shows the invalid link page', async ({ page }) => {
                await page.goto('/accept-invite');
                await expect(page.getByText('This invite link is invalid or has expired')).toBeVisible();
            });
        });
    });
});

// Role assignments at marketplace scale: an administrator holding one role in many Stores.
// The role picker with more than 100 roles is tested at the end of roles.spec.ts.
test.describe('Administrator role assignments at scale', () => {
    test.describe.configure({ mode: 'serial' });

    const STORE_COUNT = 14;
    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const roleDescription = `E2E many-store role ${suffix}`;
    const storeCodes = Array.from(
        { length: STORE_COUNT },
        (_, i) => `scale-${suffix}-${String(i + 1).padStart(2, '0')}`,
    );
    let fixtures: ScopeFixtures;
    let administratorId = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const storeIds: string[] = [];
        for (const code of storeCodes) {
            storeIds.push(await fixtures.createStore(code));
        }
        // A shared role (created in the default Store), so it can be granted in every Store
        const roleId = await fixtures.createRole({
            code: `e2e-many-stores-${suffix}`,
            description: roleDescription,
            permissions: ['ReadCatalog'],
        });
        administratorId = await fixtures.createAdministrator(
            `scale-${suffix}`,
            storeIds.map(storeId => ({ roleId, scope: { kind: 'STORE', storeId } })),
        );
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    // The sidebar is on the default Store, which must not pick the scope of an assignment
    test.beforeEach(async ({ page, browser }) => {
        await startInDefaultStore(page, browser);
    });

    const roleRow = (page: Page) =>
        page.getByTestId('role-assignment-row').filter({ hasText: roleDescription });

    test('shows a role held in many Stores as one row with collapsible scopes', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        const row = roleRow(page);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(`${STORE_COUNT} scopes`);
        // 12 chips are shown, the rest collapse
        await expect(row.getByText(storeCodes[STORE_COUNT - 1])).toHaveCount(0);
        await row.getByRole('button', { name: '+2 more' }).click();
        await expect(row.getByText(storeCodes[STORE_COUNT - 1])).toBeVisible();
    });

    test('filters the assignments by scope', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        await page.getByRole('textbox', { name: 'Filter role assignments' }).fill(storeCodes[4]);
        const row = roleRow(page);
        await expect(row).toContainText(`1 of ${STORE_COUNT} scopes`);
        await expect(row.getByText(storeCodes[4])).toBeVisible();
        await expect(row.getByText(storeCodes[5])).toHaveCount(0);
    });

    test('shows the effective permissions of a scope clicked in the table', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        await roleRow(page).getByRole('button', { name: storeCodes[2], exact: true }).click();
        const panel = page.getByTestId('effective-permissions');
        await expect(panel.getByRole('combobox', { name: 'Select items' })).toHaveValue(storeCodes[2]);
    });

    test('pages through the Stores in the scope picker', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        // The add row is hidden until "Add role" is clicked, and Cancel hides it again
        await expect(page.getByRole('combobox', { name: 'Select a role' })).toHaveCount(0);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page.getByRole('combobox', { name: 'Select a role' })).toHaveCount(0);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        await pickRole(page, roleDescription);
        // A shared role starts on all Stores for a global admin
        await page.getByRole('combobox', { name: 'Scope' }).selectOption('STORE');
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        // The search goes to the server, so a Store past the first page is found
        await page.getByPlaceholder('Search Stores...').fill(storeCodes[STORE_COUNT - 1]);
        await expect(page.getByRole('option', { name: storeCodes[STORE_COUNT - 1] })).toBeVisible();
        await expect(page.getByRole('option', { name: storeCodes[0] })).toHaveCount(0);
    });

    test('searches the scope switcher', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        await page.getByTestId('scope-switcher').getByRole('button').first().click();
        const switcherMenu = page.locator('[data-slot="dropdown-menu-content"]');
        await expect(switcherMenu).toBeVisible();
        await switcherMenu.getByRole('textbox', { name: 'Search Stores and Sellers' }).fill(storeCodes[7]);
        await expect(switcherMenu.getByRole('menuitem', { name: storeCodes[7] })).toBeVisible();
        await expect(switcherMenu.getByRole('menuitem', { name: storeCodes[8] })).toHaveCount(0);
    });

    test('removes a role from all its scopes after confirmation', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        await roleRow(page).getByRole('button', { name: 'Remove from all scopes' }).click();
        await page
            .locator('[role="alertdialog"]')
            .getByRole('button', { name: 'Remove', exact: true })
            .click();
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Role removed' })).toBeVisible();
        await expect(roleRow(page)).toHaveCount(0);
    });
});

// A role can be assigned globally (all Stores), in a Store, or for a Seller
test.describe('Administrator role assignment scopes', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const roleDescription = `E2E scoped role ${suffix}`;
    const storeCode = `scope-store-${suffix}`;
    const sellerName = `E2E Seller ${suffix}`;
    let fixtures: ScopeFixtures;
    let administratorId = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        await fixtures.createStore(storeCode);
        await fixtures.createSeller(sellerName);
        await fixtures.createRole({
            code: `e2e-scoped-${suffix}`,
            description: roleDescription,
            permissions: ['ReadCatalog', 'ReadOrder'],
        });
        administratorId = await fixtures.createAdministrator(`scopes-${suffix}`, []);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    // The sidebar is on the default Store, which must not pick the scope of an assignment
    test.beforeEach(async ({ page, browser }) => {
        await startInDefaultStore(page, browser);
    });

    const roleRow = (page: Page) =>
        page.getByTestId('role-assignment-row').filter({ hasText: roleDescription });
    const scopeSelect = (page: Page) => page.getByRole('combobox', { name: 'Scope' });

    async function openAddRow(page: Page) {
        await page.goto(`/administrators/${administratorId}`);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        await pickRole(page, roleDescription);
    }

    async function assign(page: Page) {
        await page.getByRole('button', { name: 'Assign role', exact: true }).click();
        await expect(
            page.locator('[data-sonner-toast]').filter({ hasText: 'Role assigned' }).first(),
        ).toBeVisible();
    }

    test('assigns a role for all Stores', async ({ page }) => {
        await openAddRow(page);
        await scopeSelect(page).selectOption('GLOBAL');
        await expect(
            page.getByText('Every Store and every Seller, including those created later.'),
        ).toBeVisible();
        await assign(page);
        await expect(roleRow(page).getByTestId('role-assignment-scope')).toHaveText(['All Stores']);
    });

    test('assigns a role in a second Store', async ({ page }) => {
        await openAddRow(page);
        await expect(scopeSelect(page)).toHaveValue('GLOBAL');
        await scopeSelect(page).selectOption('STORE');
        await expect(page.getByRole('button', { name: 'Remove default-store' })).toHaveCount(0);
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        await page.getByPlaceholder('Search Stores...').fill(storeCode);
        // The search is debounced, so wait for the unfiltered page of Stores to go
        await expect(page.getByRole('option', { name: /^scale-/ })).toHaveCount(0);
        await page.getByRole('option', { name: storeCode }).click();
        await saveScreenshot(page, 'c1-scope-picker-store');
        await page.keyboard.press('Escape');
        await assign(page);
        await expect(roleRow(page).getByTestId('role-assignment-scope')).toHaveText([
            'All Stores',
            storeCode,
        ]);
    });

    test('assigns a role for a Seller', async ({ page }) => {
        await openAddRow(page);
        await scopeSelect(page).selectOption('SELLER');
        await page.getByRole('combobox', { name: 'Select Sellers' }).click();
        await page.getByPlaceholder('Search Sellers...').fill(sellerName);
        await expect(page.getByRole('option', { name: 'Default Seller' })).toHaveCount(0);
        await page.getByRole('option', { name: sellerName }).click();
        await saveScreenshot(page, 'c1-scope-picker-seller');
        await page.keyboard.press('Escape');
        await assign(page);
        await expect(roleRow(page).getByTestId('role-assignment-scope')).toHaveText([
            'All Stores',
            storeCode,
            sellerName,
        ]);
        await expect(roleRow(page)).toContainText('3 scopes');
        await saveScreenshot(page, 'c1-assignments-table');
    });

    test('shows the effective permissions at each scope', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        const panel = page.getByTestId('effective-permissions');
        // With a few scopes, the scope picker is a plain select that shows the picked label
        const scopePicker = panel.getByRole('combobox');
        await expect(scopePicker).toContainText('All Stores');
        await roleRow(page).getByRole('button', { name: sellerName, exact: true }).click();
        await expect(scopePicker).toContainText(sellerName);
        await expect(panel).toContainText('ReadOrder');
        await saveScreenshot(page, 'c1-effective-permissions');
    });

    test('removes the role at one scope only', async ({ page }) => {
        await page.goto(`/administrators/${administratorId}`);
        await page.getByRole('button', { name: `Remove ${roleDescription} at ${storeCode}` }).click();
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Role removed' })).toBeVisible();
        await expect(roleRow(page).getByTestId('role-assignment-scope')).toHaveText([
            'All Stores',
            sellerName,
        ]);
    });
});

// An administrator with Store roles only can grant a role only where they hold all its
// permissions, and never for all Stores
test.describe('Role assignment scopes for a Store administrator', () => {
    test.describe.configure({ mode: 'serial' });
    // Signs in as the Store administrator, not as the superadmin
    test.use({ storageState: { cookies: [], origins: [] } });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const storeA = `limited-a-${suffix}`;
    const storeB = `limited-b-${suffix}`;
    const storeC = `limited-c-${suffix}`;
    const orderRole = `E2E order reader ${suffix}`;
    const catalogRole = `E2E catalog reader ${suffix}`;
    const email = `limited-${suffix}@test.com`;
    let fixtures: ScopeFixtures;
    let targetId = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const storeAId = await fixtures.createStore(storeA);
        const storeBId = await fixtures.createStore(storeB);
        // A Store the administrator has no role in
        await fixtures.createStore(storeC);
        const toolsRoleId = await fixtures.createRole({
            code: `e2e-admin-tools-${suffix}`,
            description: `E2E admin tools ${suffix}`,
            permissions: ['ReadAdministrator', 'UpdateAdministrator', 'ReadCatalog'],
        });
        const ordersRoleId = await fixtures.createRole({
            code: `e2e-orders-${suffix}`,
            description: `E2E orders ${suffix}`,
            permissions: ['ReadOrder'],
        });
        // Grantable in Store B, where the administrator also reads orders, but not in Store A
        await fixtures.createRole({
            code: `e2e-order-reader-${suffix}`,
            description: orderRole,
            permissions: ['ReadCatalog', 'ReadOrder'],
        });
        // Grantable in Store A and Store B
        await fixtures.createRole({
            code: `e2e-catalog-reader-${suffix}`,
            description: catalogRole,
            permissions: ['ReadCatalog'],
        });
        await fixtures.createAdministrator(`limited-${suffix}`, [
            { roleId: toolsRoleId, scope: { kind: 'STORE', storeId: storeAId } },
            { roleId: toolsRoleId, scope: { kind: 'STORE', storeId: storeBId } },
            { roleId: ordersRoleId, scope: { kind: 'STORE', storeId: storeBId } },
        ]);
        targetId = await fixtures.createAdministrator(`limited-target-${suffix}`, [
            { roleId: toolsRoleId, scope: { kind: 'STORE', storeId: storeAId } },
        ]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    test('offers a role only in the Stores where the administrator holds its permissions', async ({
        page,
    }) => {
        await page.goto('/login');
        await page.getByPlaceholder('Email').fill(email);
        await page.getByPlaceholder('Password').fill('test-password');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });

        await page.goto(`/administrators/${targetId}`);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        await pickRole(page, orderRole);
        const scopeSelect = page.getByRole('combobox', { name: 'Scope' });
        await expect(scopeSelect).toHaveValue('STORE');
        await expect(scopeSelect.locator('option[value="GLOBAL"]')).toBeDisabled();
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        const refused = page.getByRole('option', { name: new RegExp(storeA) });
        await expect(refused).toContainText('You do not hold every permission of the role here');
        await expect(refused).toHaveAttribute('aria-disabled', 'true');
        await expect(page.getByRole('option', { name: storeB, exact: true })).toBeVisible();
        await saveScreenshot(page, 'c1-scope-picker-refused');
    });

    test('picks no Store for a role grantable in two Stores, and offers no other Store', async ({ page }) => {
        await page.goto('/login');
        await page.getByPlaceholder('Email').fill(email);
        await page.getByPlaceholder('Password').fill('test-password');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });

        await page.goto(`/administrators/${targetId}`);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        await pickRole(page, catalogRole);
        const scopeSelect = page.getByRole('combobox', { name: 'Scope' });
        await expect(scopeSelect).toHaveValue('STORE');
        await expect(scopeSelect.locator('option[value="GLOBAL"]')).toBeDisabled();
        // Nothing is picked, whichever Store the sidebar is on
        await expect(page.getByRole('button', { name: `Remove ${storeA}`, exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: `Remove ${storeB}`, exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Assign role', exact: true })).toBeDisabled();
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        await expect(page.getByRole('option', { name: storeA, exact: true })).toBeVisible();
        await expect(page.getByRole('option', { name: storeB, exact: true })).toBeVisible();
        await expect(page.getByRole('option', { name: new RegExp(storeC) })).toHaveCount(0);
        // The picker opens with an animation
        await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
        await saveScreenshot(page, 'assignment-scope-two-stores', { fullPage: false });
        await page.getByRole('option', { name: storeB, exact: true }).click();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: 'Assign role', exact: true })).toBeEnabled();
    });
});

/** Picks a Role in the add row's single-select role picker, which closes on selection. */
async function pickRole(page: Page, description: string) {
    const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
    await roleCombobox.click();
    await expectPopupOpen(roleCombobox);
    await roleCombobox.fill(description);
    await page.getByRole('option', { name: description, exact: true }).click();
    await expectPopupClosed(roleCombobox);
}
