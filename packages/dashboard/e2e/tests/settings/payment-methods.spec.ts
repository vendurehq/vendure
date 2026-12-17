import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';

// `search()` returns on any admin-api 200, not on the filtered list. Another response can arrive first,
// while the table still shows every payment method. Wait for the one filtered row before a bulk
// action selects anything.
async function expectOnlyRow(lp: BaseListPage, name: string) {
    await expect(lp.getRows()).toHaveCount(1);
    await expect(lp.getRows().first()).toContainText(name);
}

// Payment Methods require ConfigurableOperation handler selectors.
// The eligibility checker is optional; only the handler is required.

test.describe('Payment Methods CRUD', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/payment-methods',
            title: 'Payment Methods',
            newButtonLabel: 'New Payment Method',
        });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/payment-methods/new',
            pathPrefix: '/payment-methods/',
            newTitle: 'New payment method',
        });

    test('should display the payment methods list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should navigate to create form', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickNewButton();
        await expect(page).toHaveURL(/\/payment-methods\/new/);
        await expect(page.getByRole('heading', { name: 'New payment method' })).toBeVisible();
    });

    test('should create a new payment method', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', 'E2E Test Payment');
        await dp.fillInput('Code', 'e2e-test-payment');

        // Payment Handler — ConfigurableOperationSelector (DropdownMenu)
        // Only the dummy handler is available in dev/test
        await page.getByRole('button', { name: 'Select Payment Handler' }).click();
        await page.getByRole('menuitem', { name: /dummy payment/i }).click();

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created payment method/);
        await dp.expectNavigatedToExisting();
    });

    test('should find the created payment method via search', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Payment');
        await expect(lp.getRows().filter({ hasText: 'E2E Test Payment' }).first()).toBeVisible();
    });

    test('should navigate to payment method detail page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Payment');
        await lp.clickEntity('E2E Test Payment');
        await expect(page).toHaveURL(/\/payment-methods\/[^/]+$/);
    });

    test('should update the payment method', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Payment');
        await lp.clickEntity('E2E Test Payment');
        await expect(page).toHaveURL(/\/payment-methods\/[^/]+$/);

        const dp = detailPage(page);
        await dp.fillInput('Name', 'E2E Updated Payment');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated payment method/);
    });

    test('should show updated payment method in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Payment');
        await expect(lp.getRows().filter({ hasText: 'E2E Updated Payment' }).first()).toBeVisible();
    });

    test('should bulk-delete the test payment method', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Payment');
        await expectOnlyRow(lp, 'E2E Updated Payment');

        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});

test.describe('Payment method eligibility checker', () => {
    test.describe.configure({ mode: 'serial' });

    const methodName = 'Checker Persistence Payment';
    const renamedName = 'Checker Persistence Renamed';
    const selectCheckerButton = (page: Page) =>
        page.getByRole('button', { name: 'Select Payment Eligibility Checker' });
    // The checker's "Remove" button, found from the checker's own label. The handler block has one too.
    const removeCheckerButton = (page: Page) =>
        page
            .getByText('Always eligible')
            .locator('xpath=ancestor::*[.//button[@aria-label="Remove"]][1]')
            .getByRole('button', { name: 'Remove' });

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/payment-methods/new',
            pathPrefix: '/payment-methods/',
            newTitle: 'New payment method',
        });

    const openMethod = async (page: Page, name: string) => {
        const lp = new BaseListPage(page, {
            path: '/payment-methods',
            title: 'Payment Methods',
            newButtonLabel: 'New Payment Method',
        });
        await lp.goto();
        await lp.expectLoaded();
        await lp.search(name);
        await lp.clickEntity(name);
        await expect(page).toHaveURL(/\/payment-methods\/[^/]+$/);
    };

    test('should save a selected checker when creating a payment method', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await dp.fillInput('Name', methodName);
        await dp.fillInput('Code', 'e2e-checker-persistence');
        await page.getByRole('button', { name: 'Select Payment Handler' }).click();
        await page.getByRole('menuitem', { name: /dummy payment/i }).click();
        await selectCheckerButton(page).click();
        await page.getByRole('menuitem', { name: 'Always eligible' }).click();
        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created payment method/);
        await dp.expectNavigatedToExisting();

        await page.reload();
        await expect(page.getByText('Always eligible')).toBeVisible();
    });

    test('should keep the checker when another field changes', async ({ page }) => {
        await openMethod(page, methodName);
        const dp = detailPage(page);
        await expect(page.getByText('Always eligible')).toBeVisible();
        await dp.fillInput('Name', renamedName);
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated payment method/);

        await page.reload();
        await expect(page.getByText('Always eligible')).toBeVisible();
    });

    // Removing the checker and saving must clear it. The update input leaves out an untouched
    // field, and the server keeps the stored value unless the input sets the checker to null.
    test('should remove the checker and keep it removed after a reload', async ({ page }) => {
        await openMethod(page, renamedName);
        const dp = detailPage(page);
        await removeCheckerButton(page).click();
        await expect(selectCheckerButton(page)).toBeVisible();
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated payment method/);

        await page.reload();
        await expect(selectCheckerButton(page)).toBeVisible();
        await expect(page.getByText('Always eligible')).toHaveCount(0);
    });

    test('should delete the payment method', async ({ page }) => {
        const lp = new BaseListPage(page, {
            path: '/payment-methods',
            title: 'Payment Methods',
            newButtonLabel: 'New Payment Method',
        });
        await lp.goto();
        await lp.expectLoaded();
        await lp.search(renamedName);
        await expectOnlyRow(lp, renamedName);
        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});
