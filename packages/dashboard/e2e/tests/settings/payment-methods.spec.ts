import { type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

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
            newPath: `/payment-methods/new?store=${DEFAULT_STORE_ID}`,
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
        await lp.expectOnlyRows('E2E Updated Payment');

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
            newPath: `/payment-methods/new?store=${DEFAULT_STORE_ID}`,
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
        await lp.expectOnlyRows(renamedName);
        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});

// A payment method can be limited to Markets and to Sales Channels; empty lists offer it everywhere
test.describe('Payment method availability', () => {
    test.describe.configure({ mode: 'serial' });

    const methodName = 'Availability Payment';

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: `/payment-methods/new?store=${DEFAULT_STORE_ID}`,
            pathPrefix: '/payment-methods/',
            newTitle: 'New payment method',
        });

    test('limits a new payment method to a Sales Channel and a Market', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await dp.fillInput('Name', methodName);
        await dp.fillInput('Code', 'e2e-availability-payment');
        await page.getByRole('button', { name: 'Select Payment Handler' }).click();
        await page.getByRole('menuitem', { name: /dummy payment/i }).click();
        await saveScreenshot(page, 'payment-method-availability-empty');

        await page.getByRole('combobox', { name: 'Select sales channels' }).click();
        const salesChannel = page
            .getByRole('dialog', { name: 'Search sales channels...' })
            .getByRole('option')
            .first();
        const salesChannelCode = (await salesChannel.innerText()).trim();
        await salesChannel.click();
        await page.keyboard.press('Escape');
        await page.getByRole('combobox', { name: 'Select markets' }).click();
        const market = page.getByRole('dialog', { name: 'Search markets...' }).getByRole('option').first();
        const marketCode = (await market.innerText()).trim();
        await market.click();
        await page.keyboard.press('Escape');

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created payment method/);
        await dp.expectNavigatedToExisting();

        await page.reload();
        // The chosen Market and Sales Channel each show as a chip; their codes may be the same
        const form = page.locator('form');
        const chosen = [salesChannelCode, marketCode];
        for (const code of new Set(chosen)) {
            await expect(form.getByText(code, { exact: true })).toHaveCount(
                chosen.filter(c => c === code).length,
            );
        }
        await saveScreenshot(page, 'payment-method-availability-limited');
    });

    test('deletes the payment method', async ({ page }) => {
        const lp = new BaseListPage(page, {
            path: '/payment-methods',
            title: 'Payment Methods',
            newButtonLabel: 'New Payment Method',
        });
        await lp.goto();
        await lp.expectLoaded();
        await lp.search(methodName);
        await lp.expectOnlyRows(methodName);
        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});

// OSS-2005 — a global administrator picks the Store of a new payment method on its page
test.describe('The Store of a new payment method', () => {
    const stamp = Date.now();
    const storeCode = `e2e-payment-owner-${stamp}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let paymentMethodId: string | undefined;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
    });

    test.afterAll(async () => {
        if (paymentMethodId) {
            await fixtures.gql(
                `mutation ($id: ID!) { deletePaymentMethod(id: $id, force: true) { result } }`,
                { id: paymentMethodId },
                storeCode,
            );
        }
        await fixtures.cleanUp();
    });

    // The page ends in the Store, which is deleted afterwards, so it runs in a session of its own
    test('creates a payment method in the Store picked', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const dp = new BaseDetailPage(page, {
                newPath: '/payment-methods/new',
                pathPrefix: '/payment-methods/',
                newTitle: 'New payment method',
            });
            await dp.gotoNew();
            await dp.expectNewPageLoaded();
            await dp.fillInput('Name', `E2E Store payment ${stamp}`);
            await dp.fillInput('Code', `e2e-store-payment-${stamp}`);
            await page.getByRole('button', { name: 'Select Payment Handler' }).click();
            await page.getByRole('menuitem', { name: /dummy payment/i }).click();

            // A payment method is always owned by a Store, so only the Store is asked for
            await expect(page.getByRole('combobox', { name: 'Owner' })).toHaveCount(0);
            await expect(page.getByTestId('new-entity-owner-note')).toHaveText(
                'Pick a Store to create this in.',
            );
            await expect(dp.createButton).toBeDisabled();
            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await saveScreenshot(page, 'oss-2005-3a-payment-method-owner-store-picked');

            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created payment method/);
            await dp.expectNavigatedToExisting();
            paymentMethodId = new URL(page.url()).pathname.split('/').pop() as string;
            // The page reads it in its own Store
            await expect(page).toHaveURL(new RegExp(`[?&]store=(%22)?${storeId}(%22)?(&|$)`));
            const { paymentMethod } = await fixtures.gql(
                `query ($id: ID!) { paymentMethod(id: $id) { owner { kind storeId } } }`,
                { id: paymentMethodId },
            );
            expect(paymentMethod.owner).toEqual({ kind: 'STORE', storeId });
        });
    });
});
