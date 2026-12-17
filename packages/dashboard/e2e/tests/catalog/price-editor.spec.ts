import { type BrowserContextOptions, expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { LoginPage } from '../../page-objects/login-page.js';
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
    let variantIds: string[];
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
            ids: [contractId],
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
        await page.getByRole('link', { name: 'Compare prices' }).click();
        await expect(page).toHaveURL(/\/price-lists\/edit-prices/);
        await expect(page.getByRole('heading', { name: 'Compare prices' })).toBeVisible();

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

        await expect(status(page)).toHaveText('Select a price to see where it comes from.');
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
        await page.getByRole('option', { name: `E2E editor contract ${suffix}` }).click();
        // The open picker hides the rest of the page from assistive technology
        await page.keyboard.press('Escape');
        await expect(grid(page).getByRole('columnheader')).toHaveCount(3);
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
        await expect(variants.first().locator('[data-cell-kind="percentage"]')).toContainText('15% off');
        // The cards show every list, so no column is hidden
        await expect(page.getByRole('button', { name: /more column/ })).toHaveCount(0);
        await saveScreenshot(page, 'price-editor-phone', { fullPage: false });
    });

    // OSS-2003 — an unknown source shows no rows
    test('shows no variants for an unknown source', async ({ page }) => {
        await page.goto('/price-lists/edit-prices?source=orders:1');
        await expect(page.getByText('No variants to price')).toBeVisible();
    });
});
