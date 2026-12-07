import { expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { createCrudTestSuite } from '../../utils/crud-test-factory.js';
import { ScopeFixtures, startInStore } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

// SalesChannels (phase 10, P10-2). The list shows the active Store's SalesChannels, so the CRUD
// suite works in a Store of its own, in sessions of their own: deleting the Store deletes the
// sessions in it.

const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
let fixtures: ScopeFixtures;
let crudStoreId: string;
let storeId: string;

test.beforeAll(async ({ browser }) => {
    fixtures = await ScopeFixtures.open(browser);
    crudStoreId = await fixtures.createStore(`e2e-sales-channels-crud-${suffix}`);
    storeId = await fixtures.createStore(`e2e-sales-channels-${suffix}`, { globalCatalog: 'ALL' });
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

    test('should offer only the listed products under an ONLY assortment', async ({ page }) => {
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
        await products.getByRole('button', { name: 'Add product' }).click();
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
