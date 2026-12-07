import { type Browser, expect, type Page } from '@playwright/test';

import { LoginPage } from '../page-objects/login-page.js';

/**
 * Runs a test in a session of its own, as the superadmin unless other credentials are given. A
 * request in a Store makes it the session's active Channel, and deleting the Store deletes that
 * session, which must not be the one the other suites share. A spec that works in a Store it
 * deletes afterwards should use this.
 */
export async function withOwnSession(
    browser: Browser,
    run: (page: Page) => Promise<void>,
    credentials: { username: string; password: string } = { username: 'superadmin', password: 'superadmin' },
) {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
        const page = await context.newPage();
        const loginPage = new LoginPage(page);
        await loginPage.goto();
        await loginPage.login(credentials.username, credentials.password);
        await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
        await run(page);
    } finally {
        await context.close();
    }
}
