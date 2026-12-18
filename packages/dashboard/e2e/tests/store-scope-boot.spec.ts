import { type Browser, expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE } from '../../src/lib/storage-keys.js';
import { LoginPage } from '../page-objects/login-page.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures } from '../utils/scope-fixtures.js';

// OSS-2043 — an administrator of one Store opens the Dashboard without a usable stored scope.
// The server refuses their requests without a Store header, the settings read too, and the
// Dashboard waited for those settings before it chose a Store.
test.describe('Boot of an administrator of one Store', () => {
    let fixtures: ScopeFixtures;
    let storeId: string;
    let adminName: string;

    test.beforeAll(async ({ browser }) => {
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        adminName = `store-scope-boot-${suffix}`;
        fixtures = await ScopeFixtures.open(browser);
        // Not the default Store: the server checks a request without a Store header there
        storeId = await fixtures.createStore(`store-scope-boot-${suffix}`);
        const roleId = await fixtures.createRole({
            code: `store-scope-boot-${suffix}`,
            description: 'Catalog access',
            permissions: ['ReadCatalog'],
        });
        await fixtures.createAdministrator(adminName, [{ roleId, scope: { kind: 'STORE', storeId } }]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    /** Signs in as the administrator in a clean browser, then reloads with the given stored scope. */
    async function reloadWithStoredScope(browser: Browser, storedScope: object | null) {
        const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        const page = await context.newPage();
        const loginPage = new LoginPage(page);
        await loginPage.goto();
        await loginPage.login(`${adminName}@test.com`, E2E_ADMIN_PASSWORD);
        await expectDashboard(page);
        await page.evaluate(
            ([key, value]) => (value ? localStorage.setItem(key, value) : localStorage.removeItem(key)),
            [LS_KEY_ACTIVE_SCOPE, storedScope ? JSON.stringify(storedScope) : ''] as const,
        );
        await page.reload();
        return { page, close: () => context.close() };
    }

    async function expectDashboard(page: Page) {
        await expect(
            page.locator('[data-sidebar="menu-button"]').filter({ hasText: 'Products' }),
        ).toBeVisible({ timeout: 15_000 });
    }

    function readStoredScope(page: Page) {
        return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), LS_KEY_ACTIVE_SCOPE);
    }

    test('opens in their Store when the global scope is stored', async ({ browser }) => {
        const { page, close } = await reloadWithStoredScope(browser, { kind: 'GLOBAL' });
        try {
            await expectDashboard(page);
            expect(await readStoredScope(page)).toEqual({ kind: 'STORE', storeId });
        } finally {
            await close();
        }
    });

    test('opens in their Store when no scope is stored', async ({ browser }) => {
        const { page, close } = await reloadWithStoredScope(browser, null);
        try {
            await expectDashboard(page);
            expect(await readStoredScope(page)).toEqual({ kind: 'STORE', storeId });
        } finally {
            await close();
        }
    });
});
