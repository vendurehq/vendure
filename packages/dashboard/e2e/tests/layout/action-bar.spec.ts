import { expect, test } from '@playwright/test';

import { expectNoOverlap } from '../../utils/saved-views.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// The page and its extension buttons: fixtures/form-inputs-test-dashboard/action-bar-test-page.tsx
for (const width of [390, 640, 767]) {
    test(`keeps every item of a full action bar in view at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/action-bar-test');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const picker = button('Store a-store-with-a-long-name');
        const help = button('Help');
        const items = [
            page.locator('[data-slot="breadcrumb-page"]'),
            picker,
            help,
            button('Sync inventory'),
            button('Export records'),
            button('New record'),
        ];
        await expect(items[0]).toHaveText('Action bar test', { timeout: 15_000 });

        for (const [index, item] of items.entries()) {
            await expect(item).toBeInViewport({ ratio: 1 });
            for (const other of items.slice(index + 1)) {
                await expectNoOverlap(item, other);
            }
        }
        await saveScreenshot(page, `oss-2005-10b-action-bar-${width}`, { fullPage: false });

        // The extension places its "Help" after the picker
        const pickerBox = await picker.boundingBox();
        const helpBox = await help.boundingBox();
        expect(helpBox!.y).toBe(pickerBox!.y);
        expect(helpBox!.x).toBeGreaterThan(pickerBox!.x);
    });
}
