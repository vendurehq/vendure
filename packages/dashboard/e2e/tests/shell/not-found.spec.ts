import { expect, test } from '@playwright/test';

// OSS-1736 — an unknown path showed the plain text "Not Found"
test.describe('Unknown path', () => {
    for (const path of ['/does-not-exist', '/products/1/does/not/exist']) {
        test(`shows the not-found state in the app shell at ${path}`, async ({ page }) => {
            await page.goto(path);

            await expect(page.getByText('Page not found')).toBeVisible();
            await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
            await expect(page.locator('#boot-splash')).toHaveCount(0);
            await page.getByRole('link', { name: 'Go to dashboard' }).click();
            await expect(page).toHaveURL(url => url.pathname.endsWith('/'));
            await expect(page.getByText('Page not found')).toHaveCount(0);
        });
    }

    test.describe('signed out', () => {
        test.use({ storageState: { cookies: [], origins: [] } });

        test('goes to the sign-in page', async ({ page }) => {
            await page.goto('/does-not-exist');

            await expect(page).toHaveURL(/\/login\?redirect=/);
        });
    });
});
