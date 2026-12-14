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

for (const [from, to] of [
    [767, 768],
    [768, 767],
]) {
    test(`keeps the focus on a changed permission switch from ${from}px to ${to}px`, async ({ page }) => {
        await page.setViewportSize({ width: from, height: 900 });
        await page.goto('/roles/new');

        const permission = (name: string) => page.getByRole('switch', { name, exact: true });
        const update = permission('UpdateAsset');
        await permission('ReadAsset').focus();
        await page.keyboard.press('Tab');
        await expect(update).toBeFocused();
        await page.keyboard.press('Space');
        await expect(update).toBeChecked();
        const element = await update.elementHandle();

        const mainColumn = page.locator('[data-column="main"]');
        for (const width of [to, from, to]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(mainColumn).toHaveCount(width >= 768 ? 1 : 0);
            await expect(update).toBeFocused();
            await expect(update).toBeChecked();
            expect(await update.evaluate((current, before) => current === before, element)).toBe(true);

            await page.keyboard.press('Tab');
            await expect(permission('DeleteAsset')).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(update).toBeFocused();
        }
    });
}

// OSS-1944 — a list is one full-width block. Its search field must stay the same element too.
for (const { path, placeholder } of [
    { path: '/products', placeholder: 'Search products...' },
    { path: '/orders', placeholder: 'Search orders...' },
]) {
    for (const [from, to] of [
        [767, 768],
        [768, 767],
    ]) {
        test(`keeps the focus in the search field of ${path} from ${from}px to ${to}px`, async ({ page }) => {
            await page.setViewportSize({ width: from, height: 900 });
            await page.goto(path);

            const search = page.getByPlaceholder(placeholder, { exact: true });
            const previous = page.getByRole('tab', { name: 'All', exact: true });
            const next = page.getByRole('button', { name: 'Filter', exact: true });
            await previous.focus();
            await page.keyboard.press('Tab');
            await expect(search).toBeFocused();
            await page.keyboard.type('abc');
            await page.keyboard.press('ArrowLeft');
            const element = await search.elementHandle();

            const mainColumn = page.locator('[data-column="main"]');
            for (const width of [to, from, to]) {
                await page.setViewportSize({ width, height: 900 });
                await expect(mainColumn).toHaveCount(width >= 768 ? 1 : 0);
                await expect(search).toBeFocused();
                await expect(search).toHaveValue('abc');
                expect(
                    await search.evaluate(
                        (current, before) => [
                            current === before,
                            (current as HTMLInputElement).selectionStart,
                        ],
                        element,
                    ),
                ).toEqual([true, 2]);
            }

            await page.keyboard.press('Tab');
            await expect(next).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(search).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(previous).toBeFocused();
        });
    }
}
