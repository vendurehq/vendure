import { type Page } from '@playwright/test';
import path from 'node:path';

/**
 * Saves a screenshot of the page as `<name>.png` in the folder named by `E2E_SCREENSHOT_DIR`,
 * for pull request descriptions. Does nothing when the variable is not set. A full-page screenshot
 * resizes the page, which closes an open popup, so pass `fullPage: false` to keep one open.
 */
export async function saveScreenshot(page: Page, name: string, options: { fullPage?: boolean } = {}) {
    const dir = process.env.E2E_SCREENSHOT_DIR;
    if (!dir) {
        return;
    }
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: options.fullPage ?? true });
}
