import { expect, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';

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
        await expect(sidebar.getByText('Insights', { exact: true })).toBeVisible();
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

    test('keeps the active Store across a reload and sends it in the Store header', async ({
        page,
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const storeId = await fixtures.createStore(`e2e-sidebar-scope-${Date.now()}`);
            await page.goto('/');
            // The default scope is the first Store
            await expect
                .poll(() => page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE))
                .toContain('"kind":"STORE"');

            // Saved as a switch saves it: for the headers, and in the user settings, which win
            await page.evaluate(
                ({ key, settingsKey, id }) => {
                    const scope = { kind: 'STORE', storeId: id };
                    localStorage.setItem(key, JSON.stringify(scope));
                    const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
                    localStorage.setItem(settingsKey, JSON.stringify({ ...settings, activeScope: scope }));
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
        } finally {
            await fixtures.cleanUp();
        }
    });
});
