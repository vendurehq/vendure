import { expect, type Page, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { addStoreFilter, changeStoreFilter, storeFilterChip } from '../../utils/store-filter.js';

// SalesChannels (phase 10, P10-2). The CRUD suite works in the list filtered by a Store of its own, in
// sessions of their own: deleting the Store deletes the sessions in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;
const storeCode = `e2e-sales-channels-${suffix}`;
const crudStoreCode = `e2e-sales-channels-crud-${suffix}`;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(crudStoreCode);
    storeId = await fixtures.createStore(storeCode, { globalCatalog: 'ALL_EXCEPT' });
});

test.afterAll(async () => {
    await fixtures?.cleanUp();
});

test.describe('Sales Channels', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'sales channel',
        entityNamePlural: 'sales channels',
        listPath: '/sales-channels',
        listTitle: 'Sales Channels',
        newButtonLabel: 'New Sales Channel',
        newPageTitle: 'New Sales Channel',
        createFields: [
            { label: 'Code', value: 'e2e-test-sales-channel' },
            { label: 'Token', value: `e2e-test-sales-channel-token-${suffix}` },
        ],
        updateFields: [{ label: 'Code', value: 'e2e-test-sales-channel-updated' }],
        hasBulkDelete: true,
        search: () => `?store=${crudStoreId}`,
        ownSession: { preparePage: startInAllStores },
    });
});

test.describe('Sales Channel assortment', () => {
    test.describe.configure({ mode: 'serial' });

    test('should offer only the listed products under an ONLY assortment', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const code = `e2e-only-${suffix}`;
            const { createSalesChannel } = await fixtures.gql(
                `mutation ($input: CreateSalesChannelInput!) { createSalesChannel(input: $input) { id } }`,
                { input: { storeId, code } },
            );
            const dp = new BaseDetailPage(page, {
                newPath: '/sales-channels/new',
                pathPrefix: '/sales-channels/',
                newTitle: 'New Sales Channel',
            });
            await dp.gotoExisting(createSalesChannel.id);
            await expect(page.getByTestId('page-heading')).toContainText(code, { timeout: 10_000 });
            await page.waitForLoadState('networkidle');

            await dp.selectOption('Assortment', 'Only the listed items');
            await dp.clickUpdate();
            await dp.expectSuccessToast(/Successfully updated Sales Channel/);
            await expect(
                page.getByText('The Sales Channel offers only these products and variants.'),
            ).toBeVisible();

            const products = page.getByTestId('catalog-item-list-product');
            await products.getByRole('combobox', { name: 'Add product' }).click();
            await page.getByPlaceholder('Search products...').fill('Laptop');
            await page
                .getByRole('option', { name: /Laptop/ })
                .first()
                .click();
            await expect(products.getByRole('link', { name: 'Laptop' })).toBeVisible({ timeout: 10_000 });
            // Screenshot the list without the toasts over it
            await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });
            await products.scrollIntoViewIfNeeded();
            await saveScreenshot(page, 'a4-sales-channel-assortment');

            const { salesChannel } = await fixtures.gql(
                `query ($id: ID!) { salesChannel(id: $id) { assortment assortmentProductIds } }`,
                { id: createSalesChannel.id },
            );
            expect(salesChannel.assortment).toBe('ONLY');
            expect(salesChannel.assortmentProductIds).toHaveLength(1);
        });
    });
});

// OSS-2005 — an administrator of all Stores sees the SalesChannels of every Store in one list, by Store
test.describe('Sales Channels of all Stores', () => {
    const newSalesChannelPage = (page: Page) =>
        new BaseDetailPage(page, {
            newPath: '/sales-channels/new',
            pathPrefix: '/sales-channels/',
            newTitle: 'New Sales Channel',
        });
    const createSalesChannel = (id: string, code: string) =>
        fixtures.gql(
            `mutation ($input: CreateSalesChannelInput!) { createSalesChannel(input: $input) { id } }`,
            { input: { storeId: id, code } },
        );

    test('should list the SalesChannels by Store, each Store with the number of its SalesChannels', async ({
        browser,
    }) => {
        const term = `grouped-${suffix}`;
        await createSalesChannel(crudStoreId, `c-${term}`);
        await createSalesChannel(storeId, `b-${term}`);
        await createSalesChannel(storeId, `a-${term}`);
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/sales-channels');
            const headings = page.locator('[data-slot="data-table-group-heading"]');
            await expect(headings.first()).toBeVisible({ timeout: 10_000 });
            await expect(page.getByTestId('store-picker')).toHaveCount(0);

            await page.getByPlaceholder('Search Sales Channels...').fill(term);
            await expect(page.locator('tbody tr')).toHaveText([
                `${crudStoreCode} · 1 Sales Channel`,
                new RegExp(`c-${term}`),
                `${storeCode} · 2 Sales Channels`,
                new RegExp(`a-${term}`),
                new RegExp(`b-${term}`),
            ]);

            await addStoreFilter(page, storeCode);
            await expect(page.locator('tbody tr')).toHaveCount(2);
            await expect(headings).toHaveCount(0);
            await page.getByRole('link', { name: 'New Sales Channel' }).click();
            await expect(page).toHaveURL(new RegExp(`/sales-channels/new\\?store=${storeId}`));
            await expect(newSalesChannelPage(page).formItem('Store').getByRole('combobox')).toContainText(
                storeCode,
            );
        });
    });

    // The Markets which a SalesChannel sells belong to its Store
    test('should offer the Markets of the Store picked for a new SalesChannel', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const dp = newSalesChannelPage(page);
            await dp.gotoNew();
            await dp.expectNewPageLoaded();
            const defaultMarket = dp.formItem('Default Market').getByRole('combobox');
            await expect(defaultMarket).toBeDisabled();
            await expect(page.getByText('Could not load Market choices')).toHaveCount(0);

            const code = `e2e-picked-sales-channel-${suffix}`;
            await dp.fillInput('Code', code);
            const store = dp.formItem('Store').getByRole('combobox');
            const pickStore = async (picked: string) => {
                await store.click();
                await page.getByPlaceholder('Search Stores...').fill(picked);
                await page.getByRole('option', { name: picked, exact: true }).click();
                await expect(store).toHaveText(picked);
                await expect(defaultMarket).toBeEnabled({ timeout: 10_000 });
            };
            await pickStore(crudStoreCode);
            // The default Market of a Store has the Store's code
            await dp.selectOption('Default Market', crudStoreCode);
            await expect(defaultMarket).toContainText(crudStoreCode);

            // Another Store does not sell in that Market
            await pickStore(storeCode);
            await expect(defaultMarket).not.toContainText(crudStoreCode);
            await expect(dp.formItem('Code').getByRole('textbox')).toHaveValue(code);
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created Sales Channel/);
            await dp.expectNavigatedToExisting();
            await expect(page.getByTestId('settings-page-store-label')).toHaveText(storeCode);
        });
    });
});

// OSS-2005 — an administrator of all Stores opens the SalesChannel of another Store than the one of
// the link, and it opens with that Store's Markets
test.describe('Sales Channels of another Store', () => {
    test("should list and open another Store's SalesChannels", async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto(`/sales-channels?store=${crudStoreId}`);
            await expect(storeFilterChip(page)).toContainText(crudStoreCode, { timeout: 10_000 });

            await changeStoreFilter(page, storeCode);
            // The default SalesChannel of a Store has the Store's code, and so has its default Market
            const row = page.locator('tbody').getByRole('link', { name: storeCode, exact: true });
            await expect(row).toBeVisible({ timeout: 10_000 });

            await row.click();
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            const dp = new BaseDetailPage(page, {
                newPath: '/sales-channels/new',
                pathPrefix: '/sales-channels/',
                newTitle: 'New Sales Channel',
            });
            await expect(dp.formItem('Default Market').getByRole('combobox')).toBeEnabled({
                timeout: 10_000,
            });
            await expect(page.getByText('Could not load Market choices')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-3d-sales-channel-global-admin');
        });
    });
});
