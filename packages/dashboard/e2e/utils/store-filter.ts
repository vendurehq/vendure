import { expect, type Page } from '@playwright/test';

/** The chip of the Store filter of a list. A list without a Store filter set has none. */
export const storeFilterChip = (page: Page) =>
    page.locator('[data-slot="chip-edit"]').filter({ hasText: /^Store/ });

const storeSearch = (page: Page) => page.getByRole('combobox', { name: 'Store', exact: true });

async function chooseStore(page: Page, storeCode: string) {
    await storeSearch(page).fill(storeCode);
    await page.getByRole('option', { name: storeCode, exact: true }).click();
    await expect(storeSearch(page)).toBeHidden();
    await expect(storeFilterChip(page)).toContainText(storeCode);
}

/** Opens the Store filter of a list that has none set, from the Filter menu. */
export async function openNewStoreFilter(page: Page) {
    await page.getByTestId('dt-add-filter-trigger').click();
    await page.getByRole('menuitem', { name: 'Store', exact: true }).click();
    await expect(storeSearch(page)).toBeVisible();
}

/** Filters a list by a Store, from the Filter menu. */
export async function addStoreFilter(page: Page, storeCode: string) {
    await openNewStoreFilter(page);
    await chooseStore(page, storeCode);
}

/** Picks another Store in the Store filter which a list has set. */
export async function changeStoreFilter(page: Page, storeCode: string) {
    await storeFilterChip(page).click();
    await chooseStore(page, storeCode);
}

/** Removes the Store filter of a list, which then shows every Store. */
export async function removeStoreFilter(page: Page) {
    await page.getByRole('button', { name: 'Remove Store filter' }).click();
    await expect(storeFilterChip(page)).toHaveCount(0);
}

/** Checks that the Filter menu of a list has other filters, but none for the Store. */
export async function expectNoStoreFilter(page: Page) {
    await page.getByTestId('dt-add-filter-trigger').click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Store', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
}
