import { expect, type Page } from '@playwright/test';

/** The "Working as" menu of the sidebar. Only an administrator of several Stores or Sellers without a global role has it. */
export const workingAs = (page: Page) => page.getByTestId('scope-switcher');

const search = (page: Page) => page.getByRole('textbox', { name: 'Search Stores and Sellers' });

export async function openWorkingAs(page: Page) {
    await workingAs(page).getByRole('button').first().click();
    await expect(search(page)).toBeVisible();
    // Wait for the opening animation, so that screenshots show the menu fully opaque. Another menu can
    // still be closing.
    await expect(page.getByRole('menu').filter({ has: search(page) })).toHaveCSS('opacity', '1');
}

/** Picks the Store or Seller to work in, by its name. */
export async function workAs(page: Page, name: string) {
    await openWorkingAs(page);
    await search(page).fill(name);
    await page.getByRole('menuitem', { name }).click();
    await expect(workingAs(page)).toContainText(name);
}

/** Opens the profile page from the user menu, without a page load, and picks the default content language there. */
export async function pickDefaultContentLanguage(page: Page, language: string) {
    await page.locator('[data-sidebar="footer"] [data-sidebar="menu-button"]').last().click();
    await page.getByRole('menuitem', { name: 'Profile' }).click();
    const select = page.getByTestId('default-content-language-select');
    await select.click();
    await page.getByRole('option', { name: language, exact: true }).click();
    await expect(select).toContainText(language);
}
