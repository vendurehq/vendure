import { type BrowserContextOptions, expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { LoginPage } from '../../page-objects/login-page.js';
import { serveSettingsStore } from '../../utils/saved-views.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

/**
 * The price editor: the prices of several variants in several price lists side by side. Each run
 * creates its own Store with an EUR Market, lists the Laptop in it and prices one of its variants
 * in the Store's EUR base list, so the other variants miss an EUR price. The suite signs in with its
 * own session, for the same reason as the price list suite: deleting the Store deletes the session
 * that made a request in it.
 */
test.describe('price editor', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = Date.now();
    const storeCode = `e2e-price-editor-${suffix}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let marketId: string;
    let eurBaseId: string;
    let contractId: string;
    // Enough EUR lists to fill the 20 columns, with one more to try past the limit
    const extraIds: string[] = [];
    let variantIds: string[];
    let laptopId: string;
    let ownSession: NonNullable<BrowserContextOptions['storageState']>;

    test.use({ storageState: async ({}, use) => use(ownSession) });

    test.beforeAll(async ({ browser }) => {
        const loginContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        const loginPage = await loginContext.newPage();
        const login = new LoginPage(loginPage);
        await login.goto();
        await login.login('superadmin', 'superadmin');
        await expect(loginPage).not.toHaveURL(/\/login/, { timeout: 15_000 });
        ownSession = await loginContext.storageState();
        await loginContext.close();

        fixtures = await ScopeFixtures.open(browser);
        storeId = await fixtures.createStore(storeCode);
        marketId = await fixtures.createMarket(storeCode, `${storeCode}-eur`, 'EUR');
        const { products } = await fixtures.gql(
            `query { products(options: { filter: { name: { eq: "Laptop" } } }) { items { id variants { id } } } }`,
        );
        const laptop = products.items[0];
        laptopId = laptop.id;
        variantIds = laptop.variants.map((variant: { id: string }) => variant.id);
        await fixtures.gql(
            `mutation ($input: SetProductsStoreListingInput!) {
                setProductsStoreListing(input: $input) { storeId }
            }`,
            { input: { storeIds: [storeId], productIds: [laptop.id], status: 'LISTED' } },
        );
        const { priceLists } = await fixtures.gql(
            `query { priceLists(options: { filter: { currencyCode: { eq: "EUR" }, isBase: { eq: true } } }) { items { id owner { storeId } } } }`,
            undefined,
            storeCode,
        );
        eurBaseId = priceLists.items.find((list: any) => list.owner?.storeId === storeId).id;
        await fixtures.gql(
            `mutation ($id: ID!, $entries: [CreatePriceListEntryInput!]!) { upsertPriceListEntries(priceListId: $id, entries: $entries) { id } }`,
            {
                id: eurBaseId,
                entries: [{ productVariantId: variantIds[0], type: 'FIXED_PRICE', price: 123456 }],
            },
            storeCode,
        );
        const { createPriceList } = await fixtures.gql(
            `mutation ($input: CreatePriceListInput!) { createPriceList(input: $input) { id } }`,
            {
                input: {
                    name: `E2E editor contract ${suffix}`,
                    code: `e2e-editor-contract-${suffix}`,
                    currencyCode: 'EUR',
                    priority: 10,
                    enabled: true,
                    targets: [{ type: 'public' }],
                },
            },
            storeCode,
        );
        contractId = createPriceList.id;
        for (let index = 1; index <= 19; index++) {
            const { createPriceList: extra } = await fixtures.gql(
                `mutation ($input: CreatePriceListInput!) { createPriceList(input: $input) { id } }`,
                {
                    input: {
                        name: `E2E editor extra ${index} ${suffix}`,
                        code: `e2e-editor-extra-${index}-${suffix}`,
                        currencyCode: 'EUR',
                        priority: 5,
                        enabled: true,
                        targets: [{ type: 'public' }],
                    },
                },
                storeCode,
            );
            extraIds.push(extra.id);
        }
        await fixtures.gql(
            `mutation ($id: ID!, $entries: [CreatePriceListEntryInput!]!) { upsertPriceListEntries(priceListId: $id, entries: $entries) { id } }`,
            {
                id: contractId,
                entries: [{ productVariantId: variantIds[0], type: 'PERCENTAGE_DISCOUNT', percentage: 15 }],
            },
            storeCode,
        );
    });

    test.afterAll(async () => {
        await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, {
            ids: [contractId, ...extraIds],
        });
        await fixtures.cleanUp();
    });

    test.beforeEach(async ({ page }) => {
        await page.addInitScript(
            ({ key, settingsKey, id }) => {
                const scope = { kind: 'STORE', storeId: id };
                localStorage.setItem(key, JSON.stringify(scope));
                const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
                localStorage.setItem(settingsKey, JSON.stringify({ ...settings, activeScope: scope }));
            },
            { key: LS_KEY_ACTIVE_SCOPE, settingsKey: LS_KEY_USER_SETTINGS, id: storeId },
        );
    });

    const grid = (page: Page) => page.getByRole('grid', { name: 'Prices' });
    const status = (page: Page) => page.getByTestId('price-editor-status');
    const openVariants = (page: Page, lists: string[]) =>
        page.goto(
            `/price-lists/edit-prices?source=variants:${variantIds.join(',')}&lists=${lists.join(',')}`,
        );

    // OSS-2003 — the missing prices of a Market open in the price editor, with the Store's base list
    test('opens the missing prices of a Market', async ({ page }) => {
        await page.goto(`/markets/${marketId}/missing-prices`);
        await page.getByRole('link', { name: 'Edit prices' }).click();
        await expect(page).toHaveURL(/\/price-lists\/edit-prices/);
        await expect(page.getByRole('heading', { name: 'Edit prices' })).toBeVisible();

        const rows = grid(page).getByRole('row').filter({ hasText: 'Laptop' });
        await expect(rows).toHaveCount(variantIds.length - 1);
        const header = grid(page).getByRole('columnheader').nth(1);
        await expect(header).toContainText(`${storeCode}-eur`);
        await expect(rows.first().getByRole('gridcell').first()).toContainText('Missing');
        await saveScreenshot(page, 'price-editor-missing-prices');
    });

    // OSS-2003 — a cell shows a stored price, a percentage, or why there is none
    test('shows each price, and what a missing one means', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        const rows = grid(page).getByRole('row').filter({ hasText: 'Laptop' });
        await expect(rows).toHaveCount(variantIds.length);
        const first = rows.first().getByRole('gridcell');
        await expect(first.nth(0)).toContainText('1,234.56');
        await expect(first.nth(1)).toContainText('15% off');
        const second = rows.nth(1).getByRole('gridcell');
        await expect(second.nth(0)).toContainText('Missing');
        await expect(second.nth(1)).toContainText('Not set');

        await expect(status(page)).toHaveText(
            'Select a price to see where it comes from. Press Enter or type to change it.',
        );
        await first.nth(0).click();
        await expect(status(page)).toContainText('Stored price, from quantity 1');
        // One tab stop: the arrow keys move between the cells
        await page.keyboard.press('ArrowDown');
        await expect(second.nth(0)).toBeFocused();
        await expect(status(page)).toContainText(
            "No price, so buyers in the Markets this list reaches can't buy it.",
        );
        await page.keyboard.press('ArrowRight');
        await expect(second.nth(1)).toBeFocused();
        await expect(status(page)).toContainText('No price in this list.');
        await saveScreenshot(page, 'price-editor-grid');
    });

    // OSS-2003 — the column picker adds a list, and the URL keeps the columns
    test('adds a price list as a column', async ({ page }) => {
        await openVariants(page, [eurBaseId]);
        await expect(grid(page).getByRole('columnheader')).toHaveCount(2);
        const picker = page.getByRole('combobox', { name: 'Price lists in the columns' });
        await picker.fill('E2E editor contract');
        // Hold the new column's entries back, to see the column before they arrive
        let release = () => {};
        const held = new Promise<void>(resolve => {
            release = resolve;
        });
        await page.route('**/admin-api**', async route => {
            const body = route.request().postDataJSON();
            const lists: string[] = body?.variables?.entries?.filter?.priceListId?.in ?? [];
            if (String(body?.query).includes('query PriceEditorVariants') && lists.includes(contractId)) {
                await held;
            }
            await route.fallback();
        });
        await page.getByRole('option', { name: `E2E editor contract ${suffix}` }).click();
        // The open picker hides the rest of the page from assistive technology
        await page.keyboard.press('Escape');
        await expect(grid(page).getByRole('columnheader')).toHaveCount(3);
        // #6457 review — the new column never shows the previous columns' entries as its own
        const added = grid(page).locator(`[data-cell="0:1"]`);
        await expect(added).toHaveAttribute('data-cell-kind', 'loading');
        await expect(grid(page).locator(`[data-cell="0:0"]`)).toHaveAttribute('data-cell-kind', 'price');
        release();
        await expect(added).toHaveAttribute('data-cell-kind', 'percentage');
        await page.unroute('**/admin-api**');
        await expect(page).toHaveURL(new RegExp(`lists=${eurBaseId}(%2C|,)${contractId}`));
        await page.reload();
        await expect(grid(page).getByRole('columnheader')).toHaveCount(3);
    });

    // OSS-2003 — on a phone each variant is a stack of rows, one per list
    test('stacks the prices of each variant on a phone', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openVariants(page, [eurBaseId, contractId]);
        const variants = page.getByTestId('price-editor-variant');
        await expect(variants).toHaveCount(variantIds.length);
        await expect(grid(page)).toHaveCount(0);
        // A role that can change prices gets an input for each price
        const discount = variants.first().locator('[data-cell-kind="percentage"]').getByRole('textbox');
        await expect(discount).toHaveValue('15');
        await expect(variants.first().locator('[data-cell-kind="percentage"]')).toContainText('%');
        await saveScreenshot(page, 'price-editor-phone', { fullPage: false });

        // #6458 review — a cleared input changes nothing and shows its value again, as in the grid
        await discount.click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
        await expect(discount).toHaveValue('');
        await page.keyboard.press('Tab');
        await expect(discount).toHaveValue('15');
        await expect(page.getByRole('button', { name: 'Review price changes', exact: true })).toBeDisabled();
    });

    // OSS-2003 — the button names how many columns end past the edge, and scrolls to the next one
    test('counts the columns past the edge of the grid', async ({ page }) => {
        await page.setViewportSize({ width: 1024, height: 800 });
        await openVariants(page, [eurBaseId, contractId, ...extraIds.slice(0, 3)]);
        await expect(grid(page).getByRole('columnheader')).toHaveCount(6);
        const pastEdge = () =>
            grid(page).evaluate(table => {
                const edge = table.parentElement?.getBoundingClientRect().right ?? 0;
                return [...table.querySelectorAll('thead th:not(:first-child)')].filter(
                    head => head.getBoundingClientRect().right > edge + 1,
                ).length;
            });
        const hidden = await pastEdge();
        expect(hidden).toBeGreaterThan(1);
        const more = page.getByRole('button', { name: `${hidden} more columns` });
        await expect(more).toBeVisible();
        await more.click();
        await expect.poll(pastEdge).toBe(hidden - 1);
        await expect(page.getByRole('button', { name: /^\d+ more columns?$/ })).toHaveText(
            hidden - 1 === 1 ? '1 more column' : `${hidden - 1} more columns`,
        );
    });

    // #6457 review — the picker says so when it adds no more lists
    test('adds no list past 20 columns, and says so', async ({ page }) => {
        const twenty = [eurBaseId, contractId, ...extraIds.slice(0, 18)];
        await openVariants(page, twenty);
        await expect(grid(page).getByRole('columnheader')).toHaveCount(21);
        await expect(page.getByText('Up to 20 price lists. Remove one to add another.')).toBeVisible();
        const picker = page.getByRole('combobox', { name: 'Price lists in the columns' });
        await picker.fill('E2E editor extra 19');
        await page.getByRole('option', { name: `E2E editor extra 19 ${suffix}` }).click();
        await page.keyboard.press('Escape');
        await expect(grid(page).getByRole('columnheader')).toHaveCount(21);
        expect(new URL(page.url()).searchParams.get('lists')).toBe(twenty.join(','));
    });

    // OSS-2003 — an unknown source shows no rows
    test('shows no variants for an unknown source', async ({ page }) => {
        await page.goto('/price-lists/edit-prices?source=orders:1');
        await expect(page.getByText('No variants to price')).toBeVisible();
    });

    // The tests below save prices, so they run after the ones that read the starting prices.
    const cell = (page: Page, row: number, column: number) =>
        grid(page).locator(`[data-cell="${row}:${column}"]`);
    const input = (page: Page) => grid(page).getByRole('textbox');
    const reviewButton = (page: Page) =>
        page.getByRole('button', { name: /^Review (\d+ price changes?|price changes)$/ });
    const review = (page: Page) => page.getByTestId('price-review');
    /** Opens the review, waits for its checks and saves from it. */
    const saveFromReview = async (page: Page, label: string) => {
        await reviewButton(page).click();
        const save = review(page).getByRole('button', { name: label, exact: true });
        await expect(save).toBeEnabled();
        await save.click();
    };

    // OSS-2003 — type into a cell, or press Enter to change its price; saving from the review writes every change
    test('edits a price and a discount, and saves them', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await expect(page.getByRole('heading', { name: 'Edit prices' })).toBeVisible();
        await expect(reviewButton(page)).toBeDisabled();

        // Typing starts the edit with that character
        await cell(page, 1, 0).click();
        await page.keyboard.type('999.5');
        await expect(input(page)).toHaveValue('999.5');
        await page.keyboard.press('Enter');
        await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'set');
        await expect(cell(page, 1, 0)).toContainText('999.50');
        // Enter moves down a row
        await expect(cell(page, 2, 0)).toBeFocused();

        // A discount stays a discount
        await cell(page, 0, 1).click();
        await page.keyboard.press('Enter');
        await expect(input(page)).toHaveValue('15');
        await input(page).fill('20');
        await page.keyboard.press('Enter');
        await expect(cell(page, 0, 1)).toContainText('20% off');
        await cell(page, 0, 1).click();
        await expect(status(page)).toContainText('Unsaved. Stored now: 15% off.');
        await saveScreenshot(page, 'price-editor-drafts');

        await expect(reviewButton(page)).toHaveText('Review 2 price changes');
        await saveFromReview(page, 'Save 2 price changes');
        await expect(page.getByText('Saved 2 prices')).toBeVisible();
        await expect(review(page)).toHaveCount(0);
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
        await expect(reviewButton(page)).toBeDisabled();

        await page.reload();
        await expect(cell(page, 1, 0)).toContainText('999.50');
        await expect(cell(page, 0, 1)).toContainText('20% off');
    });

    // OSS-2003 — the review shows what buyers pay now and after saving, before anything is saved
    test('reviews the buyer prices before saving', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId, extraIds[0]]);
        // The contract list has a higher priority, so a price in the extra list changes nothing
        await cell(page, 0, 2).click();
        await page.keyboard.type('900');
        await page.keyboard.press('Enter');
        await reviewButton(page).click();
        const summary = review(page).getByTestId('price-review-summary');
        await expect(summary).toContainText('1 buyer price checked in 1 Market.');
        await expect(summary).toContainText('1 buyer price stays the same because another list wins.');
        await expect(review(page).getByText('No buyer price changes')).toBeVisible();
        await review(page).getByRole('button', { name: 'Everything checked' }).click();
        const row = review(page).getByTestId('price-review-row');
        await expect(row).toHaveAttribute('data-outcome', 'otherListWins');
        await expect(row).toContainText(`Unchanged: E2E editor contract ${suffix} wins`);
        await review(page).getByRole('button', { name: 'Back' }).click();

        await cell(page, 0, 0).click();
        await page.keyboard.press('Enter');
        await input(page).fill('1500');
        await page.keyboard.press('Enter');
        await reviewButton(page).click();
        // The contract discount applies to the new base price, so the buyer price changes
        await expect(row).toHaveAttribute('data-outcome', 'changed');
        await expect(row.getByRole('cell').nth(2)).toContainText(`E2E editor contract ${suffix}`);
        await expect(row).not.toContainText('Unchanged');
        await expect(review(page).getByRole('button', { name: 'Save 2 price changes' })).toBeEnabled();
        await saveScreenshot(page, 'price-editor-review');
        await review(page).getByRole('button', { name: 'Back' }).click();
        await expect(grid(page).locator('[data-draft]')).toHaveCount(2);
    });

    // #6458 review — Tab commits an edit and moves to the next cell in the row, Shift+Tab back
    test('commits with Tab and moves along the row', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await cell(page, 2, 0).click();
        await page.keyboard.type('77');
        await page.keyboard.press('Tab');
        await expect(cell(page, 2, 0)).toHaveAttribute('data-draft', 'set');
        await expect(cell(page, 2, 1)).toBeFocused();

        await page.keyboard.type('5');
        await page.keyboard.press('Shift+Tab');
        await expect(cell(page, 2, 1)).toHaveAttribute('data-draft', 'set');
        await expect(cell(page, 2, 0)).toBeFocused();
    });

    // OSS-2003 — a value that is not a price blocks Save; undo and redo step through the changes
    test('refuses what is not a price, and undoes and redoes a change', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await cell(page, 2, 0).click();
        await page.keyboard.type('12.345');
        await page.keyboard.press('Enter');
        await expect(cell(page, 2, 0)).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByText('1 value is not a price')).toBeVisible();
        await expect(reviewButton(page)).toHaveText('Review 1 price change');
        await expect(reviewButton(page)).toBeDisabled();
        await cell(page, 2, 0).click();
        await expect(status(page)).toContainText('Too many decimals');

        await page.keyboard.press('ControlOrMeta+z');
        await expect(cell(page, 2, 0)).not.toHaveAttribute('data-draft');
        await expect(cell(page, 2, 0)).toContainText('Missing');
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect(cell(page, 2, 0)).toHaveAttribute('aria-invalid', 'true');
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(cell(page, 2, 0)).not.toHaveAttribute('data-draft');

        // A base list takes fixed prices only
        await cell(page, 2, 0).click();
        await page.keyboard.type('10%');
        await page.keyboard.press('Enter');
        await cell(page, 2, 0).click();
        await expect(status(page)).toContainText('This list takes fixed prices only');
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
    });

    // OSS-2003 — removing a price says what applies once it is gone
    test('removes a price, and says what applies then', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await cell(page, 0, 1).click();
        await page.keyboard.press('Delete');
        await expect(cell(page, 0, 1)).toHaveAttribute('data-draft', 'remove');
        await expect(cell(page, 0, 1)).toContainText('Removed');
        await expect(status(page)).toContainText('Removed when you save. Then:');
        await expect(status(page)).toContainText('No price in this list.');
        await saveFromReview(page, 'Save 1 price change');
        await expect(page.getByText('Saved 1 price')).toBeVisible();
        await expect(cell(page, 0, 1)).not.toHaveAttribute('data-draft');
        await expect(cell(page, 0, 1)).toContainText('Not set');
    });

    // OSS-2003 — a price someone else changed fails its check, and saves after a reload
    test('marks a price someone else changed, and saves it after a reload', async ({ page }) => {
        await openVariants(page, [eurBaseId]);
        await expect(cell(page, 0, 0)).toContainText('1,234.56');
        await fixtures.gql(
            `mutation ($id: ID!, $entries: [CreatePriceListEntryInput!]!) { upsertPriceListEntries(priceListId: $id, entries: $entries) { id } }`,
            {
                id: eurBaseId,
                entries: [{ productVariantId: variantIds[0], type: 'FIXED_PRICE', price: 111111 }],
            },
            storeCode,
        );
        await cell(page, 0, 0).click();
        await page.keyboard.press('Enter');
        await input(page).fill('2000');
        await page.keyboard.press('Enter');
        await saveFromReview(page, 'Save 1 price change');

        const notice = page.getByTestId('price-editor-save-notice');
        await expect(notice).toContainText('The price is unsaved.');
        await expect(cell(page, 0, 0)).toHaveAttribute('aria-invalid', 'true');
        await cell(page, 0, 0).click();
        await expect(status(page)).toContainText('Changed by someone else since you opened it');
        await saveScreenshot(page, 'price-editor-stale');

        await notice.getByRole('button', { name: 'Reload changed prices' }).click();
        await cell(page, 0, 0).click();
        await expect(status(page)).toContainText('Unsaved. Stored now:');
        await expect(status(page)).toContainText('1,111.11');
        await saveFromReview(page, 'Save 1 price change');
        await expect(page.getByText('Saved 1 price')).toBeVisible();
        await expect(notice).toHaveCount(0);
        await expect(cell(page, 0, 0)).toContainText('2,000.00');
    });

    // OSS-2003 — leaving the page with unsaved changes asks first
    test('asks before leaving with unsaved changes', async ({ page }) => {
        await openVariants(page, [eurBaseId]);
        await cell(page, 0, 0).click();
        await page.keyboard.type('5');
        await page.keyboard.press('Enter');
        await expect(cell(page, 0, 0)).toHaveAttribute('data-draft', 'set');

        // The "Price lists" crumb is a menu of the section's pages
        const leave = async () => {
            await page
                .getByRole('navigation', { name: 'breadcrumb' })
                .getByRole('button', { name: /Price lists/ })
                .click();
            await page.getByRole('menuitemradio', { name: 'Price lists', exact: true }).click();
        };
        await leave();
        const dialog = page.getByRole('dialog', { name: 'Confirm navigation' });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(page).toHaveURL(/\/price-lists\/edit-prices/);
        await expect(cell(page, 0, 0)).toHaveAttribute('data-draft', 'set');

        await leave();
        await dialog.getByRole('button', { name: 'Confirm' }).click();
        await expect(page).toHaveURL(/\/price-lists(\?|$)/);
    });

    /** Puts text on the clipboard the way a spreadsheet does: copied from a text field. */
    const copyToClipboard = async (page: Page, text: string) => {
        await page.evaluate(value => {
            const field = document.createElement('textarea');
            field.dataset.e2eClipboard = '';
            field.value = value;
            document.body.append(field);
            field.focus();
            field.select();
        }, text);
        await page.keyboard.press('ControlOrMeta+c');
        await page.evaluate(() => document.querySelector('[data-e2e-clipboard]')?.remove());
    };
    /**
     * The message that a paste, a fill or a removal shows, its title and its notes. They match the
     * whole text, so a message that closed on its own, or kept old notes, fails them.
     */
    const rangeMessage = (page: Page) => ({
        whole: page.locator('[data-sonner-toast]'),
        title: page.locator('[data-sonner-toast] [data-title]'),
        notes: page.locator('[data-sonner-toast] [data-description] p'),
    });

    // OSS-2003 — Shift with an arrow spans a range; copy and paste move its prices, and undo takes the paste back in one step
    test('copies a range and pastes it into other cells', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await cell(page, 0, 0).click();
        await page.keyboard.press('Shift+ArrowDown');
        await expect(cell(page, 1, 0)).toHaveAttribute('aria-selected', 'true');
        await expect(cell(page, 0, 0)).toBeFocused();
        await saveScreenshot(page, 'price-editor-range');
        await page.keyboard.press('ControlOrMeta+c');
        await expect(cell(page, 0, 0)).toBeFocused();

        await cell(page, 2, 1).click();
        await expect(cell(page, 1, 0)).toHaveAttribute('aria-selected', 'false');
        await page.keyboard.press('ControlOrMeta+v');
        await expect(rangeMessage(page).whole).toHaveText('Pasted 2 prices');
        await expect(cell(page, 2, 1)).toHaveAttribute('data-draft', 'set');
        await expect(cell(page, 2, 1)).toContainText('2,000.00');
        await expect(cell(page, 3, 1)).toContainText('999.50');
        await expect(cell(page, 2, 1)).toBeFocused();

        await page.keyboard.press('ControlOrMeta+z');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
    });

    // OSS-2003 — a paste skips read-only cells, drops what falls past the page and keeps what is not a price, and says so; so does a paste or Delete that changes nothing
    test('pastes values from a spreadsheet, and says what it left out', async ({ page }) => {
        // A variant that the Store does not list: its cells are read-only
        const { variantId: unlistedId } = await fixtures.createProduct(`E2E editor unlisted ${suffix}`);
        await page.goto(
            `/price-lists/edit-prices?source=variants:${[...variantIds, unlistedId].join(',')}&lists=${eurBaseId},${contractId}`,
        );
        const unlisted = variantIds.length;
        await expect(cell(page, unlisted, 0)).toHaveAttribute('data-cell-kind', 'notListed');

        await copyToClipboard(page, '10\tabc\n0\t25%\n5\t6\t7\n');
        await cell(page, unlisted - 2, 0).click();
        await page.keyboard.press('ControlOrMeta+v');
        const message = rangeMessage(page);
        await expect(message.title).toHaveText('Pasted 3 prices');
        await expect(message.notes).toHaveText([
            '2 cells were read-only',
            '1 value did not fit and was dropped',
            '1 value is not a price',
        ]);
        await saveScreenshot(page, 'price-editor-paste');

        await expect(cell(page, unlisted - 2, 0)).toContainText('10.00');
        await expect(cell(page, unlisted - 2, 1)).toHaveAttribute('aria-invalid', 'true');
        await expect(cell(page, unlisted - 1, 0)).toContainText('0.00');
        await expect(cell(page, unlisted - 1, 1)).toContainText('25% off');
        await expect(cell(page, unlisted, 0)).not.toHaveAttribute('data-draft');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(4);

        // The same paste again changes nothing. Its message replaces the last one, notes included.
        await page.keyboard.press('ControlOrMeta+v');
        await expect(message.title).toHaveText('No prices changed');
        await expect(message.notes).toHaveText([
            '2 cells were read-only',
            '1 value did not fit and was dropped',
        ]);
        await expect(grid(page).locator('[data-draft]')).toHaveCount(4);

        // Delete on a range of read-only cells changes nothing, and says why
        await cell(page, unlisted, 0).click();
        await page.keyboard.press('Shift+ArrowRight');
        await page.keyboard.press('Delete');
        await expect(message.whole).toHaveText('2 cells were read-only');

        await page.keyboard.press('ControlOrMeta+z');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
    });

    // OSS-2003 — Ctrl+D fills the first row of a range down; Delete marks the stored prices of a range for removal
    test('fills a price down a range, and removes the prices of a range', async ({ page }) => {
        await openVariants(page, [eurBaseId, contractId]);
        await cell(page, 0, 0).click();
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('ControlOrMeta+d');
        await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'set');
        await expect(cell(page, 1, 0)).toContainText('2,000.00');
        await expect(cell(page, 2, 0)).toContainText('2,000.00');
        await page.keyboard.press('ControlOrMeta+z');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);

        // Shift and a click span the range. A cell without a stored price has nothing to remove.
        await cell(page, 2, 0).click({ modifiers: ['Shift'] });
        await expect(cell(page, 0, 0)).toBeFocused();
        await page.keyboard.press('Delete');
        await expect(cell(page, 0, 0)).toHaveAttribute('data-draft', 'remove');
        await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'remove');
        await expect(cell(page, 2, 0)).not.toHaveAttribute('data-draft');
        await page.keyboard.press('ControlOrMeta+z');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
    });

    /** Prices variants of the Laptop in a list, from the first variant on, in minor units. */
    const setPrices = (listId: string, code: string, prices: number[]) =>
        fixtures.gql(
            `mutation ($id: ID!, $entries: [CreatePriceListEntryInput!]!) { upsertPriceListEntries(priceListId: $id, entries: $entries) { id } }`,
            {
                id: listId,
                entries: prices.map((price, index) => ({
                    productVariantId: variantIds[index],
                    type: 'FIXED_PRICE',
                    price,
                })),
            },
            code,
        );
    const adjustDialog = (page: Page) => page.getByTestId('adjust-prices-dialog');

    // OSS-2003 — Adjust prices raises the fixed prices of a range in two Stores by 5%, in whole cents, as one undo step.
    // The range spans EUR and GBP, so an amount is not offered.
    test('adjusts the fixed prices of a range in two Stores', async ({ page }) => {
        // A second Store with its own GBP base list. Both Stores show in the global scope.
        const otherCode = `e2e-price-editor-other-${suffix}`;
        const otherStoreId = await fixtures.createStore(otherCode);
        await fixtures.createMarket(otherCode, `${otherCode}-gbp`, 'GBP');
        await fixtures.gql(
            `mutation ($input: SetProductsStoreListingInput!) {
                setProductsStoreListing(input: $input) { storeId }
            }`,
            { input: { storeIds: [otherStoreId], productIds: [laptopId], status: 'LISTED' } },
        );
        const { priceLists } = await fixtures.gql(
            `query { priceLists(options: { filter: { currencyCode: { eq: "GBP" }, isBase: { eq: true } } }) { items { id owner { storeId } } } }`,
            undefined,
            otherCode,
        );
        const otherBaseId = priceLists.items.find((list: any) => list.owner?.storeId === otherStoreId).id;
        await setPrices(eurBaseId, storeCode, [200000, 99950]);
        await setPrices(otherBaseId, otherCode, [1999, 100]);
        await page.addInitScript(
            ({ key, settingsKey }) => {
                const scope = { kind: 'GLOBAL' };
                localStorage.setItem(key, JSON.stringify(scope));
                const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
                localStorage.setItem(settingsKey, JSON.stringify({ ...settings, activeScope: scope }));
            },
            { key: LS_KEY_ACTIVE_SCOPE, settingsKey: LS_KEY_USER_SETTINGS },
        );

        await openVariants(page, [eurBaseId, otherBaseId]);
        await expect(cell(page, 0, 0)).toContainText('2,000.00');
        await expect(cell(page, 1, 1)).toContainText('1.00');
        await cell(page, 0, 0).click();
        await cell(page, 1, 1).click({ modifiers: ['Shift'] });
        await page.getByRole('button', { name: 'Adjust prices' }).click();
        const dialog = adjustDialog(page);
        await expect(dialog.getByRole('heading', { name: 'Adjust 4 prices' })).toBeVisible();
        await expect(dialog).toContainText('Only fixed prices change.');
        await expect(dialog.getByRole('option', { name: 'Increase by an amount' })).toBeDisabled();
        await expect(dialog.getByRole('option', { name: 'Decrease by an amount' })).toBeDisabled();
        await expect(dialog).toContainText(
            'An amount needs prices in one currency. These are in EUR and GBP.',
        );
        await dialog.getByLabel('Percentage').fill('5');
        await expect(dialog).toContainText('2,000.00 becomes');
        await expect(dialog).toContainText('2,100.00');
        await saveScreenshot(page, 'price-editor-adjust');
        await dialog.getByRole('button', { name: 'Adjust 4 prices' }).click();

        await expect(page.locator('[data-sonner-toast]')).toHaveText('Adjusted 4 prices');
        await expect(cell(page, 0, 0)).toContainText('2,100.00');
        // 999.50 × 1.05 = 1,049.475: a half cent rounds away from zero
        await expect(cell(page, 1, 0)).toContainText('1,049.48');
        // 19.99 × 1.05 = 20.9895
        await expect(cell(page, 0, 1)).toContainText('20.99');
        await expect(cell(page, 1, 1)).toContainText('1.05');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(4);

        await cell(page, 0, 0).click();
        await page.keyboard.press('ControlOrMeta+z');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(0);
        await expect(cell(page, 1, 0)).toContainText('999.50');
    });

    // OSS-2003 — on a phone, Adjust prices changes every list of the checked variants
    test('adjusts the prices of the checked variants on a phone', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openVariants(page, [eurBaseId]);
        const variants = page.getByTestId('price-editor-variant');
        const dialog = adjustDialog(page);
        await page.getByRole('button', { name: 'Adjust prices' }).click();
        await expect(dialog).toContainText('Check the variants whose prices you want to adjust.');
        await dialog.getByRole('button', { name: 'Cancel' }).click();

        await variants.first().getByRole('checkbox').click();
        await page.getByRole('button', { name: 'Adjust prices' }).click();
        await expect(dialog.getByRole('heading', { name: 'Adjust 1 price' })).toBeVisible();
        await dialog.getByLabel('Change').selectOption('decreaseAmount');
        await dialog.getByLabel('Amount').fill('2500');
        await expect(dialog).toContainText('1 price would fall below zero');
        await expect(dialog.getByRole('button', { name: 'Adjust 1 price' })).toBeDisabled();
        await dialog.getByLabel('Amount').fill('100');
        await dialog.getByRole('button', { name: 'Adjust 1 price' }).click();
        await expect(variants.first().getByRole('textbox')).toHaveValue('1900.00');
    });

    type TierEntry = { id: string; minQuantity: number; price: number };
    /** The entries of a variant in a list: one for each quantity tier. */
    const entriesOf = async (variantId: string, listId: string): Promise<TierEntry[]> => {
        const { productVariant } = await fixtures.gql(
            `query ($id: ID!, $listId: String!) { productVariant(id: $id) { priceListEntries(options: { filter: { priceListId: { eq: $listId } } }) { items { id minQuantity price } } } }`,
            { id: variantId, listId },
            storeCode,
        );
        return productVariant.priceListEntries.items;
    };
    /** The entries of the first variant in a list. */
    const firstVariantEntries = (listId: string) => entriesOf(variantIds[0], listId);
    /** Deletes the quantity tiers of the first variant in a list, which the other suites share. */
    const deleteTiers = async (listId: string) => {
        const ids = (await firstVariantEntries(listId))
            .filter(entry => entry.minQuantity > 1)
            .map(entry => entry.id);
        if (ids.length) {
            await fixtures.gql(
                `mutation ($id: ID!, $ids: [ID!]!) { deletePriceListEntries(priceListId: $id, ids: $ids) { result } }`,
                { id: listId, ids },
                storeCode,
            );
        }
    };

    // OSS-2003 — quantity tiers: show a variant's tiers, add one, change them with a range, remove
    // one as one undo step, and review and save them
    test('edits the quantity tiers of a variant', async ({ page }) => {
        // A run that stopped half way may have left tiers behind
        await deleteTiers(eurBaseId);
        await setPrices(eurBaseId, storeCode, [200000, 99950]);
        try {
            await fixtures.gql(
                `mutation ($id: ID!, $entries: [CreatePriceListEntryInput!]!) { upsertPriceListEntries(priceListId: $id, entries: $entries) { id } }`,
                {
                    id: eurBaseId,
                    entries: [
                        {
                            productVariantId: variantIds[0],
                            type: 'FIXED_PRICE',
                            price: 190000,
                            minQuantity: 10,
                        },
                    ],
                },
                storeCode,
            );
            await openVariants(page, [eurBaseId]);
            await expect(cell(page, 0, 0)).toContainText('2,000.00');
            // Tiers are hidden at first, so the rows are the variants
            await expect(grid(page).locator('tbody tr')).toHaveCount(variantIds.length);
            await grid(page)
                .getByRole('button', { name: /^Show 1 quantity tier of / })
                .click();
            await expect(grid(page).locator('tbody tr')).toHaveCount(variantIds.length + 1);
            await expect(grid(page).getByRole('rowheader').nth(1)).toContainText('10 or more');
            await expect(cell(page, 1, 0)).toContainText('1,900.00');

            // A tier that exists is refused, so a list never gets two entries at one quantity
            await cell(page, 0, 0).click();
            await page.getByRole('button', { name: 'Add quantity tier' }).click();
            const dialog = page.getByTestId('add-tier-dialog');
            await dialog.getByLabel('Minimum quantity').fill('10');
            await expect(dialog).toContainText('This tier already exists. Choose another quantity.');
            await expect(dialog.getByRole('button', { name: 'Add quantity tier' })).toBeDisabled();
            await dialog.getByLabel('Minimum quantity').fill('50');
            await dialog.getByRole('button', { name: 'Add quantity tier' }).click();
            // The new tier has no price of its own yet: buyers get the tier below it
            await expect(grid(page).getByRole('rowheader').nth(2)).toContainText('50 or more');
            await expect(cell(page, 2, 0)).toHaveAttribute('data-cell-kind', 'lowerTier');
            await expect(cell(page, 2, 0)).toContainText('1,900.00');
            await expect(status(page)).toContainText(
                'No price from quantity 50. Buyers get the price from quantity 10.',
            );
            await cell(page, 2, 0).click();
            await page.keyboard.type('1800');
            await page.keyboard.press('Enter');
            await expect(cell(page, 2, 0)).toContainText('1,800.00');

            // A range over the variant's rows takes in its tiers
            await cell(page, 0, 0).click();
            await cell(page, 2, 0).click({ modifiers: ['Shift'] });
            await page.getByRole('button', { name: 'Adjust prices' }).click();
            const adjust = adjustDialog(page);
            await expect(adjust.getByRole('heading', { name: 'Adjust 3 prices' })).toBeVisible();
            await adjust.getByLabel('Change').selectOption('decreasePercent');
            await adjust.getByLabel('Percentage').fill('10');
            await adjust.getByRole('button', { name: 'Adjust 3 prices' }).click();
            await expect(cell(page, 0, 0)).toContainText('1,800.00');
            await expect(cell(page, 1, 0)).toContainText('1,710.00');
            await expect(cell(page, 2, 0)).toContainText('1,620.00');

            // Removing a tier is one undo step
            await cell(page, 1, 0).click();
            await page.getByRole('button', { name: 'Remove tier' }).click();
            await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'remove');
            await cell(page, 1, 0).click();
            await page.keyboard.press('ControlOrMeta+z');
            await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'set');
            await expect(cell(page, 1, 0)).toContainText('1,710.00');
            await page.getByRole('button', { name: 'Remove tier' }).click();
            await expect(cell(page, 1, 0)).toHaveAttribute('data-draft', 'remove');

            // The review names the tier of each buyer price past quantity 1
            await reviewButton(page).click();
            const rows = review(page).getByTestId('price-review-row');
            await expect(rows.and(page.locator('[data-quantity="50"]'))).toContainText('50 or more');
            await expect(rows.and(page.locator('[data-quantity="10"]'))).toContainText('10 or more');
            await expect(rows.and(page.locator('[data-quantity="1"]'))).not.toContainText('or more');
            await saveScreenshot(page, 'price-editor-tiers-review');
            await review(page).getByRole('button', { name: 'Back' }).click();
            await saveFromReview(page, 'Save 3 price changes');
            await expect(review(page)).toHaveCount(0);

            const saved = (await firstVariantEntries(eurBaseId))
                .map(entry => [entry.minQuantity, entry.price])
                .sort((a, b) => a[0] - b[0]);
            expect(saved).toEqual([
                [1, 180000],
                [50, 162000],
            ]);
        } finally {
            await deleteTiers(eurBaseId);
        }
    });

    /** Deletes the prices of variants in a list. */
    const deletePrices = async (listId: string, ids: string[]) => {
        const entryIds = (await Promise.all(ids.map(id => entriesOf(id, listId))))
            .flat()
            .map(entry => entry.id);
        if (entryIds.length) {
            await fixtures.gql(
                `mutation ($id: ID!, $ids: [ID!]!) { deletePriceListEntries(priceListId: $id, ids: $ids) { result } }`,
                { id: listId, ids: entryIds },
                storeCode,
            );
        }
    };
    const rowFilter = (page: Page) => page.getByRole('group', { name: 'Show rows' });
    const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search by name or SKU' });
    const rowHeaders = (page: Page) => grid(page).getByRole('rowheader');
    const savedSelections = (page: Page) => page.getByRole('button', { name: 'Saved selections' });

    // OSS-2003 — Missing reads the stored prices, Changed the drafts, and the search the name or
    // SKU. A filter hides rows, not their drafts.
    test('filters and searches the rows, and keeps the drafts of hidden rows', async ({ page }) => {
        await deleteTiers(eurBaseId);
        await setPrices(eurBaseId, storeCode, [200000, 99950]);
        // The last two variants miss an EUR base price
        await deletePrices(eurBaseId, variantIds.slice(2));
        await openVariants(page, [eurBaseId]);
        await expect(rowHeaders(page)).toHaveCount(variantIds.length);

        await rowFilter(page).getByRole('button', { name: 'Missing' }).click();
        await expect(page).toHaveURL(/filter=missing/);
        await expect(rowHeaders(page)).toHaveCount(2);
        await expect(cell(page, 0, 0)).toHaveAttribute('data-cell-kind', 'missing');

        // A draft does not change what Missing shows: it reads the stored prices
        await cell(page, 0, 0).click();
        await page.keyboard.type('500');
        await page.keyboard.press('Enter');
        await expect(cell(page, 0, 0)).toHaveAttribute('data-draft', 'set');
        await expect(rowHeaders(page)).toHaveCount(2);
        const drafted = (await rowHeaders(page).first().textContent()) ?? '';
        await saveScreenshot(page, 'price-editor-filter-missing');

        await rowFilter(page)
            .getByRole('button', { name: /^Changed/ })
            .click();
        await expect(rowHeaders(page)).toHaveCount(1);
        await expect(rowHeaders(page).first()).toHaveText(drafted);

        // A search hides the drafted row, and Save still has its draft
        await rowFilter(page).getByRole('button', { name: 'All' }).click();
        await expect(rowHeaders(page)).toHaveCount(variantIds.length);
        await searchBox(page).fill('L2201508');
        await expect(page).toHaveURL(/q=L2201508/);
        await expect(rowHeaders(page)).toHaveCount(1);
        await expect(rowHeaders(page).first()).toContainText('L2201508');
        await expect(reviewButton(page)).toHaveText('Review 1 price change');

        await searchBox(page).fill('no-such-variant');
        await expect(page.getByText('No variants match')).toBeVisible();
        await page.getByRole('button', { name: 'Clear filters' }).click();
        await expect(rowHeaders(page)).toHaveCount(variantIds.length);
        await expect(searchBox(page)).toHaveValue('');
        await expect(grid(page).locator('[data-draft]')).toHaveCount(1);
    });

    /** Saves the current view as a selection from the "Saved selections" menu. */
    const saveSelection = async (page: Page, name: string) => {
        await savedSelections(page).click();
        await page.getByRole('menuitem', { name: 'Save selection' }).click();
        const dialog = page.getByTestId('save-selection-dialog');
        await dialog.getByLabel('Name').fill(name);
        await dialog.getByRole('button', { name: 'Save selection' }).click();
        await expect(page.getByText(`Saved ${name}`)).toBeVisible();
        await expect(dialog).toHaveCount(0);
    };

    // OSS-2003 — a saved selection keeps the rows, the columns, the filter and the search.
    // The e2e server has no Dashboard settings store, so the page reads and writes one in memory.
    test('saves a selection, opens it and deletes it', async ({ page }) => {
        const store = await serveSettingsStore(page);
        const name = 'Missing EUR prices';
        await setPrices(eurBaseId, storeCode, [200000, 99950]);
        await deletePrices(eurBaseId, variantIds.slice(2));
        await openVariants(page, [eurBaseId, contractId]);
        await rowFilter(page).getByRole('button', { name: 'Missing' }).click();
        await searchBox(page).fill('L22');
        await expect(page).toHaveURL(/q=L22/);
        await expect(rowHeaders(page)).toHaveCount(2);
        await saveSelection(page, name);

        // A second selection of the same name is refused, and nothing is saved
        await savedSelections(page).click();
        await page.getByRole('menuitem', { name: 'Save selection' }).click();
        const dialog = page.getByTestId('save-selection-dialog');
        await dialog.getByLabel('Name').fill(name);
        await expect(dialog).toContainText('A selection with this name exists. Choose another name.');
        await expect(dialog.getByRole('button', { name: 'Save selection' })).toBeDisabled();
        // Only a role that manages global views may save one for every administrator
        await expect(dialog.getByText('Every administrator')).toHaveCount(0);
        await saveScreenshot(page, 'price-editor-save-selection-duplicate');
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        const saved = (store['vendure.dashboard.userSavedViews'] as any)['price-editor']['price-editor'];
        expect(saved.map((view: { name: string }) => view.name)).toEqual([name]);

        await openVariants(page, [eurBaseId]);
        await savedSelections(page).click();
        await page.getByRole('menuitem', { name }).click();
        await expect(page).toHaveURL(/filter=missing/);
        await expect(searchBox(page)).toHaveValue('L22');
        await expect(rowHeaders(page)).toHaveCount(2);
        await expect(grid(page).getByRole('columnheader')).toHaveCount(3);

        // The Delete submenu lists the selections. The keyboard opens it on its first item.
        await savedSelections(page).click();
        const remove = page.getByRole('menuitem', { name: 'Delete' });
        await remove.press('ArrowRight');
        await expect(
            page.getByRole('menu', { name: 'Delete' }).getByRole('menuitem', { name }),
        ).toBeFocused();
        await page.keyboard.press('Enter');
        // A delete asks first. Cancel keeps the selection.
        const confirm = page.getByRole('alertdialog', { name: `Delete ${name}?` });
        await expect(confirm).toContainText('Prices do not change.');
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirm).toBeHidden();
        await savedSelections(page).click();
        await expect(page.getByRole('menuitem', { name })).toHaveCount(1);
        await page.getByRole('menuitem', { name: 'Delete' }).press('ArrowRight');
        await page.keyboard.press('Enter');
        await confirm.getByRole('button', { name: 'Delete' }).click();
        await expect(page.getByText(`Deleted ${name}`)).toBeVisible();
        await savedSelections(page).click();
        await expect(page.getByRole('menuitem', { name })).toHaveCount(0);
    });

    // OSS-2003 — a saved selection of a price list deleted since opens without an error
    test('opens a saved selection of a deleted price list', async ({ page }) => {
        await serveSettingsStore(page);
        const name = 'Deleted list';
        const { createPriceList: temporary } = await fixtures.gql(
            `mutation ($input: CreatePriceListInput!) { createPriceList(input: $input) { id } }`,
            {
                input: {
                    name: `E2E editor deleted ${suffix}`,
                    code: `e2e-editor-deleted-${suffix}`,
                    currencyCode: 'EUR',
                    priority: 1,
                    enabled: true,
                    targets: [{ type: 'public' }],
                },
            },
            storeCode,
        );
        let deleted = false;
        try {
            await setPrices(temporary.id, storeCode, [100]);
            await page.goto(`/price-lists/edit-prices?source=list:${temporary.id}`);
            await expect(rowHeaders(page)).toHaveCount(1);
            await saveSelection(page, name);

            await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, {
                ids: [temporary.id],
            });
            deleted = true;
            // A column of a deleted list drops out, and the other columns load
            await page.goto(
                `/price-lists/edit-prices?source=variants:${variantIds.join(',')}&lists=${temporary.id},${eurBaseId}`,
            );
            await expect(grid(page).getByRole('columnheader')).toHaveCount(2);
            await savedSelections(page).click();
            await page.getByRole('menuitem', { name }).click();
            await expect(page.getByText('This price list no longer exists')).toBeVisible();
            await expect(page.getByText('Could not load the prices')).toHaveCount(0);
            await saveScreenshot(page, 'price-editor-deleted-selection');
        } finally {
            if (!deleted) {
                await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, {
                    ids: [temporary.id],
                });
            }
        }
    });
});
