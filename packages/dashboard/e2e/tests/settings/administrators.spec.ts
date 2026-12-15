import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { openBulkActionsMenu } from '../../utils/bulk-actions.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// Administrators have a password field and a multi-select role picker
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

        // Open the roles multi-select (combobox in the "Roles" PageBlock)
        // and select the "SuperAdmin" role
        const rolesCombobox = page.getByRole('combobox');
        await dp.selectPopoverOption(rolesCombobox, 'SuperAdmin');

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

    test('should bulk-delete administrators', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        // Select the test admin row (not the first row which is the superadmin)
        const testAdminRow = lp.getRows().filter({ hasText: 'Updated Admin' });
        await testAdminRow.getByRole('checkbox').click();
        await openBulkActionsMenu(page);
        await page.locator('[role="menu"]').getByText('Delete', { exact: true }).click();
        await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Continue' }).click();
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
            await dp.selectPopoverOption(page.getByRole('combobox'), 'SuperAdmin');

            // Inviting is the default, so no password fields are shown
            await expect(page.getByText('Email them an invite link')).toBeVisible();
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

        test('creating an administrator sends an invite by default', async ({ page }) => {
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
                await expect(page.getByRole('button', { name: 'Back to sign in' })).toBeVisible();
                await expect(page.getByRole('button', { name: /request a new/i })).toHaveCount(0);
            });

            test('the accept page without a token shows the invalid link page', async ({ page }) => {
                await page.goto('/accept-invite');
                await expect(page.getByText('This invite link is invalid or has expired')).toBeVisible();
            });
        });
    });
});
