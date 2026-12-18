import { type Page, expect, test } from '@playwright/test';

import {
    getShippingTestOrderStorageKey,
    LS_KEY_SHIPPING_TEST_ADDRESS,
} from '../../../src/lib/storage-keys.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInDefaultStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// Shipping Methods require ConfigurableOperation selectors (checker + calculator)
// and a fulfillment handler Select, so they don't fit the standard CRUD factory.

const listPage = (page: Page) =>
    new BaseListPage(page, {
        path: '/shipping-methods',
        title: 'Shipping Methods',
        newButtonLabel: 'New Shipping Method',
    });

const detailPage = (page: Page) =>
    new BaseDetailPage(page, {
        newPath: '/shipping-methods/new',
        pathPrefix: '/shipping-methods/',
        newTitle: 'New shipping method',
    });

async function openShippingTestCountrySelect(page: Page) {
    const lp = listPage(page);
    await lp.goto();
    await lp.expectLoaded();
    await lp.search('Standard Shipping');
    await lp.clickEntity('Standard Shipping');
    // The list page stays on screen until the detail page has loaded its data, and it has
    // its own "Test" button. A sheet opened there closes when the navigation finishes.
    // The timeout is the one the page objects use for a detail page load.
    await expect(page.getByTestId('page-heading')).toHaveText('Standard Shipping', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Test' }).click();

    // `exact`, or the name also matches the list page's "Test shipping methods" sheet.
    const testSheet = page.getByRole('dialog', { name: 'Test Shipping Method', exact: true });
    return testSheet.getByRole('combobox', { name: 'Country' });
}

test.describe('Shipping Methods CRUD', () => {
    test.describe.configure({ mode: 'serial' });

    test('should display the shipping methods list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should show existing shipping methods', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        // Seed data includes Standard Shipping and Express Shipping
        await lp.expectRowCountGreaterThan(0);
    });

    test('should create a new shipping method', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Name', 'E2E Test Shipping');
        await dp.fillInput('Code', 'e2e-test-shipping');

        // Fulfillment handler — standard Select
        await dp.selectOption('Fulfillment handler', 'Manually enter fulfillment details');

        // Shipping Eligibility Checker — ConfigurableOperationSelector (DropdownMenu)
        await page.getByRole('button', { name: 'Select Shipping Eligibility Checker' }).click();
        await page.getByRole('menuitem', { name: 'Default Shipping Eligibility Checker' }).click();

        // Shipping Calculator — ConfigurableOperationSelector (DropdownMenu)
        await page.getByRole('button', { name: 'Select Shipping Calculator' }).click();
        await page.getByRole('menuitem', { name: /Flat-Rate Shipping Calculator/ }).click();

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created shipping method/);
        await dp.expectNavigatedToExisting();
    });

    test('should find the created shipping method via search', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Shipping');
        await expect(lp.getRows().filter({ hasText: 'E2E Test Shipping' }).first()).toBeVisible();
    });

    test('should navigate to shipping method detail page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Shipping');
        await lp.clickEntity('E2E Test Shipping');
        await expect(page).toHaveURL(/\/shipping-methods\/[^/]+$/);
    });

    test('should update the shipping method', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Test Shipping');
        await lp.clickEntity('E2E Test Shipping');
        await expect(page).toHaveURL(/\/shipping-methods\/[^/]+$/);

        const dp = detailPage(page);
        await dp.fillInput('Name', 'E2E Updated Shipping');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated shipping method/);
    });

    test('should show updated shipping method in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Shipping');
        await expect(lp.getRows().filter({ hasText: 'E2E Updated Shipping' }).first()).toBeVisible();
    });

    test('should bulk-delete the test shipping method', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.search('E2E Updated Shipping');
        // `search()` returns on the first admin-api response, which can come before the filtered
        // list. Select all only when every row is the test method, or the seeded methods go too.
        await expect(lp.getRows().first()).toContainText('E2E Updated Shipping');
        await expect(lp.getRows().filter({ hasNotText: 'E2E Updated Shipping' })).toHaveCount(0);

        await lp.bulkDelete('all');
        await lp.expectSuccessToast();
    });
});

test.describe('Shipping method test address', () => {
    test.describe.configure({ mode: 'serial' });

    // #5191 — an empty country field must display its placeholder
    test('should display the country placeholder when no country is selected', async ({ page }) => {
        await page.addInitScript(
            storageKey => localStorage.removeItem(storageKey),
            LS_KEY_SHIPPING_TEST_ADDRESS,
        );

        const countrySelect = await openShippingTestCountrySelect(page);

        await expect(countrySelect).toContainText('Select a country');
    });

    // #5191 — saved address countries must display in the shipping test address form
    test('should display the saved country in the test address form', async ({ page }) => {
        await page.addInitScript(
            ({ storageKey, address }) => {
                localStorage.setItem(storageKey, JSON.stringify(address));
            },
            {
                storageKey: LS_KEY_SHIPPING_TEST_ADDRESS,
                address: {
                    fullName: 'Test Customer',
                    streetLine1: '123 Main Street',
                    city: 'New York',
                    province: 'NY',
                    postalCode: '10001',
                    countryCode: 'US',
                },
            },
        );

        const countrySelect = await openShippingTestCountrySelect(page);

        await expect(countrySelect).toContainText('United States of America');
    });
});

// OSS-2005 — a shipping method test runs in a Store and Market of its own. It starts in the Store
// that owns the method, whatever the Dashboard's Store: the test order's prices and the method's
// eligibility come from that Store.
test.describe("Shipping method test in the method's Store", () => {
    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const storeCode = `e2e-shipping-test-${suffix}`;
    const methodName = `E2E Store Shipping ${suffix}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let defaultMarketCode: string;
    let variantId: string;
    let methodId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
        const { store } = await fixtures.gql(
            `query ($id: ID!) { store(id: $id) { defaultMarket { code } } }`,
            {
                id: storeId,
            },
        );
        defaultMarketCode = store.defaultMarket.code;
        ({ variantId } = await fixtures.createProduct(`E2E Shipping Test Product ${suffix}`, {
            salesChannelToken: storeCode,
        }));
        // Created with the Store's token, the Store owns it
        const { createShippingMethod } = await fixtures.gql(
            `mutation ($input: CreateShippingMethodInput!) {
                createShippingMethod(input: $input) { id }
            }`,
            {
                input: {
                    code: `e2e-store-shipping-${suffix}`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: {
                        code: 'default-shipping-eligibility-checker',
                        arguments: [{ name: 'orderMinimum', value: '0' }],
                    },
                    calculator: {
                        code: 'default-shipping-calculator',
                        arguments: [
                            { name: 'rate', value: '500' },
                            { name: 'taxRate', value: '0' },
                            { name: 'includesTax', value: 'auto' },
                        ],
                    },
                    translations: [{ languageCode: 'en', name: methodName, description: '' }],
                },
            },
            storeCode,
        );
        methodId = createShippingMethod.id;
    });

    test.afterAll(async () => {
        if (methodId) {
            await fixtures.gql(
                `mutation ($id: ID!) { deleteShippingMethod(id: $id) { result } }`,
                { id: methodId },
                storeCode,
            );
        }
        await fixtures?.cleanUp();
    });

    test("tests a Store's shipping method in that Store with the Dashboard on another Store", async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await startInDefaultStore(page, browser);
            // A saved address, and a test order of a product the Store sells, in its default Market
            await page.addInitScript(
                ({ addressKey, address, orderKey, lines }) => {
                    localStorage.setItem(addressKey, JSON.stringify(address));
                    localStorage.setItem(orderKey, JSON.stringify(lines));
                },
                {
                    addressKey: LS_KEY_SHIPPING_TEST_ADDRESS,
                    address: {
                        fullName: 'Test Customer',
                        streetLine1: '1 Main Street',
                        city: 'Berlin',
                        province: 'Berlin',
                        postalCode: '10115',
                        countryCode: 'DE',
                    },
                    orderKey: getShippingTestOrderStorageKey({ storeId, marketCode: defaultMarketCode }),
                    lines: [
                        {
                            id: variantId,
                            name: 'E2E Shipping Test Product',
                            sku: 'e2e-sku',
                            unitPriceWithTax: 1000,
                            quantity: 1,
                        },
                    ],
                },
            );
            // The page works in All Stores, so the test starts in the method's Store because it owns it
            await page.goto(`/shipping-methods/${methodId}?store=all`);
            await expect(page.getByTestId('page-heading')).toHaveText(methodName, { timeout: 10_000 });
            await page.getByRole('button', { name: 'Test' }).click();

            const testSheet = page.getByRole('dialog', { name: 'Test Shipping Method', exact: true });
            await expect(testSheet.getByTestId('store-picker')).toContainText(storeCode);
            await testSheet.getByRole('button', { name: 'Run Test' }).click();
            await expect(testSheet.getByText('Shipping method is eligible for this order')).toBeVisible({
                timeout: 10_000,
            });
            // A run collapses the order and address sections
            await expect(testSheet.getByText('Full Name')).toBeHidden();
            await saveScreenshot(page, 'oss-2005-3e-shipping-test-in-method-store');
        });
    });
});
