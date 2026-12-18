import { expect, test as setup } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VITE_PORT } from '../../constants.js';
import { setDashboardScope } from '../../utils/scope-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authFile = path.join(__dirname, `../../.auth/admin-${VITE_PORT}.json`);

setup('authenticate as admin', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill('superadmin');
    await page.getByPlaceholder('Password').fill('superadmin');
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Wait until redirected away from login
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
    // A global administrator works in All Stores. A test that needs a Store opens its page in that
    // Store: with the `store` or `storeId` search param, or with the page's Store picker.
    await setDashboardScope(page, { kind: 'GLOBAL' });
    await expect
        .poll(() => page.evaluate(() => localStorage.getItem('vendure-active-scope')), { timeout: 15_000 })
        .toContain('"kind":"GLOBAL"');

    await page.context().storageState({ path: authFile });
});
