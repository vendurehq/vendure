import { expect, test } from '@playwright/test';

import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// CustomerPools (phase 10, P10-2), which global administrators manage.

test.describe('Customer pools', () => {
    test.describe.configure({ mode: 'serial' });
    test.beforeEach(async ({ page }) => startInAllStores(page));

    createCrudTestSuite({
        entityName: 'customer pool',
        entityNamePlural: 'customer pools',
        listPath: '/customer-pools',
        listTitle: 'Customer pools',
        newButtonLabel: 'New Customer Pool',
        newPageTitle: 'New customer pool',
        createFields: [{ label: 'Code', value: 'e2e-test-pool' }],
        updateFields: [{ label: 'Code', value: 'e2e-test-pool-updated' }],
        hasBulkDelete: true,
    });
});

test.describe('Customer pool stores', () => {
    test.beforeEach(async ({ page }) => startInAllStores(page));

    test('should list the stores which use the pool', async ({ page, browser }) => {
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const poolId = await fixtures.createCustomerPool(`e2e-pool-${suffix}`);
            const storeCode = `e2e-pool-store-${suffix}`;
            await fixtures.createStore(storeCode, { poolId });

            await page.goto(`/customer-pools/${poolId}`);
            const stores = page.getByTestId('customer-pool-stores');
            await expect(stores.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
            await expect(stores.getByRole('link')).toHaveCount(1);
            await saveScreenshot(page, 'a4-customer-pools');

            await stores.getByRole('link', { name: storeCode }).click();
            await expect(page).toHaveURL(/\/stores\/[^/]+$/);
            await expect(page.getByTestId('page-heading')).toContainText(storeCode);
        } finally {
            await fixtures.cleanUp();
        }
    });
});
