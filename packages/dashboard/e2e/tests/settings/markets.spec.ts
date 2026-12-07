import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, startInStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// Markets (phase 10, P10-2). The list shows the active Store's Markets, so the CRUD suite works in
// a Store of its own, in sessions of their own: deleting the Store deletes the sessions in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;
const storeCode = `e2e-markets-${suffix}`;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(`e2e-markets-crud-${suffix}`);
    // A Store which sells the global catalog, so that its Markets can exclude global products
    storeId = await fixtures.createStore(storeCode, { globalCatalog: 'ALL' });
});

test.afterAll(async () => {
    await fixtures?.cleanUp();
});

test.describe('Markets', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'market',
        entityNamePlural: 'markets',
        listPath: '/markets',
        listTitle: 'Markets',
        newButtonLabel: 'New Market',
        newPageTitle: 'New market',
        createFields: [
            { label: 'Code', value: 'e2e-test-market' },
            { label: 'Currency', value: 'Swiss Franc', type: 'select' },
        ],
        updateFields: [{ label: 'Code', value: 'e2e-test-market-updated' }],
        hasBulkDelete: true,
        ownSession: { preparePage: page => startInStore(page, crudStoreId) },
    });
});

test.describe('Market settings', () => {
    test.describe.configure({ mode: 'serial' });

    const marketCode = `e2e-second-market-${suffix}`;
    let marketId: string;

    const detailPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/markets/new',
            pathPrefix: '/markets/',
            newTitle: 'New market',
        });

    test('should add a second market to a store from the store page', async ({ page }) => {
        await page.goto(`/stores/${storeId}`);
        const markets = page.getByTestId('store-markets');
        await expect(markets.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
        await markets.getByRole('button', { name: 'Add market' }).click();
        await expect(page).toHaveURL(new RegExp(`/markets/new\\?storeId=${storeId}`));

        const dp = detailPage(page);
        await dp.expectNewPageLoaded();
        await dp.fillInput('Code', marketCode);
        await dp.selectOption('Currency', 'Swiss Franc');
        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created market/);
        await dp.expectNavigatedToExisting();
        marketId = page.url().split('/').pop()!;

        const { market } = await fixtures.gql(
            `query ($id: ID!) { market(id: $id) { storeId currencyCode } }`,
            {
                id: marketId,
            },
        );
        expect(market).toEqual({ storeId, currencyCode: 'CHF' });

        await page.goto(`/stores/${storeId}`);
        await expect(markets.getByRole('link', { name: marketCode })).toBeVisible({ timeout: 10_000 });
        await expect(markets.getByRole('row')).toHaveCount(3);
    });

    test('should exclude a product from the market and include it again', async ({ page }) => {
        await page.goto(`/markets/${marketId}`);
        const products = page.getByTestId('catalog-item-list-product');
        await expect(products.getByText('None')).toBeVisible({ timeout: 10_000 });

        await products.getByRole('button', { name: 'Add product' }).click();
        await page.getByPlaceholder('Search products...').fill('Laptop');
        await page
            .getByRole('option', { name: /Laptop/ })
            .first()
            .click();
        await expect(
            page.locator('[data-sonner-toast]').filter({ hasText: 'Saved the changes' }),
        ).toBeVisible();
        await expect(products.getByRole('link', { name: 'Laptop' })).toBeVisible();
        // Screenshot the list without the toasts over it
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });
        await products.scrollIntoViewIfNeeded();
        await saveScreenshot(page, 'a4-market-detail');

        const { market } = await fixtures.gql(`query ($id: ID!) { market(id: $id) { excludedProductIds } }`, {
            id: marketId,
        });
        expect(market.excludedProductIds).toHaveLength(1);

        await page.reload();
        await expect(products.getByRole('link', { name: 'Laptop' })).toBeVisible({ timeout: 10_000 });
        await products.getByRole('button', { name: 'Remove' }).click();
        await expect(products.getByText('None')).toBeVisible();
    });

    test('should set the countries of the market and clear its tax country', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoExisting(marketId);
        await expect(page.getByTestId('page-heading')).toContainText(marketCode, { timeout: 10_000 });
        await page.waitForLoadState('networkidle');

        await dp.selectOption('Tax country', 'Austria');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated market/);
        await page.reload();
        await expect(dp.formItem('Tax country').getByRole('combobox')).toContainText('Austria', {
            timeout: 10_000,
        });

        await dp.selectOption('Tax country', 'None');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated market/);
        const { market } = await fixtures.gql(`query ($id: ID!) { market(id: $id) { taxCountryCode } }`, {
            id: marketId,
        });
        expect(market.taxCountryCode).toBeNull();
    });
});
