import { expect, test } from '@playwright/test';

import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, startInAllStores, startInDefaultStore } from '../../utils/scope-fixtures.js';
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

// OSS-2005 — the pools are created, changed and deleted in All Stores with the Dashboard on a Store
test.describe('Customer pools with the Dashboard on a Store', () => {
    test.describe.configure({ mode: 'serial' });
    test.beforeEach(async ({ page, browser }) => startInDefaultStore(page, browser));

    createCrudTestSuite({
        entityName: 'customer pool',
        entityNamePlural: 'customer pools',
        listPath: '/customer-pools',
        listTitle: 'Customer pools',
        newButtonLabel: 'New Customer Pool',
        newPageTitle: 'New customer pool',
        createFields: [{ label: 'Code', value: 'e2e-test-pool-in-store' }],
        updateFields: [{ label: 'Code', value: 'e2e-test-pool-in-store-updated' }],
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

// OSS-2005 — customer pools work in All Stores, whatever the Dashboard's scope
test.describe('Customer pools in any scope', () => {
    test("lists the pools and a pool's Stores with the Dashboard on a Store", async ({ page, browser }) => {
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const code = `e2e-pool-any-scope-${suffix}`;
            const poolId = await fixtures.createCustomerPool(code);
            const storeCode = `e2e-pool-any-scope-store-${suffix}`;
            await fixtures.createStore(storeCode, { poolId });
            await startInDefaultStore(page, browser);

            await page.goto('/customer-pools');
            await expect(page.getByText(code, { exact: true })).toBeVisible();
            await expect(page.getByTestId('customer-pools-global-scope')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-3c-customer-pools-global-admin-in-store');

            await page.goto(`/customer-pools/${poolId}`);
            await expect(page.getByTestId('customer-pool-stores').getByRole('link')).toHaveText([storeCode]);
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('tells an administrator of one Store, also on a deep link, that customer pools need a global role', async ({
        browser,
    }) => {
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const poolId = await fixtures.createCustomerPool(`e2e-pool-deep-link-${suffix}`);
            const email = await fixtures.createAdministratorWithRole(
                `e2e-pool-store-admin-${suffix}`,
                ['ReadSettings'],
                { kind: 'STORE', storeId: await fixtures.defaultStoreId() },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            try {
                await page.goto('/customer-pools');
                const note = page.getByTestId('customer-pools-global-scope');
                await expect(note).toHaveText(
                    'Only an administrator of all Stores can manage customer pools.',
                );
                await saveScreenshot(page, 'oss-2005-3c-customer-pools-store-admin');

                // A deep link to a pool gets the same note, not the server's refusal
                await page.goto(`/customer-pools/${poolId}`);
                await expect(note).toHaveText(
                    'Only an administrator of all Stores can manage customer pools.',
                );
            } finally {
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});
