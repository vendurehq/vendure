import { expect, test } from '@playwright/test';

// #4729 started as "alerts from a second plugin never poll". Alerts are removed in
// Vendure 4 (OSS-1685): `defineDashboardExtension({ alerts })` still compiles but does
// nothing. The fixtures still wire AlertTestPlugin, which contributes a single always-on
// alert, so this test pins that such an extension loads and draws no bell.
test.describe('Issue 4729 — dashboard alerts with multiple extension plugins', () => {
    test('loads an extension that defines alerts and draws no alert bell', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

        // The removed alerts provider first polled after 5 seconds; wait past that.
        await page.waitForTimeout(6_000);
        await expect(page.locator('button:has(svg.lucide-bell)')).toHaveCount(0);
    });
});
