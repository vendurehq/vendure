import { expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { withOwnSession } from '../../utils/own-session.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

test.describe('Dashboard shell sidebar', () => {
    test('shows the platform sidebar-toggle shortcut', async ({ page }) => {
        await page.goto('/');
        const trigger = page.locator('[data-sidebar="trigger"]').first();
        await trigger.hover();
        await expect(page.getByText(/Toggle sidebar/)).toBeVisible();
        await expect(page.getByText(/(⌘B|Ctrl\+B)/)).toBeVisible();
    });

    test('navigates with keytips and restores a collapsed sidebar', async ({ page }) => {
        await page.goto('/');
        const sidebar = page.locator('[data-slot="sidebar"]');
        await page.locator('[data-sidebar="trigger"]').first().click();
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();
        await page.keyboard.up('g');
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await page.waitForTimeout(1_750);
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await page.keyboard.up('g');
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await page.keyboard.press('p');
        await page.keyboard.up('g');
        await expect(page).toHaveURL(/\/products(?:\?.*)?$/);
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');
    });

    test('collapses administration while showing keytips and restores it afterwards', async ({ page }) => {
        await page.goto('/global-settings');
        const sidebar = page.locator('[data-slot="sidebar"]');
        const globalSettings = sidebar.getByText('Global Settings', { exact: true });
        await expect(globalSettings).toBeVisible();

        await page.keyboard.down('g');
        await expect(globalSettings).toBeHidden();
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();

        await page.keyboard.up('g');
        await expect(globalSettings).toBeVisible();

        await page.goto('/');
        await expect(sidebar.getByText('Home', { exact: true })).toBeVisible();
        await page.keyboard.down('g');
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();
        await page.keyboard.press('s');
        await page.keyboard.up('g');
        await expect(page).toHaveURL(/\/global-settings$/);
    });

    test('does not trigger navigation while typing', async ({ page }) => {
        await page.goto('/profile');
        const firstName = page
            .locator('[data-slot="field"]')
            .filter({ hasText: 'First name' })
            .getByRole('textbox');
        await firstName.focus();
        await page.keyboard.type('gp');
        await expect(page).toHaveURL(/\/profile$/);
    });

    test('keeps the active Store across a reload and sends it in the Store header', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            await withOwnSession(browser, async page => {
                const storeId = await fixtures.createStore(`e2e-sidebar-scope-${Date.now()}`);
                await page.goto('/');
                // The default scope of a global admin is All Stores
                await expect
                    .poll(() => page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE))
                    .toContain('"kind":"GLOBAL"');

                // Saved as a switch saves it: for the headers, and in the user settings, which win
                await page.evaluate(
                    ({ key, settingsKey, id }) => {
                        const scope = { kind: 'STORE', storeId: id };
                        localStorage.setItem(key, JSON.stringify(scope));
                        const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
                        localStorage.setItem(
                            settingsKey,
                            JSON.stringify({ ...settings, activeScope: scope }),
                        );
                    },
                    { key: LS_KEY_ACTIVE_SCOPE, settingsKey: LS_KEY_USER_SETTINGS, id: storeId },
                );
                const storeRequest = page.waitForRequest(
                    request =>
                        request.url().includes('admin-api') && request.headers()['vendure-store'] === storeId,
                );
                await page.reload();
                const request = await storeRequest;
                expect(request.headers()['vendure-token']).toBeUndefined();
                await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
                // The scope is still covered, so it is kept rather than replaced by the first Store
                await page.waitForLoadState('networkidle');
                const stored = await page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE);
                expect(JSON.parse(stored ?? '{}')).toEqual({ kind: 'STORE', storeId });
            });
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// The scope switcher, the Market picker and the content language menu
test.describe('Scope switcher', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const alphaCode = `e2e-a3-alpha-${suffix}`;
    const betaCode = `e2e-a3-beta-${suffix}`;
    const sellerName = `E2E A3 Seller ${suffix}`;
    const storeAdminName = `a3-store-admin-${suffix}`;
    const sellerAdminName = `a3-seller-admin-${suffix}`;
    const globalAdminName = `a3-global-admin-${suffix}`;
    const twoStoreAdminName = `a3-two-store-admin-${suffix}`;
    let fixtures: ScopeFixtures;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const alphaId = await fixtures.createStore(alphaCode);
        const betaId = await fixtures.createStore(betaCode);
        await fixtures.gql(`mutation ($input: CreateMarketInput!) { createMarket(input: $input) { id } }`, {
            input: {
                storeId: betaId,
                code: `ch-${suffix}`,
                currencyCode: 'CHF',
                defaultLanguageCode: 'en',
                pricesIncludeTax: true,
            },
        });
        const sellerId = await fixtures.createSeller(sellerName);
        const storeRole = await fixtures.createRole({
            code: `a3-store-${suffix}`,
            description: 'A3 Store role',
            permissions: ['ReadCatalog'],
        });
        const sellerRole = await fixtures.createRole(
            { code: `a3-seller-${suffix}`, description: 'A3 Seller role', permissions: ['ReadCatalog'] },
            { sellerId },
        );
        await fixtures.createAdministrator(storeAdminName, [
            { roleId: storeRole, scope: { kind: 'STORE', storeId: alphaId } },
        ]);
        await fixtures.createAdministrator(sellerAdminName, [
            { roleId: sellerRole, scope: { kind: 'SELLER', sellerId } },
        ]);
        await fixtures.createAdministrator(globalAdminName, [
            { roleId: storeRole, scope: { kind: 'GLOBAL' } },
        ]);
        // The active scope query reads the Store's default SalesChannel, which needs ReadSettings
        const twoStoreRole = await fixtures.createRole({
            code: `a3-two-store-${suffix}`,
            description: 'A3 two-Store role',
            permissions: ['ReadCatalog', 'ReadStore', 'ReadSettings'],
        });
        await fixtures.createAdministrator(twoStoreAdminName, [
            { roleId: twoStoreRole, scope: { kind: 'STORE', storeId: alphaId } },
            { roleId: twoStoreRole, scope: { kind: 'STORE', storeId: betaId } },
        ]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    const switcher = (page: Page) => page.getByTestId('scope-switcher');
    const asAdmin = (name: string) => ({ username: `${name}@test.com`, password: E2E_ADMIN_PASSWORD });
    const search = (page: Page) => page.getByRole('textbox', { name: 'Search Stores and Sellers' });

    async function openSwitcher(page: Page) {
        await switcher(page).getByRole('button').first().click();
        await expect(search(page)).toBeVisible();
        // Wait for the opening animation, so that screenshots show the menu fully opaque
        await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
    }

    async function switchTo(page: Page, label: string) {
        await openSwitcher(page);
        await search(page).fill(label);
        await page.getByRole('menuitem', { name: label }).click();
        await expect(switcher(page)).toContainText(label);
    }

    test('offers All Stores, the Stores and the Sellers to a global admin, and searches them', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await page.goto('/products');
            await openSwitcher(page);
            await expect(page.getByRole('menuitem', { name: 'All Stores' })).toBeVisible();
            await saveScreenshot(page, 'a3-switcher-open');

            await search(page).fill(suffix);
            await expect(page.getByRole('menuitem', { name: alphaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: betaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: sellerName })).toBeVisible();

            await search(page).fill(alphaCode);
            await expect(page.getByRole('menuitem', { name: alphaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: betaCode })).toHaveCount(0);
            await expect(page.getByRole('menuitem', { name: sellerName })).toHaveCount(0);
            await saveScreenshot(page, 'a3-switcher-search');

            // The default Store has no code to show, so its label is searched too
            await search(page).fill('Default');
            await expect(page.getByRole('menuitem', { name: 'Default channel' })).toBeVisible();
            await page.keyboard.press('Escape');
        });
    });

    test('switches the product list to another Store, and shows the Market picker for two Markets only', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await page.goto('/products');
            const rows = page.locator('tbody tr');
            await expect(rows.first()).toBeVisible();
            // Wait for the rows to replace the loading placeholders
            await expect(rows.first().locator('td').nth(2)).not.toHaveText('');
            const firstProduct = (await rows.first().locator('td').nth(2).innerText()).trim();
            expect(firstProduct).not.toBe('');

            await switchTo(page, betaCode);
            // The new Store sells none of the default Store's products
            await expect(page.getByText(firstProduct, { exact: true })).toHaveCount(0);
            const marketPicker = page.getByTestId('market-picker');
            await expect(marketPicker).toBeVisible();
            await marketPicker.click();
            await expect(page.getByRole('option', { name: new RegExp(`ch-${suffix}`) })).toBeVisible();
            await saveScreenshot(page, 'a3-market-picker');
            await page.keyboard.press('Escape');

            await switchTo(page, alphaCode);
            await expect(marketPicker).toHaveCount(0);

            await openSwitcher(page);
            await page.getByRole('menuitem', { name: 'All Stores' }).click();
            await expect(switcher(page)).toContainText('All Stores');
            await expect(page.getByRole('menu')).toHaveCount(0);
            await expect(rows.first().locator('td').nth(2)).not.toHaveText('');
            await saveScreenshot(page, 'a3-all-stores-active');
        });
    });

    // A scope with a Store is never global on the server, so a global admin with no saved scope
    // opens in All Stores
    test('opens in All Stores for a global admin with no saved scope', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                await expect(switcher(page)).toContainText('All Stores');
                await expect
                    .poll(() => page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE))
                    .toBe(JSON.stringify({ kind: 'GLOBAL' }));
                await saveScreenshot(page, 'default-scope-global-admin');
            },
            asAdmin(globalAdminName),
        );
    });

    test('opens in the first Store for an admin of several Stores with no saved scope', async ({
        browser,
    }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                await expect(switcher(page)).toContainText(alphaCode);
                await saveScreenshot(page, 'default-scope-store-admin');
            },
            asAdmin(twoStoreAdminName),
        );
    });

    test('shows no switcher to the admin of one Store', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
                await expect(page.getByTestId('content-language-menu')).toBeVisible();
                await expect(switcher(page)).toHaveCount(0);
                await saveScreenshot(page, 'a3-single-scope-hidden');
            },
            asAdmin(storeAdminName),
        );
    });

    test('shows no switcher but the content languages to the admin of one Seller', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
                await expect(switcher(page)).toHaveCount(0);
                // A Seller outside a Store has no Market, so the GlobalSettings languages are offered
                await page.getByTestId('content-language-menu').click();
                await expect(
                    page.getByRole('menuitem').filter({ hasNotText: 'Manage Languages' }).first(),
                ).toBeVisible();
            },
            asAdmin(sellerAdminName),
        );
    });
});

// Reading Store.defaultSalesChannel needs ReadSettings or ReadSalesChannel, so the scope queries
// must not read it for an admin who has neither. An admin without a global role assignment also
// reads the list of their Stores in a Store they cover.
test.describe('Scope switcher for a Store admin without SalesChannel permissions', () => {
    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const firstCode = `e2e-no-sc-first-${suffix}`;
    const secondCode = `e2e-no-sc-second-${suffix}`;
    const adminName = `no-sc-store-admin-${suffix}`;
    let fixtures: ScopeFixtures;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const firstId = await fixtures.createStore(firstCode);
        const secondId = await fixtures.createStore(secondCode);
        const roleId = await fixtures.createRole({
            code: `no-sc-store-${suffix}`,
            description: 'Store role without ReadSettings or ReadSalesChannel',
            permissions: ['ReadCatalog'],
        });
        await fixtures.createAdministrator(adminName, [
            { roleId, scope: { kind: 'STORE', storeId: firstId } },
            { roleId, scope: { kind: 'STORE', storeId: secondId } },
        ]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    /** Runs the action and returns the body of the ActiveScope response it causes. */
    async function activeScopeResponse(page: Page, action: () => Promise<unknown>) {
        const [response] = await Promise.all([
            page.waitForResponse(r => !!r.request().postData()?.includes('query ActiveScope')),
            action(),
        ]);
        return response.json();
    }

    test('names the active Store and keeps it', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                const switcher = page.getByTestId('scope-switcher');
                const first = await activeScopeResponse(page, () => page.goto('/products'));
                expect(first.errors).toBeUndefined();
                expect(first.data.activeScope.store.code).toBe(firstCode);
                await expect(switcher).toContainText(firstCode);
                await switcher.getByRole('button').first().click();
                await expect(page.getByRole('menuitem', { name: secondCode })).toBeVisible();
                await saveScreenshot(page, 'no-sc-store-admin-switcher');
                await page.keyboard.press('Escape');

                // A refused Store would make the provider move on to the next one
                const afterReload = await activeScopeResponse(page, () => page.reload());
                expect(afterReload.errors).toBeUndefined();
                await expect
                    .poll(() => page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE))
                    .toContain('"kind":"STORE"');
                await expect(switcher).toContainText(firstCode);
            },
            { username: `${adminName}@test.com`, password: E2E_ADMIN_PASSWORD },
        );
    });
});
