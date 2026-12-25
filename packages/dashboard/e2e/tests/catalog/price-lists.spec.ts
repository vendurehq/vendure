import { type BrowserContextOptions, expect, type Locator, type Page, test } from '@playwright/test';

import { BaseListPage } from '../../page-objects/list-page.base.js';
import { LoginPage } from '../../page-objects/login-page.js';
import { chooseOption, optionNames } from '../../utils/base-ui-popups.js';
import { ScopeFixtures, setDashboardScope, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

/** The currency codes a currency select offers. They load after the page, so poll them. */
const CURRENCY_NAMES: Record<string, string> = { EUR: 'Euro (€)', USD: 'US Dollar ($)' };

/** The names of the currencies the picker offers, sorted. */
const currencyOptions = async (picker: Locator) => (await optionNames(picker)).sort();

/** The currency picker of the price list page. */
const currencyPicker = (page: Page) =>
    page.locator('[data-slot="field"]').filter({ hasText: 'Currency' }).getByRole('combobox').first();

/**
 * The price list editor. Each run creates its own Store with a USD and an EUR Market, which owns the
 * lists, so they don't touch the other suites. The suite signs in with its own session: a request in
 * the Store makes it the session's active Store, and deleting the Store at the end deletes that
 * session, which must not be the one the other suites share.
 */
test.describe('price lists', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = Date.now();
    // Whole days, so the dates read back as they were sent
    const today = Math.floor(suffix / 86_400_000) * 86_400_000;
    const validFrom = new Date(today - 86_400_000).toISOString();
    const validUntil = new Date(today + 30 * 86_400_000).toISOString();
    const storeCode = `e2e-price-lists-${suffix}`;
    const groupName = `E2E price list group ${suffix}`;
    let fixtures: ScopeFixtures;
    let storeId: string;
    let groupId: string;
    let priceListId: string;
    let variantId: string;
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
        await fixtures.createMarket(storeCode, `${storeCode}-eur`, 'EUR');
        const { createCustomerGroup } = await fixtures.gql(
            `mutation ($input: CreateCustomerGroupInput!) { createCustomerGroup(input: $input) { id } }`,
            { input: { name: groupName } },
        );
        groupId = createCustomerGroup.id;
        const { products } = await fixtures.gql(
            `query { products(options: { filter: { name: { eq: "Laptop" } } }) { items { id variants { id sku } } } }`,
        );
        const laptop = products.items[0];
        variantId = laptop.variants[0].id;
        await fixtures.gql(
            `mutation ($input: SetProductsStoreListingInput!) {
                setProductsStoreListing(input: $input) { storeId }
            }`,
            { input: { storeIds: [storeId], productIds: [laptop.id], status: 'LISTED' } },
        );
        // The variant's base price in the Store's EUR base list
        const { priceLists } = await fixtures.gql(
            `query { priceLists(options: { filter: { currencyCode: { eq: "EUR" }, isBase: { eq: true } } }) { items { id owner { storeId } } } }`,
            undefined,
            storeCode,
        );
        const eurBase = priceLists.items.find((l: any) => l.owner?.storeId === storeId);
        await fixtures.upsertPriceListEntries(
            eurBase.id,
            [{ productVariantId: variantId, type: 'FIXED_PRICE', price: 123456 }],
            storeCode,
        );
    });

    test.afterAll(async () => {
        const { priceLists } = await fixtures.gql(
            `query { priceLists(options: { filter: { isBase: { eq: false } } }) { items { id owner { storeId } } } }`,
            undefined,
            storeCode,
        );
        const ids = priceLists.items.filter((l: any) => l.owner?.storeId === storeId).map((l: any) => l.id);
        if (ids.length) {
            await fixtures.gql(`mutation ($ids: [ID!]!) { deletePriceLists(ids: $ids) { result } }`, { ids });
        }
        await fixtures.gql(`mutation ($id: ID!) { deleteCustomerGroup(id: $id) { result } }`, {
            id: groupId,
        });
        await fixtures.cleanUp();
    });

    test.beforeEach(async ({ page }) => {
        await startInAllStores(page);
    });

    const entriesTable = (page: Page) => page.getByTestId('price-list-entries');

    test('creates a list for a customer group at priority 10, then gives it a validity window', async ({
        page,
    }) => {
        await page.goto('/price-lists/new');
        await expect(page.getByRole('heading', { name: 'New price list' })).toBeVisible();
        // A list for a customer group belongs to a Store: a shared list is for every buyer
        await chooseOption(page.getByRole('combobox', { name: 'Owner' }), 'A Store');
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        // The currencies come with the Markets of the Store. The currency picker closes if they
        // arrive while it is open
        const marketsLoaded = page.waitForResponse(
            resp => !!resp.request().postData()?.includes('PriceListMarkets') && resp.ok(),
        );
        await page.getByRole('option', { name: storeCode, exact: true }).click();
        await marketsLoaded;
        await expect(page.getByTestId('role-owner-picked')).toHaveText(storeCode);
        const field = (label: string) =>
            page.locator('[data-slot="field"]').filter({ hasText: label }).first();
        await field('Name').getByRole('textbox').fill('E2E contract');
        await field('Code').getByRole('textbox').fill(`e2e-contract-${suffix}`);
        await chooseOption(field('Currency').getByRole('combobox'), 'US Dollar ($)');
        await saveScreenshot(page, 'price-list-new', { fullPage: false });
        await field('Priority').getByRole('spinbutton').fill('10');

        // Who the list is for: the customer group instead of the public target
        const targets = page.getByTestId('price-list-targets');
        await chooseOption(targets.getByLabel('Target type'), 'Customer group');
        await targets.getByRole('combobox', { name: 'Add customer groups' }).click();
        await page.getByRole('option', { name: groupName }).click();
        await page.keyboard.press('Escape');
        await expect(targets.getByTestId('price-list-target-picked')).toHaveText(groupName);
        await saveScreenshot(page, 'c2-targets');

        await page.getByRole('button', { name: 'Create' }).click();
        await expect(page.getByText('Created the price list')).toBeVisible();
        await expect(page).toHaveURL(/\/price-lists\/(?!new)[^/]+$/);
        priceListId = new URL(page.url()).pathname.split('/').pop()!;

        // The validity window is set through the API: the date pickers are the shared DateTimeInput
        await fixtures.gql(
            `mutation ($input: UpdatePriceListInput!) { updatePriceList(input: $input) { id } }`,
            { input: { id: priceListId, validFrom, validUntil } },
            storeCode,
        );
        const { priceList } = await fixtures.gql(
            `query ($id: ID!) { priceList(id: $id) { priority currencyCode validFrom validUntil targets { type targetId } owner { kind storeId } } }`,
            { id: priceListId },
            storeCode,
        );
        expect(priceList).toMatchObject({
            priority: 10,
            currencyCode: 'USD',
            targets: [{ type: 'customerGroup', targetId: groupId }],
            owner: { kind: 'STORE', storeId },
        });
        expect(priceList.validFrom).toBe(validFrom);
        expect(priceList.validUntil).toBe(validUntil);
    });

    test('adds a fixed and a percentage entry, edits one and deletes one', async ({ page }) => {
        await page.goto(`/price-lists/${priceListId}`);
        const table = entriesTable(page);
        const dialog = page.getByTestId('price-list-entry-dialog');

        const addEntry = async (fill: () => Promise<void>) => {
            await table.getByRole('button', { name: 'Add price' }).click();
            await dialog.getByText('Pick a variant').click();
            await page.getByPlaceholder('Search variants...').fill('Laptop 13');
            await page.getByRole('option').filter({ hasText: 'Laptop' }).first().click();
            await expect(dialog.getByTestId('price-list-entry-variant')).toContainText('Laptop');
            // Close the variant picker
            await dialog.getByRole('heading', { name: 'Add price' }).click();
            await expect(page.getByPlaceholder('Search variants...')).toBeHidden();
            await fill();
            await dialog.getByRole('button', { name: 'Save price' }).click();
            await expect(page.getByText('Saved the price').first()).toBeVisible();
            await expect(dialog).toBeHidden();
        };

        await addEntry(async () => {
            await dialog.locator('input[name="price"]').fill('999');
            await saveScreenshot(page, 'c2-entry-dialog');
        });
        await expect(table.getByRole('row').filter({ hasText: 'Fixed price' })).toContainText('999');

        await addEntry(async () => {
            await chooseOption(dialog.getByLabel('Type'), 'Percentage off the base price');
            await dialog.getByLabel('Percentage off').fill('15');
            await dialog.getByLabel('Minimum quantity').fill('10');
            await saveScreenshot(page, 'price-list-entry-percentage', { fullPage: false });
        });
        const percentageRow = table.getByRole('row').filter({ hasText: 'Percentage off' });
        await expect(percentageRow).toContainText('15% off');
        await expect(percentageRow).toContainText('10');

        // Edit the percentage entry
        await percentageRow.getByTestId('dt-row-actions-trigger').click();
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        // The variant and minimum quantity identify the entry, so they can't change here
        await expect(dialog.getByLabel('Minimum quantity')).not.toBeEditable();
        await dialog.getByLabel('Percentage off').fill('20');
        await dialog.getByRole('button', { name: 'Save price' }).click();
        await expect(dialog).toBeHidden();
        await expect(table.getByRole('row').filter({ hasText: 'Percentage off' })).toContainText('20% off');
        await saveScreenshot(page, 'c2-price-list-detail');

        // The price is read as the other price inputs read it: a decimal comma, and thousands
        // separators in either style
        for (const [typed, saved] of [
            ['12,50', '$12.50'],
            ['1,234.50', '$1,234.50'],
            ['1.234,50', '$1,234.50'],
        ]) {
            const fixedRow = table.getByRole('row').filter({ hasText: 'Fixed price' });
            await fixedRow.getByTestId('dt-row-actions-trigger').click();
            await page.getByRole('menuitem', { name: 'Edit' }).click();
            await dialog.locator('input[name="price"]').fill(typed);
            await dialog.getByRole('button', { name: 'Save price' }).click();
            await expect(dialog).toBeHidden();
            await expect(fixedRow).toContainText(saved);
        }

        // Delete the fixed entry
        await table
            .getByRole('row')
            .filter({ hasText: 'Fixed price' })
            .getByTestId('dt-row-actions-trigger')
            .click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        await expect(table.getByRole('row').filter({ hasText: 'Fixed price' })).toHaveCount(0);
        await expect(table.getByRole('row').filter({ hasText: 'Percentage off' })).toHaveCount(1);
    });

    // An edit states the entry it is based on, so it never overwrites what another admin saved meanwhile
    test('keeps a price that another admin saved while the entry was being edited', async ({ page }) => {
        await page.goto(`/price-lists/${priceListId}`);
        const table = entriesTable(page);
        const dialog = page.getByTestId('price-list-entry-dialog');
        const percentageRow = table.getByRole('row').filter({ hasText: 'Percentage off' });
        await expect(percentageRow).toContainText('20% off');

        await percentageRow.getByTestId('dt-row-actions-trigger').click();
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        await dialog.getByLabel('Percentage off').fill('30');
        await fixtures.upsertPriceListEntries(
            priceListId,
            [{ productVariantId: variantId, type: 'PERCENTAGE_DISCOUNT', percentage: 25, minQuantity: 10 }],
            storeCode,
        );

        await dialog.getByRole('button', { name: 'Save price' }).click();
        await expect(dialog.getByTestId('price-list-entry-conflict')).toContainText(
            'Someone else set it to 25% off',
        );
        await saveScreenshot(page, 'c2-entry-conflict');

        // The second save is based on the price the other admin saved
        await dialog.getByRole('button', { name: 'Save price' }).click();
        await expect(dialog).toBeHidden();
        await expect(percentageRow).toContainText('30% off');
    });

    // OSS-2003 — the variants of a list open in the price editor, next to the Store's base prices
    test('opens the variants of the list in the price editor', async ({ page }) => {
        await page.goto(`/price-lists/${priceListId}`);
        await entriesTable(page).getByRole('link', { name: 'Edit prices' }).click();
        await expect(page).toHaveURL(/\/price-lists\/edit-prices/);
        const grid = page.getByRole('grid', { name: 'Prices' });
        const headers = grid.getByRole('columnheader');
        // The list, then the Store's base list of its currency
        await expect(headers.nth(1)).toContainText('E2E contract');
        await expect(headers.nth(2)).toContainText('Base prices (USD)');
        const row = grid.getByRole('row').filter({ hasText: 'Laptop' });
        await expect(row).toHaveCount(1);
        // The list's only entry starts at quantity 10, so the cell shows that tier, not "Not set"
        const tier = row.getByRole('gridcell').nth(0);
        await expect(tier).toHaveAttribute('data-cell-kind', 'tiered');
        await expect(tier).toContainText('From 10');
        await tier.click();
        await expect(page.getByTestId('price-editor-status')).toContainText('Stored from quantity 10.');
        // The Store's USD base list holds a price of its own
        await expect(row.getByRole('gridcell').nth(1)).toHaveAttribute('data-cell-kind', 'price');
        // A list's variants are paged by its entries, so the range counts prices
        await expect(page.getByText('Prices 1–1 of 1')).toBeVisible();
    });

    test('duplicates the list in another currency', async ({ page }) => {
        await page.goto(`/price-lists/${priceListId}`);
        const duplicate = page.getByTestId('duplicate-price-list');
        await expect(duplicate.getByRole('combobox')).toContainText('Euro (€)');
        await duplicate.getByRole('button', { name: 'Duplicate in another currency' }).click();
        await expect(page.getByText('Created a copy of the price list')).toBeVisible();
        await expect(page).not.toHaveURL(new RegExp(`/price-lists/${priceListId}$`));
        await expect(page.getByTestId('price-list-currency')).toHaveText('EUR');

        const copyId = page.url().split('/').pop()!;
        const { priceList } = await fixtures.gql(
            `query ($id: ID!) { priceList(id: $id) { priority currencyCode validUntil targets { type targetId } } }`,
            { id: copyId },
            storeCode,
        );
        expect(priceList).toMatchObject({
            priority: 10,
            currencyCode: 'EUR',
            targets: [{ type: 'customerGroup', targetId: groupId }],
        });
        expect(priceList.validUntil).toBe(validUntil);
        // No entries are copied
        await expect(entriesTable(page).getByRole('row').filter({ hasText: 'Laptop' })).toHaveCount(0);
    });

    test("lists the Store's lists, and a base list can't be deleted", async ({ page }) => {
        const list = new BaseListPage(page, {
            // All Stores also lists the price lists of the other suites' Stores
            path: '/price-lists?perPage=100',
            title: 'Price lists',
            newButtonLabel: 'New price list',
        });
        await list.goto();
        await list.expectLoaded();
        await expect(list.getRows().filter({ hasText: 'E2E contract' })).toHaveCount(2);
        // All Stores lists the base lists of every Store
        const baseRow = list.getRows().filter({ hasText: 'base-usd' }).filter({ hasText: storeCode });
        await expect(baseRow).toContainText('Base');
        await saveScreenshot(page, 'c2-price-lists');

        await baseRow.getByText('Base prices (USD)').click();
        await expect(page.getByTestId('price-list-base-note')).toBeVisible();
        // A base list is for everyone, always applies and has fixed prices only
        await expect(page.getByTestId('price-list-public-only')).toBeVisible();
        await expect(page.getByText('Valid from')).toHaveCount(0);
        await page.getByTestId('price-list-entries').getByRole('button', { name: 'Add price' }).click();
        const entryType = page.getByTestId('price-list-entry-dialog').getByLabel('Type');
        await expect(entryType).toBeDisabled();
        await expect(entryType).toContainText('Fixed price');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('duplicate-price-list')).toHaveCount(0);

        // Bulk delete with a base list selected only deletes the others
        await list.goto();
        await list.expectLoaded();
        await expect(list.getRows().filter({ hasText: 'E2E contract' })).toHaveCount(2);
        const rows = list.getRows();
        const count = await rows.count();
        const indices: number[] = [];
        for (let i = 0; i < count; i++) {
            const text = await rows.nth(i).innerText();
            if (
                (text.includes('base-usd') && text.includes(storeCode)) ||
                text.includes('E2E contract (EUR)')
            ) {
                indices.push(i);
            }
        }
        await list.bulkDelete(indices);
        await expect(list.getRows().filter({ hasText: 'E2E contract' })).toHaveCount(1);
        await expect(baseRow).toHaveCount(1);
    });

    test("shows the variant's prices across Markets on the variant page", async ({ page }) => {
        await page.goto(`/product-variants/${variantId}`);
        const block = page.getByTestId('variant-price-lists');
        const lists = block.getByTestId('variant-price-list');
        const eur = lists.filter({ hasText: 'Base prices (EUR)' }).filter({ hasText: storeCode });
        await expect(eur).toContainText(`${storeCode}-eur`);
        await expect(eur).not.toContainText('Every Market');
        const price = eur.getByRole('textbox', { name: /Price for Base prices/ });
        await expect(price).toHaveCount(1);
        await expect(price).toHaveValue('1234.56');
        const contract = lists.filter({ hasText: 'E2E contract' }).filter({ hasText: storeCode });
        const discount = contract.getByRole('textbox', { name: /Percentage off.*quantity 10/ });
        await expect(discount).toHaveValue('30');
        await block.scrollIntoViewIfNeeded();
        await saveScreenshot(page, 'c2-variant-prices-across-markets');

        await price.fill('1300');
        await page.getByRole('button', { name: 'Update' }).click();
        await expect(page.getByText('Successfully updated product variant')).toBeVisible();
        await page.reload();
        await expect(price).toHaveValue('1300.00');
        await expect(discount).toHaveValue('30');

        // The price is read as the other price inputs read it
        for (const [typed, saved] of [
            ['12,50', '12.50'],
            ['1,234.75', '1234.75'],
            ['2.345,60', '2345.60'],
        ]) {
            await price.fill(typed);
            await page.getByRole('button', { name: 'Update' }).click();
            await expect(page.getByText('Successfully updated product variant')).toBeVisible();
            await page.reload();
            await expect(price).toHaveValue(saved);
        }
        await price.fill('1300');
        await page.getByRole('button', { name: 'Update' }).click();
        await expect(page.getByText('Successfully updated product variant')).toBeVisible();
    });

    // OSS-2005 — a new list's owner is picked on its page, not taken from the sidebar
    test('picks the owner of a new list in All Stores', async ({ page }) => {
        await page.goto('/price-lists/new');
        await expect(page.getByRole('heading', { name: 'New price list' })).toBeVisible();
        const ownerKind = page.getByRole('combobox', { name: 'Owner' });
        // A list can be shared, so All Stores gives a shared list
        await expect(ownerKind).toContainText('Shared');
        // The picker names the owner, so the label below it is not repeated
        await expect(page.getByTestId('price-list-owner')).toHaveCount(0);

        await chooseOption(ownerKind, 'A Store');
        await expect(page.getByTestId('new-entity-owner-note')).toHaveText('Pick a Store to create this in.');
        await expect(page.getByRole('button', { name: 'Create' })).toBeDisabled();
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        // The currency picker closes if its options arrive while it is open
        const currenciesLoaded = page.waitForResponse(
            resp => !!resp.request().postData()?.includes('PriceListMarkets') && resp.ok(),
        );
        await page.getByRole('option', { name: storeCode, exact: true }).click();
        await currenciesLoaded;
        await expect(page.getByTestId('role-owner-picked')).toHaveText(storeCode);
        await expect(page.getByRole('option', { name: storeCode, exact: true })).toBeHidden();
        await expect(page.getByTestId('new-entity-owner-note')).toHaveCount(0);
        // The currencies are those of the Markets of the Store picked
        const currency = currencyPicker(page);
        await expect.poll(() => currencyOptions(currency)).toEqual(['Euro (€)', 'US Dollar ($)']);
        await saveScreenshot(page, 'oss-2005-3b-price-list-owner-store');
    });

    // OSS-2005 — a shared new list can have the currencies of every Store
    test('offers a shared new list the currencies of every Store', async ({ page }) => {
        // The currency picker closes if its options arrive while it is open
        const currenciesLoaded = page.waitForResponse(
            resp => !!resp.request().postData()?.includes('PriceListCurrencyCodes') && resp.ok(),
        );
        await page.goto('/price-lists/new');
        await expect(page.getByRole('heading', { name: 'New price list' })).toBeVisible();
        await chooseOption(page.getByRole('combobox', { name: 'Owner' }), 'Shared');
        await currenciesLoaded;
        // EUR is the currency of this run's Store only
        const currency = currencyPicker(page);
        expect(await optionNames(currency)).toEqual(expect.arrayContaining(['Euro (€)', 'US Dollar ($)']));
    });
});

/**
 * A Seller's administrator names the Markets of a price list of its Seller: those of the Stores in
 * which the Seller has a LISTED Listing.
 */
test.describe('price lists of a Seller', () => {
    const suffix = Date.now();
    const storeCode = `e2e-seller-markets-${suffix}`;
    const sellerName = `E2E Market Seller ${suffix}`;
    let fixtures: ScopeFixtures;
    let sellerId: string;
    let adminEmail: string;
    let storeMarkets: Array<{ code: string; currencyCode: string }>;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const storeId = await fixtures.createStore(storeCode);
        await fixtures.createMarket(storeCode, `${storeCode}-eur`, 'EUR');
        const { markets } = await fixtures.gql(
            `query { markets { items { code currencyCode } } }`,
            undefined,
            storeCode,
        );
        storeMarkets = markets.items;
        sellerId = await fixtures.createSeller(sellerName);
        // A Store where the Seller has only a pending Listing adds no Market
        const otherStoreCode = `${storeCode}-pending`;
        const otherStoreId = await fixtures.createStore(otherStoreCode);
        const { variantId } = await fixtures.createProduct(`E2E seller markets ${suffix}`);
        const createListing = `mutation ($input: CreateListingInput!) { createListing(input: $input) { id } }`;
        const { createListing: approved } = await fixtures.gql(createListing, {
            input: { productVariantId: variantId, storeId, sellerId },
        });
        await fixtures.gql(createListing, {
            input: { productVariantId: variantId, storeId: otherStoreId, sellerId },
        });
        await fixtures.gql(`mutation ($id: ID!) { setListingStatus(id: $id, status: LISTED) { id } }`, {
            id: approved.id,
        });
        adminEmail = await fixtures.createAdministratorWithRole(
            `e2e-seller-prices-${suffix}`,
            ['ReadPriceList', 'CreatePriceList', 'UpdatePriceList', 'ReadCatalog'],
            { kind: 'SELLER', sellerId },
        );
    });

    test.afterAll(async () => {
        await fixtures.cleanUp();
    });

    test('offers the Markets of the Stores where the Seller has a LISTED Listing', async ({ browser }) => {
        const { page, close } = await fixtures.signIn(browser, adminEmail);
        try {
            await setDashboardScope(page, { kind: 'SELLER', sellerId });
            // The currency picker closes if its options arrive while it is open
            const currenciesLoaded = page.waitForResponse(
                resp => !!resp.request().postData()?.includes('PriceListMarkets') && resp.ok(),
            );
            await page.goto('/price-lists/new');
            await expect(page.getByRole('heading', { name: 'New price list' })).toBeVisible();
            // The owner is named, although the administrator can't list Sellers
            await expect(page.getByTestId('price-list-owner')).toHaveText(sellerName);
            // The currencies are those of the Seller's Markets, and the picker offers those of the
            // list's currency
            await currenciesLoaded;
            const currency = currencyPicker(page);
            await expect
                .poll(() => currencyOptions(currency))
                .toEqual(
                    [
                        ...new Set(storeMarkets.map(m => CURRENCY_NAMES[m.currencyCode] ?? m.currencyCode)),
                    ].sort(),
                );
            await chooseOption(currency, 'Euro (€)');
            // The form settles after the change of currency, which would close the picker
            await page.waitForLoadState('networkidle');
            await page.getByPlaceholder('Every Market').click();
            await expect(page.getByRole('option')).toHaveText(
                storeMarkets.filter(m => m.currencyCode === 'EUR').map(m => m.code),
            );
            // The picker opens with an animation
            await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
            await saveScreenshot(page, 'seller-price-list-markets', { fullPage: false });
        } finally {
            await close();
        }
    });
});
