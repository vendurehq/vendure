import { expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, startInAllStores, startInStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// SalesChannels (phase 10, P10-2). The list shows the active Store's SalesChannels, so the CRUD
// suite works in a Store of its own, in sessions of their own: deleting the Store deletes the
// sessions in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;
const storeCode = `e2e-sales-channels-${suffix}`;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(`e2e-sales-channels-crud-${suffix}`);
    storeId = await fixtures.createStore(storeCode, { globalCatalog: 'ALL' });
});

test.afterAll(async () => {
    await fixtures?.cleanUp();
});

test.describe('Sales channels', () => {
    test.describe.configure({ mode: 'serial' });

    createCrudTestSuite({
        entityName: 'sales channel',
        entityNamePlural: 'sales channels',
        listPath: '/sales-channels',
        listTitle: 'Sales channels',
        newButtonLabel: 'New Sales Channel',
        newPageTitle: 'New sales channel',
        createFields: [
            { label: 'Code', value: 'e2e-test-sales-channel' },
            { label: 'Token', value: `e2e-test-sales-channel-token-${suffix}` },
        ],
        updateFields: [{ label: 'Code', value: 'e2e-test-sales-channel-updated' }],
        hasBulkDelete: true,
        ownSession: { preparePage: page => startInStore(page, crudStoreId) },
    });
});

test.describe('Sales channel assortment', () => {
    test.describe.configure({ mode: 'serial' });

    test('should offer only the listed products under an ONLY assortment', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInStore(page, storeId);
            const code = `e2e-only-${suffix}`;
            const { createSalesChannel } = await fixtures.gql(
                `mutation ($input: CreateSalesChannelInput!) { createSalesChannel(input: $input) { id } }`,
                { input: { storeId, code } },
            );
            const dp = new BaseDetailPage(page, {
                newPath: '/sales-channels/new',
                pathPrefix: '/sales-channels/',
                newTitle: 'New sales channel',
            });
            await dp.gotoExisting(createSalesChannel.id);
            await expect(page.getByTestId('page-heading')).toContainText(code, { timeout: 10_000 });
            await page.waitForLoadState('networkidle');

            await dp.selectOption('Assortment', 'Only the listed items');
            await dp.clickUpdate();
            await dp.expectSuccessToast(/Successfully updated sales channel/);
            await expect(
                page.getByText('The sales channel offers only these products and variants.'),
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

// With two or more Stores the server needs to know whose SalesChannels to list, so in the All
// Stores scope the page lists those of the Store picked on it.
test.describe('Sales channels in the All Stores scope', () => {
    test('should list the SalesChannels of the Store picked on the page', async ({ browser }) => {
        const code = `e2e-global-sales-channel-${suffix}`;
        await fixtures.gql(
            `mutation ($input: CreateSalesChannelInput!) { createSalesChannel(input: $input) { id } }`,
            { input: { storeId, code } },
        );
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await page.goto('/sales-channels');
            await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
            const picker = page.getByTestId('store-picker');
            await expect(picker).toBeVisible({ timeout: 10_000 });
            await expect(page.locator('tbody tr').first()).toBeVisible();

            await picker.click();
            await page.getByPlaceholder('Search stores...').fill(storeCode);
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(picker).toContainText(storeCode);
            await expect(page.locator('tbody').getByText(code, { exact: true })).toBeVisible({
                timeout: 10_000,
            });

            await page.getByRole('link', { name: 'New Sales Channel' }).click();
            await expect(page).toHaveURL(new RegExp(`/sales-channels/new\\?storeId=${storeId}`));
            await expect(page.getByTestId('store-picker')).toContainText(storeCode);
        });
    });
});

// OSS-2005 — an administrator of all Stores picks the Store on the page, whatever the Dashboard's
// scope, and another Store's SalesChannel opens in the global scope with that Store's Markets
test.describe('Sales channels with the Dashboard on a Store', () => {
    test("should list and open another Store's SalesChannels", async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInStore(page, crudStoreId);
            await page.goto('/sales-channels');
            const picker = page.getByTestId('store-picker');
            // The Dashboard's Store is the default
            await expect(picker).toContainText(`e2e-sales-channels-crud-${suffix}`, { timeout: 10_000 });

            await picker.click();
            await page.getByPlaceholder('Search stores...').fill(storeCode);
            await page.getByRole('option', { name: storeCode, exact: true }).click();
            await expect(picker).toContainText(storeCode);
            // The default SalesChannel of a Store has the Store's code, and so has its default Market
            const row = page.locator('tbody').getByRole('link', { name: storeCode, exact: true });
            await expect(row).toBeVisible({ timeout: 10_000 });

            await row.click();
            await expect(page.getByTestId('page-heading')).toContainText(storeCode, { timeout: 10_000 });
            const dp = new BaseDetailPage(page, {
                newPath: '/sales-channels/new',
                pathPrefix: '/sales-channels/',
                newTitle: 'New sales channel',
            });
            await expect(dp.formItem('Default market').getByRole('combobox')).toBeEnabled({
                timeout: 10_000,
            });
            await expect(page.getByText('Could not load market choices')).toHaveCount(0);
            await saveScreenshot(page, 'oss-2005-3d-sales-channel-global-admin-in-store');
        });
    });
});
