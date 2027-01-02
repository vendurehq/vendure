import { expect, test } from '@playwright/test';

import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';

// The page of an extension: fixtures/form-inputs-test-dashboard/store-page.tsx
test.describe('ScopeStorePicker on the page of an extension', () => {
    test('lets a global administrator pick the Store of the page', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        const storeCode = `e2e-extension-store-${Date.now()}`;
        try {
            const storeId = await fixtures.createStore(storeCode, { currencyCode: 'EUR' });
            await withOwnSession(browser, async page => {
                await page.goto('/store-page-test');
                const picker = page.getByTestId('store-picker');
                const prompt = page.getByTestId('pick-a-store-prompt');
                await expect(prompt).toBeVisible();
                await expect(picker).toContainText('All Stores');

                await picker.click();
                await page.getByPlaceholder('Search stores...').fill(storeCode);
                await page.getByRole('option', { name: storeCode, exact: true }).click();
                await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
                await expect(page.getByText(`${storeCode} sells in EUR`)).toBeVisible();

                await page.reload();
                await expect(picker).toContainText(storeCode);
                await expect(page.getByText(`${storeCode} sells in EUR`)).toBeVisible();

                await picker.click();
                await page.getByRole('option', { name: 'All Stores', exact: true }).click();
                await expect(prompt).toBeVisible();
            });
        } finally {
            await fixtures.cleanUp();
        }
    });
});
