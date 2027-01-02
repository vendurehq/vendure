import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { addStoreFilter, changeStoreFilter, storeFilterChip } from '../../utils/store-filter.js';

// Markets (phase 10, P10-2). The CRUD suite works in the list filtered by a Store of its own, in
// sessions of their own: deleting the Store deletes the sessions in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;
const storeCode = `e2e-markets-${suffix}`;
const crudStoreCode = `e2e-markets-crud-${suffix}`;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(crudStoreCode);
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
        search: () => `?store=${crudStoreId}`,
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
            await expect(page).toHaveURL(new RegExp(`/markets/new\\?store=${storeId}`));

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

// OSS-2005 — an administrator of all Stores sees the Markets of every Store in one list, by Store
test.describe('Markets of all Stores', () => {
    const groupHeadings = (page: Page) => page.locator('[data-slot="data-table-group-heading"]');
    const newMarketPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/markets/new',
            pathPrefix: '/markets/',
            newTitle: 'New Market',
        });

    test('should list the Markets by Store, each Store with the number of its Markets', async ({
        browser,
    }) => {
        const term = `grouped-${suffix}`;
        await fixtures.createMarket(crudStoreCode, `b-${term}`, 'USD');
        for (const name of ['c', 'a', 'd']) {
            await fixtures.createMarket(storeCode, `${name}-${term}`, 'USD');
        }
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/markets?perPage=10');
            await expect(groupHeadings(page).first()).toBeVisible({ timeout: 10_000 });
            await expect(page.getByTestId('store-picker')).toHaveCount(0);

            await page.getByPlaceholder('Search Markets...').fill(term);
            // The Store which was created first comes first
            await expect(page.locator('tbody tr')).toHaveText([
                `${crudStoreCode} · 1 Market`,
                new RegExp(`b-${term}`),
                `${storeCode} · 3 Markets`,
                new RegExp(`a-${term}`),
                new RegExp(`c-${term}`),
                new RegExp(`d-${term}`),
            ]);
            await saveScreenshot(page, 'oss-2005-markets-by-store');

            // The filter shows one Store, so it needs no heading
            await addStoreFilter(page, storeCode);
            await expect(page.locator('tbody tr')).toHaveCount(3);
            await expect(groupHeadings(page)).toHaveCount(0);
        });
    });

    test('should create a Market in the Store by which the list is filtered', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/markets');
            await addStoreFilter(page, storeCode);
            // The default Market of a Store has the Store's code
            await expect(page.locator('tbody').getByText(storeCode, { exact: true })).toBeVisible({
                timeout: 10_000,
            });

            await page.getByRole('link', { name: 'New Market' }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/new\\?store=${storeId}`));
            const dp = newMarketPage(page);
            await dp.expectNewPageLoaded();
            await expect(dp.formItem('Store').getByRole('combobox')).toContainText(storeCode);
            await dp.fillInput('Code', `e2e-global-market-${suffix}`);
            await dp.selectOption('Currency', 'Swiss Franc');
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created Market/);
            await dp.expectNavigatedToExisting();
            // The Store of a Market does not change: its page shows it as text
            await expect(page.getByTestId('settings-page-store-label')).toHaveText(storeCode);
            await expect(page.getByTestId('store-picker')).toHaveCount(0);
            const { market } = await fixtures.gql(`query ($id: ID!) { market(id: $id) { storeId } }`, {
                id: page.url().split('/').pop()!.split('?')[0],
            });
            expect(market.storeId).toBe(storeId);
        });
    });

    test('should ask for the Store of a new Market, and keep what is filled in', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const dp = newMarketPage(page);
            await dp.gotoNew();
            await dp.expectNewPageLoaded();
            const store = dp.formItem('Store').getByRole('combobox');
            await expect(store).toHaveText('Choose a Store');
            const code = `e2e-picked-market-${suffix}`;
            await dp.fillInput('Code', code);
            await dp.selectOption('Currency', 'Swiss Franc');
            await dp.clickCreate();
            await expect(store).toHaveAttribute('aria-invalid', 'true');
            await saveScreenshot(page, 'oss-2005-new-market-store-required');

            for (const picked of [crudStoreCode, storeCode]) {
                await store.click();
                await page.getByPlaceholder('Search Stores...').fill(picked);
                await page.getByRole('option', { name: picked, exact: true }).click();
                await expect(store).toHaveText(picked);
            }
            await expect(store).not.toHaveAttribute('aria-invalid', 'true');
            await expect(dp.formItem('Code').getByRole('textbox')).toHaveValue(code);
            await expect(dp.formItem('Currency').getByRole('combobox')).toHaveValue(/Swiss Franc/);
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created Market/);
            const { market } = await fixtures.gql(
                `query ($code: String!) {
                    market: markets(allStores: true, options: { filter: { code: { eq: $code } } }) {
                        items { storeId }
                    }
                }`,
                { code },
            );
            expect(market.items).toEqual([{ storeId }]);
        });
    });
});

test.describe('Markets of another Store', () => {
    // A link with a Store opens the list filtered by it
    test("should list and open another Store's Markets", async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto(`/markets?store=${crudStoreId}`);
            await expect(storeFilterChip(page)).toContainText(crudStoreCode, { timeout: 10_000 });

            await changeStoreFilter(page, storeCode);
            const row = page.locator('tbody').getByText(storeCode, { exact: true });
            await expect(row).toBeVisible({ timeout: 10_000 });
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
            await page.goto(`/markets?store=${storeId}`);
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
