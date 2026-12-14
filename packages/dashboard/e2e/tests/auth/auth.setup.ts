import { expect, test as setup } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VITE_PORT } from '../../constants.js';
import { ScopeFixtures, setDashboardScope } from '../../utils/scope-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authFile = path.join(__dirname, `../../.auth/admin-${VITE_PORT}.json`);

setup('authenticate as admin', async ({ page, browser }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill('superadmin');
    await page.getByPlaceholder('Password').fill('superadmin');
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Wait until redirected away from login
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
    // The tests work in the default Store unless they switch to All Stores. A global admin of a
    // single Store would start in All Stores, so the Store is selected here.
    const fixtures = await ScopeFixtures.open(browser);
    try {
        await setDashboardScope(page, { kind: 'STORE', storeId: await fixtures.defaultStoreId() });
    } finally {
        await fixtures.cleanUp();
    }
    await expect
        .poll(() => page.evaluate(() => localStorage.getItem('vendure-active-scope')), { timeout: 15_000 })
        .toContain('"kind":"STORE"');

    await page.context().storageState({ path: authFile });
});
