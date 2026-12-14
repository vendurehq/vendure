import { expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// OSS-1934 — the page layout changes at 768px. A field in a main block must stay the same
// element, or the keyboard focus falls to the page body.
test('keeps the focus and the unsaved value of a main field across the mobile breakpoint', async ({
    page,
}) => {
    const client = new VendureAdminClient(page);
    await client.login();
    const { products } = await client.gql(`query { products(options: { take: 1 }) { items { id } } }`);
    await page.setViewportSize({ width: 767, height: 900 });
    await page.goto(`/products/${products.items[0].id}`);

    const name = page.getByLabel('Product name', { exact: true });
    const slug = page.getByLabel('Slug', { exact: true });
    await name.fill('Unsaved name');
    await name.press('Tab');
    await expect(slug).toBeFocused();

    const mainColumn = page.locator('[data-column="main"]');
    for (const width of [768, 767, 768, 767]) {
        await page.setViewportSize({ width, height: 900 });
        // Only the desktop layout has a main column
        await expect(mainColumn).toHaveCount(width >= 768 ? 1 : 0);
        await expect(slug).toBeFocused();
        await expect(name).toHaveValue('Unsaved name');
    }

    await page.keyboard.press('Shift+Tab');
    await expect(name).toBeFocused();
});
