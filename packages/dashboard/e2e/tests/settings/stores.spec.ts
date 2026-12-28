import { type Page, expect, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import {
    ScopeFixtures,
    showOnlyDefaultStore,
    startInAllStores,
    startInStore,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// Stores replace the old Channel pages (phase 10, P10-2). A new Store gets its default Market and
// SalesChannel, so the create form also has the Market's currency and zones.

const listPage = (page: Page) =>
    new BaseListPage(page, { path: '/stores', title: 'Stores', newButtonLabel: 'New Store' });

const detailPage = (page: Page) =>
    new BaseDetailPage(page, { newPath: '/stores/new', pathPrefix: '/stores/', newTitle: 'New Store' });

test.describe('Stores', () => {
    test.describe.configure({ mode: 'serial' });
    // Every Store is listed, and can be created, in All Stores
    test.beforeEach(async ({ page }) => startInAllStores(page));

    createCrudTestSuite({
        entityName: 'store',
        entityNamePlural: 'stores',
        listPath: '/stores',
        listUrl: '/stores?list=true',
        listTitle: 'Stores',
        newButtonLabel: 'New Store',
        newPageTitle: 'New Store',
        createFields: [
            { label: 'Code', value: 'e2e-test-store' },
            { label: 'Token', value: 'e2e-test-store-token' },
            { label: 'Currency', value: 'Australian Dollar', type: 'select' },
            { label: 'Default tax zone', value: 'Europe', type: 'select' },
            { label: 'Default shipping zone', value: 'Europe', type: 'select' },
        ],
        updateFields: [
            { label: 'Code', value: 'e2e-test-store-updated' },
            { label: 'Token', value: 'e2e-test-store-token-updated' },
        ],
        hasBulkDelete: true,
    });
});

test.describe('Store settings', () => {
    test.describe.configure({ mode: 'serial' });
    // Every Store is listed, and can be created, in All Stores
    test.beforeEach(async ({ page }) => startInAllStores(page));

    const storeCode = `e2e-store-settings-${Date.now()}`;
    let fixtures: ScopeFixtures;
    let storeId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    const openStore = async (page: Page) => {
        const dp = detailPage(page);
        await dp.gotoExisting(storeId);
        await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
        await page.waitForLoadState('networkidle');
        return dp;
    };

    test('should show the default store in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        // The default Store's code is shown as it is, "default-store"
        await expect(lp.getRows().filter({ hasText: 'default-store' }).first()).toBeVisible();
        await lp.search(storeCode);
        await expect(lp.getRows().filter({ hasText: storeCode })).toHaveCount(1);
        await saveScreenshot(page, 'a4-stores-list');
    });

    // OSS-1999 — the server refuses Store.defaultSalesChannel without ReadSettings or
    // ReadSalesChannel in the Store, and that error would fail the whole Store list
    test('should list stores for a store reader without sales channel access', async ({ browser }) => {
        const email = await fixtures.createAdministratorWithRole(
            `e2e-store-reader-${Date.now()}`,
            ['ReadStore'],
            { kind: 'STORE', storeId },
        );
        const { page, close } = await fixtures.signIn(browser, email);
        try {
            const listResponse = page.waitForResponse(
                response =>
                    response.url().includes('/admin-api') &&
                    (response.request().postData() ?? '').includes('query StoreList'),
            );
            // The explicit list: /stores opens a sole Store
            const lp = new BaseListPage(page, {
                path: '/stores?list=true',
                title: 'Stores',
                newButtonLabel: 'New Store',
            });
            await lp.goto();
            const response = await listResponse;
            expect(response.request().postData()).not.toContain('defaultSalesChannel');
            expect((await response.json()).errors).toBeUndefined();
            await lp.expectLoaded();
            await expect(lp.getRows().filter({ hasText: storeCode })).toHaveCount(1);
        } finally {
            await close();
        }
    });

    // It ends on a page in the Store, which is deleted afterwards, so it runs in a session of its own
    test('should show the default market and the sales channel of the store', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await openStore(page);
            await expect(
                page.getByTestId('store-markets').getByRole('row').filter({ hasText: storeCode }),
            ).toContainText('· Default');
            await expect(
                page.getByTestId('store-sales-channels').getByRole('link', { name: storeCode }),
            ).toBeVisible();
            await page.getByTestId('store-markets').scrollIntoViewIfNeeded();
            await saveScreenshot(page, 'a4-store-detail');

            await page.getByTestId('store-markets').getByRole('link', { name: storeCode }).click();
            await expect(page).toHaveURL(/\/markets\/[^/]+$/);
            await expect(page.getByTestId('page-heading')).toContainText(storeCode);
        });
    });

    test('should set the global catalog of the store and persist it', async ({ page }) => {
        const dp = await openStore(page);
        const globalCatalog = () => dp.formItem('Global catalog').getByRole('combobox');
        await expect(globalCatalog()).toContainText('Listed items only');

        await dp.selectOption('Global catalog', 'All global items');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated Store/);

        await page.reload();
        await expect(globalCatalog()).toContainText('All global items', { timeout: 10_000 });
        const { store } = await fixtures.gql(`query ($id: ID!) { store(id: $id) { globalCatalog } }`, {
            id: storeId,
        });
        expect(store.globalCatalog).toBe('ALL_EXCEPT');
    });

    // #2908 — the inventory tracking default is set per Store
    test('should toggle track inventory for the store and persist', async ({ page }) => {
        const dp = await openStore(page);
        const trackSwitch = () => dp.formItem('Track inventory by default').getByRole('switch');
        await expect(trackSwitch()).toBeChecked({ timeout: 10_000 });

        await trackSwitch().click();
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated Store/);
        await page.reload();
        await expect(trackSwitch()).not.toBeChecked({ timeout: 10_000 });
    });

    // The out-of-stock threshold is set per Store, not in Global Settings
    test('should update the out of stock threshold for the store and persist', async ({ page }) => {
        const dp = await openStore(page);
        const thresholdInput = () => dp.formItem('Out of stock threshold').getByRole('spinbutton');
        await expect(thresholdInput()).toHaveValue('0', { timeout: 10_000 });

        // A cleared threshold is flagged in place and not sent as null, which the server rejects
        await thresholdInput().fill('');
        await dp.clickUpdate();
        await expect(dp.formItem('Out of stock threshold').getByText('This field is required')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

        await thresholdInput().fill('-5');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated Store/);
        await page.reload();
        await expect(thresholdInput()).toHaveValue('-5', { timeout: 10_000 });
    });

    // #4995 — the Appearance PageBlock must be a direct PageLayout child or it is silently omitted
    test('should update the store color from the appearance card', async ({ page }) => {
        let storeColors: Record<string, string> = {};
        await page.route('**/admin-api**', async route => {
            const body = route.request().postData() ?? '';
            if (body.includes('GetSettingsStoreValue')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ data: { getSettingsStoreValue: storeColors } }),
                });
            } else if (body.includes('SetSettingsStoreValue')) {
                const request = route.request().postDataJSON();
                storeColors = request.variables.input.value;
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        data: {
                            setSettingsStoreValue: {
                                key: request.variables.input.key,
                                result: true,
                                error: null,
                            },
                        },
                    }),
                });
            } else {
                await route.fallback();
            }
        });

        await openStore(page);
        const appearanceCard = page
            .getByText('Appearance', { exact: true })
            .locator('xpath=ancestor::*[@data-slot="card"]');
        await expect(appearanceCard).toBeVisible();
        const colorSelect = appearanceCard.getByRole('combobox');
        await colorSelect.click();
        await page.getByRole('option', { name: 'Color 2' }).click();
        await expect(colorSelect).toContainText('Color 2');
        await expect.poll(() => Object.values(storeColors)).toContain('viz-2');
    });

    test('should hide store color controls without DashboardPlugin', async ({ page }) => {
        await openStore(page);
        await expect(page.getByText('Appearance')).toHaveCount(0);
    });
});

// OSS-2005 — the Store page reads the Markets and sales channels of the Store it shows, and opens them
// in that Store, also for an administrator whose Dashboard is on another Store
test.describe('Markets and sales channels of the Store page', () => {
    const storeCode = `e2e-store-other-${Date.now()}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let defaultStoreId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        defaultStoreId = await fixtures.defaultStoreId();
        storeId = await fixtures.createStore(storeCode);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    test("should show and open the store's markets and sales channels", async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await detailPage(page).gotoExisting(storeId);
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            const markets = page.getByTestId('store-markets');
            await expect(markets.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
            await expect(
                page.getByTestId('store-sales-channels').getByRole('link', { name: storeCode }),
            ).toBeVisible();
            // The price lists page works in the Dashboard's scope, which includes the Store
            await expect(markets.getByRole('link', { name: 'Price lists' })).toBeVisible();

            // The price check checks the Store of the page
            const check = page.waitForRequest(
                request =>
                    request.url().includes('/admin-api') &&
                    (request.postData() ?? '').includes('storeReadiness'),
            );
            await markets.getByRole('button', { name: 'Check for missing prices' }).click();
            expect((await check).postDataJSON().variables.storeIds).toEqual([storeId]);
            await markets.scrollIntoViewIfNeeded();
            await saveScreenshot(page, 'oss-2005-7-store-markets');

            await markets.getByRole('link', { name: storeCode }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/[^/?]+\\?store=${storeId}$`));
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
        });
    });

    // An administrator of two Stores, without a global role assignment, works in each of them
    test("should open the other store's markets for an administrator of both stores", async ({ browser }) => {
        const permissions = [
            'ReadStore',
            'ReadSettings',
            'ReadMarket',
            'ReadPriceList',
            'CreateSettings',
            'CreateMarket',
        ];
        const roleId = await fixtures.createRole({
            code: `two-store-settings-${Date.now()}`,
            description: 'Two Store settings',
            permissions,
        });
        const name = `two-store-admin-${Date.now()}`;
        await fixtures.createAdministrator(name, [
            { roleId, scope: { kind: 'STORE', storeId: defaultStoreId } },
            { roleId, scope: { kind: 'STORE', storeId } },
        ]);
        const { page, close } = await fixtures.signIn(browser, `${name}@test.com`);
        try {
            await startInStore(page, defaultStoreId);
            const marketsRequest = page.waitForRequest(
                request =>
                    request.url().includes('/admin-api') &&
                    (request.postData() ?? '').includes('StoreSettingsMarkets'),
            );
            await detailPage(page).gotoExisting(storeId);
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            expect((await marketsRequest).headers()['vendure-store']).toBe(storeId);
            const markets = page.getByTestId('store-markets');
            await expect(markets.getByRole('link', { name: storeCode })).toBeVisible({ timeout: 10_000 });
            // The price lists page works in the Dashboard's Store
            await expect(markets.getByRole('link', { name: 'Price lists' })).toHaveCount(0);

            // The Market page reads the Market in the Store of the page, not in the Dashboard's
            await markets.getByRole('link', { name: storeCode }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/[^/?]+\\?store=${storeId}$`));
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });

            // A new Market is created in the Store of the page, which the page names
            await page.goBack();
            await markets.getByRole('link', { name: 'Add Market' }).click();
            await expect(page).toHaveURL(new RegExp(`/markets/new\\?.*store=${storeId}`));
            await expect(page.getByTestId('settings-page-store-label')).toContainText(storeCode, {
                timeout: 10_000,
            });
            await expect(page.getByTestId('store-picker')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-7-new-market-in-store-of-page');
        } finally {
            await close();
        }
    });
});

test.describe('Store settings of a shop with one Store', () => {
    /** The answer to the Store page's question how much there is to set up. */
    const answerSetup = (page: Page, counts: { markets: number; salesChannels: number }) =>
        page.route(
            url => url.pathname.endsWith('/admin-api'),
            async route => {
                if (!(route.request().postData() ?? '').includes('query StoreSetup(')) {
                    return route.fallback();
                }
                const market = { id: '1', currencyCode: 'EUR', countries: [{ name: 'Germany' }] };
                return route.fulfill({
                    json: {
                        data: {
                            store: {
                                markets: { items: [market], totalItems: counts.markets },
                                salesChannels: { totalItems: counts.salesChannels },
                            },
                        },
                    },
                });
            },
        );

    test.beforeEach(async ({ page }) => {
        await showOnlyDefaultStore(page);
        await startInStore(page, DEFAULT_STORE_ID);
    });

    test('should say where it sells in one line, and show the tables on request', async ({ page }) => {
        await answerSetup(page, { markets: 1, salesChannels: 1 });
        await detailPage(page).gotoExisting(DEFAULT_STORE_ID);
        const line = page.getByTestId('store-selling-in');
        await expect(line).toContainText('Selling in Germany (EUR)', { timeout: 10_000 });
        await expect(page.getByTestId('store-markets')).toHaveCount(0);
        await expect(page.getByTestId('store-sales-channels')).toHaveCount(0);

        await line.getByRole('button', { name: 'Add country / storefront' }).click();
        await expect(line).toHaveCount(0);
        await expect(page.getByTestId('store-markets')).toBeFocused();
        await expect(page.getByRole('link', { name: 'Add Market' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Add Sales Channel' })).toBeVisible();
    });

    test('should show the tables with several markets', async ({ page }) => {
        await answerSetup(page, { markets: 2, salesChannels: 1 });
        await detailPage(page).gotoExisting(DEFAULT_STORE_ID);
        await expect(page.getByTestId('store-markets')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('store-selling-in')).toHaveCount(0);
    });
});

// #5179 — deleting the Store you are switched into must recover the active scope without a full
// page reload: the provider must notice that the Store is gone and choose another scope.
//
// Runs in a session of its own: deleting a Store deletes the sessions active in it.
test('should recover the active store after deleting the current one', async ({ browser }) => {
    test.setTimeout(60_000);
    const storeCode = `e2e-active-del-${Date.now()}`;
    const fixtures = await ScopeFixtures.open(browser);
    try {
        const deletedStoreId = await fixtures.createStore(storeCode);
        // The UI deletes this Store, so it is cleaned up by its code below, if it is still there
        fixtures.storeIds.splice(fixtures.storeIds.indexOf(deletedStoreId), 1);
        // A second Store keeps several Stores after the delete, so the admin lands in the first Store
        await fixtures.createStore(`e2e-active-other-${Date.now()}`);
        await withOwnSession(browser, async page => {
            await page.goto('/');
            const switcher = page.getByTestId('scope-switcher');
            await switcher.getByRole('button').first().click();
            const search = page.getByRole('textbox', { name: 'Search Stores and Sellers' });
            await search.fill(storeCode);
            await page.getByRole('menuitem', { name: storeCode }).click();
            await expect(switcher).toContainText(storeCode, { timeout: 10_000 });

            // Delete the active Store through the list, with client-side navigation only
            const sidebar = page.locator('[data-slot="sidebar"]');
            const storesLink = sidebar.getByRole('link', { name: 'Stores', exact: true });
            if (!(await storesLink.isVisible().catch(() => false))) {
                await sidebar.getByRole('link', { name: 'Settings', exact: true }).click();
            }
            await storesLink.click();
            const lp = listPage(page);
            await lp.expectLoaded();
            // Outside a global context the list shows the active Store only
            await expect(lp.getRows()).toHaveCount(1);
            await expect(lp.newButton).toHaveCount(0);
            await lp.getRows().filter({ hasText: storeCode }).getByRole('checkbox').click();
            await page
                .getByRole('toolbar', { name: 'Bulk actions' })
                .getByRole('button', { name: 'Actions', exact: true })
                .click();
            await page.locator('[role="menu"]').getByText('Delete', { exact: true }).click();
            await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Delete' }).click();
            await lp.expectSuccessToast();

            await expect(switcher).not.toContainText(storeCode, { timeout: 10_000 });
            // A global admin of several Stores falls back to the first Store
            await expect(switcher).toContainText('default-store', { timeout: 10_000 });
        });
    } finally {
        await fixtures
            .gql(
                `query ($code: String!) { stores(options: { filter: { code: { eq: $code } } }) { items { id } } }`,
                {
                    code: storeCode,
                },
            )
            .then(async ({ stores }) => {
                for (const store of stores.items) {
                    await fixtures.gql(`mutation ($id: ID!) { deleteStore(id: $id) { result } }`, {
                        id: store.id,
                    });
                }
            })
            .catch(() => undefined);
        await fixtures.cleanUp();
    }
});
