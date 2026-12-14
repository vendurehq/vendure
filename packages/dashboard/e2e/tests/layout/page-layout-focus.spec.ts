import { expect, test } from '@playwright/test';

// OSS-1934 — the page layout changes at 768px. On a page with only main blocks, a field must stay
// the same element, or the keyboard focus falls to the page body.
test('keeps the focus and the unsaved values of the role form across the mobile breakpoint', async ({
    page,
}) => {
    await page.setViewportSize({ width: 767, height: 900 });
    await page.goto('/roles/new');

    const description = page.getByLabel('Description', { exact: true });
    const code = page.getByLabel('Code', { exact: true });
    await description.fill('Unsaved role');
    await description.press('Tab');
    await expect(code).toBeFocused();

    const mainColumn = page.locator('[data-column="main"]');
    let typed = '';
    for (const width of [768, 767, 768, 767]) {
        await page.setViewportSize({ width, height: 900 });
        // Only the desktop layout marks the main column
        await expect(mainColumn).toHaveCount(width >= 768 ? 1 : 0);
        await expect(code).toBeFocused();
        await page.keyboard.type('a');
        typed += 'a';
        await expect(code).toHaveValue(typed);
        await expect(description).toHaveValue('Unsaved role');
    }

    await page.keyboard.press('Shift+Tab');
    await expect(description).toBeFocused();
});
