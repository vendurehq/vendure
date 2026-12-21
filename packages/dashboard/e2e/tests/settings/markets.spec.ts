import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// Markets (phase 10, P10-2). The list shows the Markets of the Store picked on the page, so the CRUD
// suite works in a Store of its own, in sessions of their own: deleting the Store deletes the sessions
// in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;
const storeCode = `e2e-markets-${suffix}`;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(`e2e-markets-crud-${suffix}`);
    // A Store which sells the global catalog, so that its Markets can exclude global products
    storeId = await fixtures.createStore(storeCode, { globalCatalog: 'ALL_EXCEPT' });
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
        newPageTitle: 'New Market',
        createFields: [
            { label: 'Code', value: 'e2e-test-market' },
            { label: 'Currency', value: 'Swiss Franc', type: 'select' },
        ],
        updateFields: [{ label: 'Code', value: 'e2e-test-market-updated' }],
        hasBulkDelete: true,
        search: () => `?storeId=${crudStoreId}`,
        ownSession: { preparePage: startInAllStores },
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
            newTitle: 'New Market',
        });

    // The Store page's Markets table and the sidebar Market picker once shared a query key, so in
    // the Store's own scope the table read the picker's data and showed no rows
    test("should list a store's markets on its page in the store's own scope", async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-markets-store-admin-${suffix}`,
            ['ReadStore', 'ReadSettings', 'ReadMarket'],
            { kind: 'STORE', storeId },
        );
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            await page.goto(`/stores/${storeId}`);
            const markets = page.getByTestId('store-markets');
            await expect(markets.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
            await expect(
                page.getByTestId('store-sales-channels').getByRole('link', { name: storeCode }),
            ).toBeVisible();
        } finally {
            await close();
        }
    });

    test('should add a second market to a store from the store page', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            // "Add Market" shows where it creates in this Store: in All Stores or the Store's own scope
            await startInAllStores(page);
            await page.goto(`/stores/${storeId}`);
            const markets = page.getByTestId('store-markets');
            await expect(markets.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
            await markets.getByRole('link', { name: 'Add Market' }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/new\\?storeId=${storeId}`));

            const dp = detailPage(page);
            await dp.expectNewPageLoaded();
            await dp.fillInput('Code', marketCode);
            await dp.selectOption('Currency', 'Swiss Franc');
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created Market/);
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
    });

    test('should exclude a product from the market and include it again', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            // The catalog is global, so its items are listed in All Stores
            await startInAllStores(page);
            await page.goto(`/markets/${marketId}`);
            const products = page.getByTestId('catalog-item-list-product');
            await expect(products.getByText('None')).toBeVisible({ timeout: 10_000 });

            await products.getByRole('combobox', { name: 'Add product' }).click();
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

            const { market } = await fixtures.gql(
                `query ($id: ID!) { market(id: $id) { assortmentProductIds } }`,
                {
                    id: marketId,
                },
            );
            expect(market.assortmentProductIds).toHaveLength(1);

            await page.reload();
            await expect(products.getByRole('link', { name: 'Laptop' })).toBeVisible({ timeout: 10_000 });
            await products.getByRole('button', { name: 'Remove' }).click();
            await expect(products.getByText('None')).toBeVisible();
        });
    });

    test('should set the countries of the market and clear its tax country', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const dp = detailPage(page);
            await dp.gotoExisting(marketId);
            await expect(page.getByTestId('page-heading')).toContainText(marketCode, { timeout: 10_000 });
            await page.waitForLoadState('networkidle');

            await dp.selectOption('Tax country', 'Austria');
            await dp.clickUpdate();
            await dp.expectSuccessToast(/Successfully updated Market/);
            await page.reload();
            await expect(dp.formItem('Tax country').getByRole('combobox')).toContainText('Austria', {
                timeout: 10_000,
            });

            await dp.selectOption('Tax country', 'None');
            await dp.clickUpdate();
            await dp.expectSuccessToast(/Successfully updated Market/);
            const { market } = await fixtures.gql(`query ($id: ID!) { market(id: $id) { taxCountryCode } }`, {
                id: marketId,
            });
            expect(market.taxCountryCode).toBeNull();
        });
    });
});

// With two or more Stores the server needs to know whose Markets to list, so in the All Stores
// scope the page lists those of the Store picked on it.
test.describe('Markets in the All Stores scope', () => {
    test('should list and create the Markets of the Store picked on the page', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/markets');
            await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
            const picker = page.getByTestId('store-picker');
            await expect(picker).toBeVisible({ timeout: 10_000 });
            await expect(page.locator('tbody tr').first()).toBeVisible();

            await picker.click();
            await page.getByPlaceholder('Search Stores...').fill(storeCode);
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(picker).toContainText(storeCode);
            // The default Market of a Store has the Store's code
            await expect(page.locator('tbody').getByText(storeCode, { exact: true })).toBeVisible({
                timeout: 10_000,
            });
            await saveScreenshot(page, 'a4-markets-global-scope');

            await page.getByRole('link', { name: 'New Market' }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/new\\?storeId=${storeId}`));
            await expect(page.getByTestId('store-picker')).toContainText(storeCode);
            const dp = new BaseDetailPage(page, {
                newPath: '/markets/new',
                pathPrefix: '/markets/',
                newTitle: 'New Market',
            });
            await dp.expectNewPageLoaded();
            const code = `e2e-global-market-${suffix}`;
            await dp.fillInput('Code', code);
            await dp.selectOption('Currency', 'Swiss Franc');
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created Market/);
            await dp.expectNavigatedToExisting();
            const { market } = await fixtures.gql(`query ($id: ID!) { market(id: $id) { storeId } }`, {
                id: page.url().split('/').pop()!,
            });
            expect(market.storeId).toBe(storeId);
        });
    });
});

// OSS-2005 — an administrator of all Stores picks another Store on the page than the one of the
// link, and that Store's Market opens
test.describe('Markets of another Store', () => {
    test("should list and open another Store's Markets", async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto(`/markets?storeId=${crudStoreId}`);
            const picker = page.getByTestId('store-picker');
            await expect(picker).toContainText(`e2e-markets-crud-${suffix}`, { timeout: 10_000 });

            await picker.click();
            await page.getByPlaceholder('Search Stores...').fill(storeCode);
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(picker).toContainText(storeCode);
            const row = page.locator('tbody').getByText(storeCode, { exact: true });
            await expect(row).toBeVisible({ timeout: 10_000 });
            await expect(page.getByPlaceholder('Search Stores...')).toBeHidden();
            await saveScreenshot(page, 'oss-2005-3d-markets-global-admin');

            await row.click();
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            await expect(page.getByTestId('catalog-item-list-product').getByText('None')).toBeVisible();
        });
    });

    // OSS-2005 — the global scope checks only the global role assignments. With a global
    // ReadSettings next to the Market writes of one Store, the page works in that Store's own
    // scope, where the Store's role counts, so the administrator can still edit its Markets.
    test('lets a global reader edit the Markets of a Store whose role gives the writes', async ({
        browser,
    }) => {
        const name = `e2e-markets-reader-${suffix}`;
        const readRole = await fixtures.createRole({
            code: `${name}-read`,
            description: name,
            permissions: ['ReadSettings'],
        });
        const writeRole = await fixtures.createRole({
            code: `${name}-write`,
            description: name,
            permissions: ['ReadMarket', 'CreateMarket', 'UpdateMarket', 'DeleteMarket'],
        });
        await fixtures.createAdministrator(name, [
            { roleId: readRole, scope: { kind: 'GLOBAL' } },
            { roleId: writeRole, scope: { kind: 'STORE', storeId } },
        ]);
        const { page, close } = await fixtures.signIn(browser, `${name}@test.com`);
        try {
            await page.goto(`/markets?storeId=${storeId}`);
            const row = page.locator('tbody').getByRole('link', { name: storeCode, exact: true });
            await expect(row).toBeVisible({ timeout: 10_000 });
            await row.click();
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            await expect(page.getByRole('button', { name: 'Update' })).toBeVisible();
            await saveScreenshot(page, 'oss-2005-3d-market-global-reader-store-writer');
        } finally {
            await close();
        }
    });
});
