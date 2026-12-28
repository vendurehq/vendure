import { expect, type Page, test } from '@playwright/test';

import { BaseListPage } from '../../page-objects/list-page.base.js';
import { withOwnSession } from '../../utils/own-session.js';
import {
    ScopeFixtures,
    showOnlyDefaultStore,
    startInAllStores,
    startInStore,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import {
    addStoreFilter,
    expectNoStoreFilter,
    openNewStoreFilter,
    storeFilterChip,
} from '../../utils/store-filter.js';

const LISTS = [
    { path: '/products', title: 'Products', storeColumn: 'Stores' },
    { path: '/product-variants', title: 'Product Variants', storeColumn: 'Stores' },
    { path: '/orders', title: 'Orders', storeColumn: 'Store' },
    { path: '/listings', title: 'Listings', storeColumn: 'Store' },
];

const openList = async (page: Page, { path, title }: { path: string; title: string }) => {
    const list = new BaseListPage(page, { path, title, newButtonLabel: 'New' });
    await list.goto();
    await list.expectLoaded();
    return list;
};
const headers = async (page: Page) =>
    (await page.locator('thead th').allInnerTexts()).map(text => text.trim());

// The Store filter and the Store column which the lists have in common
test.describe('the Store filter of the lists', () => {
    test('a shop with one Store has no Store filter and no Store column', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await showOnlyDefaultStore(page);
            for (const list of LISTS) {
                await test.step(list.title, async () => {
                    await openList(page, list);
                    await expectNoStoreFilter(page);
                    expect(await headers(page)).not.toContain(list.storeColumn);
                    // On the first visit, the list does not know yet that there are no Sellers
                    await expect.poll(() => headers(page)).not.toContain('Owner');
                    if (list.path === '/orders') {
                        await expect.poll(() => headers(page)).not.toContain('Seller');
                    }
                });
            }
        });
    });

    test('a shop with several Stores shows the Store of each row until a Store filters them', async ({
        browser,
    }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            await fixtures.createStore(`store-filter-${Date.now()}`);
            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                for (const list of LISTS) {
                    await test.step(list.title, async () => {
                        await openList(page, list);
                        await expect
                            .poll(() => headers(page), { timeout: 15_000 })
                            .toContain(list.storeColumn);
                        // The filter is no field of the list, so it has no column of its own
                        expect(await headers(page)).not.toContain('storeFilter');

                        await addStoreFilter(page, 'default-store');
                        await expect.poll(() => headers(page)).not.toContain(list.storeColumn);
                        await saveScreenshot(page, `store-filter${list.path.replace('/', '-')}`);
                    });
                }
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('"Clear filters" removes the Store filter together with the others', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            await fixtures.createStore(`store-filter-clear-${Date.now()}`);
            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const filters = JSON.stringify([{ id: 'enabled', value: { eq: true } }]);
                await page.goto(`/products?${new URLSearchParams({ filters })}`);
                await addStoreFilter(page, 'default-store');
                await expect(page.locator('[data-slot="chip-edit"]')).toHaveCount(2);

                await page.getByRole('button', { name: 'Clear filters' }).click();
                await expect(page.locator('[data-slot="chip-edit"]')).toHaveCount(0);
                await expect(page).not.toHaveURL(/[?&]store=/);
            });
        } finally {
            await fixtures.cleanUp();
        }
    });

    test('offers "All Stores" while the Dashboard works in one Store', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const storeCode = `store-filter-in-${Date.now()}`;
            const storeId = await fixtures.createStore(storeCode);
            await withOwnSession(browser, async page => {
                await startInStore(page, storeId);
                await openList(page, LISTS[0]);
                await expect(storeFilterChip(page)).toHaveCount(0);
                await openNewStoreFilter(page);
                await expect(page.getByRole('option', { name: 'default-store', exact: true })).toBeVisible();
                // The list shows this Store already
                await expect(page.getByRole('option', { name: storeCode, exact: true })).toHaveCount(0);

                await page.getByRole('option', { name: 'All Stores', exact: true }).click();
                await expect(storeFilterChip(page)).toContainText('All Stores');
                await expect(page).toHaveURL(/[?&]store=all\b/);
                await expect.poll(() => headers(page), { timeout: 15_000 }).toContain('Stores');
            });
        } finally {
            await fixtures.cleanUp();
        }
    });
});
